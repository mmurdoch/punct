"use strict";

const crypto = require("node:crypto");
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const Tournament = require("./tournament.js");
const Neural = require("./computer-players/neural.js");
const Tuner = require("./tune-weights.js");

const OPPONENTS = [
  "connection-neural-baseline", "connection-heuristic-1",
  "connection-heuristic-2-defense", "connection-search-1",
  "connection-search-2", "connection-search-3"
];
const ARCHITECTURES = [[24], [32], [48], [64], [24, 12], [32, 32], [48, 24]];
const SEARCHES = [
  { rootWidth: 2, searchDepth: 3, nodeLimit: 24 },
  { rootWidth: 4, searchDepth: 4, nodeLimit: 100 },
  { rootWidth: 6, searchDepth: 5, nodeLimit: 500 },
  { rootWidth: 4, searchDepth: 6, nodeLimit: 1000 }
];
const DEFAULT_FINAL_PAIRS = 50;
const PHASES = [
  ["baseline", "Baseline benchmark"],
  ["normalization", "Normalization and resets"],
  ["architecture", "Wider and deeper networks"],
  ["search", "Neural-guided search"],
  ["validation", "Final validation"]
];

function hash(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function parameterCount(model) {
  return model.hiddenWeights.reduce(function (sum, row) { return sum + row.length; }, 0) +
    model.hiddenBiases.length + model.outputWeights.length + 1 +
    (model.extraHiddenLayers || []).reduce(function (sum, layer) {
      return sum + layer.biases.length + layer.weights.reduce(function (count, row) {
        return count + row.length;
      }, 0);
    }, 0);
}

function summarizeTask(task) {
  const matches = Object.values(task.results).flat();
  const completedPairs = [];
  let excludedPairs = 0;
  const indexes = task.validationIncludeAllResults
    ? Object.keys(task.results).map(Number).sort(function (a, b) { return a - b; })
    : Array.from({ length: task.pairs }, function (_, index) { return index; });
  for (const index of indexes) {
    if (!Object.prototype.hasOwnProperty.call(task.results, index)) break;
    const score = Tournament.scoreCompletedPair(task.results[index], task.championId, task.challengerId);
    if (score === null) excludedPairs += 1;
    else completedPairs.push(score);
  }
  const summary = Tournament.summarize(matches, task.championId, task.challengerId);
  const analysis = Tournament.analyzeSequentialScores(completedPairs, {
    excludedPairs: excludedPairs,
    stopReason: task.finishedAt ? "pair-limit" : null
  });
  return { summary: summary, analysis: analysis, completedPairs: completedPairs.length,
    totalScore: completedPairs.reduce(function (sum, score) { return sum + score; }, 0) };
}

function createManager(database, getModel, options) {
  options = options || {};
  const jobs = new Map();
  const getActiveConfiguration = options.getActiveConfiguration || function () {
    return { model: getModel(), playerId: "connection-neural-1", search: null };
  };
  const runPair = options.runPair || function (data) {
    return new Promise(function (resolve, reject) {
      const worker = new Worker(path.join(__dirname, "tournament-worker.js"), { workerData: data });
      let settled = false;
      worker.on("message", function (message) {
        if (message.type === "pair-complete") {
          settled = true;
          resolve(message.matches);
        } else if (message.type === "pair-error") {
          settled = true;
          reject(new Error(message.error));
        }
      });
      worker.on("error", function (error) {
        settled = true;
        reject(error);
      });
      worker.on("exit", function (code) {
        if (!settled) reject(new Error("Experiment worker exited unexpectedly (code " + code + ")."));
      });
    });
  };
  const save = database.prepare(`
    INSERT INTO experiment_workflows (id, started_at, updated_at, status, state_json)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,
      status=excluded.status, state_json=excluded.state_json
  `);
  const interrupted = database.prepare(`
    SELECT id, state_json FROM experiment_workflows
    WHERE status IN ('running', 'pausing')
      AND json_extract(state_json, '$.schemaVersion') = 2
  `).all();
  interrupted.forEach(function (row) {
    const job = JSON.parse(row.state_json);
    job.status = "paused";
    job.conclusions.push({
      at: new Date().toISOString(),
      text: "Server stopped; resume to continue unfinished pairs."
    });
    job.updatedAt = new Date().toISOString();
    save.run(job.id, job.startedAt, job.updatedAt, job.status, JSON.stringify(job));
  });

  function persist(job) {
    job.updatedAt = new Date().toISOString();
    save.run(job.id, job.startedAt, job.updatedAt, job.status, JSON.stringify(job));
  }

  function get(id) {
    if (jobs.has(id)) return jobs.get(id);
    const row = database.prepare("SELECT state_json FROM experiment_workflows WHERE id = ?").get(id);
    if (!row) return null;
    const job = JSON.parse(row.state_json);
    if (job.schemaVersion !== 2) throw new Error("This workflow uses an unsupported older format.");
    if (["running", "pausing"].includes(job.status)) {
      job.status = "paused";
      job.conclusions.push({ at: new Date().toISOString(), text: "Server stopped; resume to continue unfinished pairs." });
      persist(job);
    }
    jobs.set(id, job);
    return job;
  }

  function task(job, phase, label, model, playerId, opponentId, search, pairCount, seed) {
    const candidateId = playerId || "connection-neural-1";
    return {
      id: crypto.randomUUID(), phase: phase, label: label,
      championId: opponentId, challengerId: candidateId,
      championOptions: opponentId === "connection-neural-baseline"
        ? Object.assign({ model: job.baselineModel, activePlayerId: job.baselinePlayerId || "connection-neural-1" }, job.baselineSearch || {})
        : {},
      challengerOptions: Object.assign({ model: model }, search || {}),
      modelHash: hash(model), parameterCount: parameterCount(model), search: search || null,
      pairs: pairCount, seeds: Tournament.createPairSeeds(seed >>> 0, pairCount),
      results: {}, pairWallMs: 0, startedAt: null, finishedAt: null
    };
  }

  function createTasks(job, phase) {
    const seed = job.seed;
    const baseline = job.baselineModel;
    const screening = job.screeningPairs;
    const baselineOpponent = "connection-neural-baseline";
    if (phase === "baseline") {
      return OPPONENTS.slice(1).map(function (opponent, index) {
        const result = task(job, phase, "Current player vs " + opponent, baseline,
          "connection-neural-best", opponent, job.baselineSearch, screening, seed + index * 10000);
        result.challengerOptions.activePlayerId = job.baselinePlayerId || "connection-neural-1";
        return result;
      });
    }
    if (phase === "normalization") {
      const normalized = Neural.normalizeOutputWeights(baseline);
      const bounded = structuredClone(baseline);
      bounded.outputWeights = bounded.outputWeights.map(function (value) {
        return Math.max(-1, Math.min(1, value));
      });
      const variants = [
        ["Normalized baseline", normalized],
        ["Bounded output reset", bounded],
        ["He reset 14-12-1", Neural.createModel([12], Tournament.createRandom(seed ^ 101), "he")],
        ["Xavier reset 14-12-1", Neural.createModel([12], Tournament.createRandom(seed ^ 102), "xavier")]
      ];
      return variants.flatMap(function (variant, index) {
        const mutants = Tuner.createNeuralCandidates(2, seed + index + 300, variant[1]);
        return [variant].concat(mutants.map(function (candidate, mutation) {
          return [variant[0] + " mutation " + (mutation + 1), candidate.model, candidate.changedParameters];
        }));
      }).map(function (variant) {
        const result = task(job, phase, variant[0], variant[1], "connection-neural-1",
          baselineOpponent, null, screening, seed ^ 0x13572468);
        result.changedParameters = variant[2] || [];
        return result;
      });
    }
    if (phase === "architecture") {
      return ARCHITECTURES.flatMap(function (widths, index) {
        const model = Neural.createModel(widths, Tournament.createRandom(seed + 500 + index), "he");
        const models = [["14-" + widths.join("-") + "-1", model]];
        Tuner.createNeuralCandidates(2, seed + 600 + index, model).forEach(function (candidate, i) {
          models.push([models[0][0] + " mutation " + (i + 1), candidate.model, candidate.changedParameters]);
        });
        return models;
      }).map(function (variant) {
        const result = task(job, phase, variant[0], variant[1], "connection-neural-1",
          baselineOpponent, null, screening, seed ^ 0x24681357);
        result.changedParameters = variant[2] || [];
        return result;
      });
    }
    const candidate = job.finalist || { model: baseline, label: "Current model" };
    if (phase === "search") {
      const greedy = task(job, phase, candidate.label + " (no search)", candidate.model,
        "connection-neural-1", baselineOpponent, null, screening, seed ^ 0x38291177);
      return [greedy].concat(SEARCHES.map(function (search) {
        return task(job, phase, candidate.label + " search " + search.rootWidth + "/" +
          search.searchDepth + "/" + search.nodeLimit, candidate.model,
          "connection-neural-search-1", baselineOpponent, search,
          screening, seed ^ 0x38291177);
      }));
    }
    return job.validationOpponents.map(function (opponent) {
      return task(job, phase, candidate.label + " vs " + opponent.playerId, candidate.model,
        candidate.playerId || "connection-neural-1", opponent.playerId, candidate.search,
        job.finalPairs, seed + 500000 + OPPONENTS.indexOf(opponent.playerId) * 10000);
    });
  }

  function prepareValidation(job) {
    if (job.validationOpponents) return;
    const ranked = job.tasks.filter(function (entry) {
      return entry.phase === "baseline" && OPPONENTS.slice(1).includes(entry.championId);
    }).map(function (entry) {
      const analysis = summarizeTask(entry).analysis;
      return { playerId: entry.championId, incumbentScore: analysis.challengerScore,
        completedPairs: analysis.completedPairs };
    }).filter(function (entry) {
      return entry.completedPairs > 0 && entry.incumbentScore !== null;
    }).sort(function (a, b) {
      return a.incumbentScore - b.incumbentScore ||
        OPPONENTS.indexOf(a.playerId) - OPPONENTS.indexOf(b.playerId);
    });
    if (ranked.length < 2) {
      throw new Error("Cannot select two validation opponents: fewer than two baseline comparisons have scored pairs.");
    }
    job.validationOpponents = ranked.slice(0, 2);
    job.validationPolicy = "top-two-v1";
    const existing = job.tasks.filter(function (entry) { return entry.phase === "validation"; });
    const expected = createTasks(job, "validation");
    existing.forEach(function (entry) {
      entry.validationExcluded = !expected.some(function (target) {
        return entry.championId === target.championId && entry.label === target.label;
      });
    });
    expected.forEach(function (target) {
      if (!existing.some(function (entry) { return !entry.validationExcluded && entry.championId === target.championId; })) {
        job.tasks.push(target);
      }
    });
    persist(job);
  }

  function updateFinalLimit(job) {
    if (job.validationLimitVersion) return;
    if (job.finalPairs > DEFAULT_FINAL_PAIRS) {
      job.previousFinalPairs = job.finalPairs;
      job.finalPairs = DEFAULT_FINAL_PAIRS;
    }
    job.validationLimitVersion = "50-v1";
    persist(job);
  }

  function updateValidationTasks(job) {
    if (!job.previousFinalPairs) return;
    const now = new Date().toISOString();
    job.tasks.filter(function (entry) {
      return entry.phase === "validation" && !entry.validationExcluded && entry.pairs > job.finalPairs &&
        !entry.validationIncludeAllResults;
    }).forEach(function (entry) {
      const saved = Object.keys(entry.results).length;
      entry.previousPairLimit = entry.pairs;
      entry.pairs = Math.max(job.finalPairs, saved);
      entry.validationIncludeAllResults = true;
      entry.finishedAt = saved >= job.finalPairs ? entry.finishedAt || now : null;
    });
    persist(job);
  }

  function decidePromotion(job, tasks) {
    if (job.promotion) return job.promotion;
    const validation = job.validationOpponents.map(function (opponent) {
      return tasks.find(function (entry) { return entry.championId === opponent.playerId; });
    });
    if (!job.finalist || validation.some(function (entry) { return !entry || !entry.finishedAt; })) {
      return { status: "not-promoted", reason: "No finalist or completed comparison against each selected opponent." };
    }
    const results = validation.map(function (entry) {
      const summary = summarizeTask(entry);
      const analysis = summary.analysis;
      return { playerId: entry.championId, taskId: entry.id, score: analysis.challengerScore,
        completedPairs: analysis.completedPairs, excludedPairs: analysis.excludedPairs, totalScore: summary.totalScore };
    });
    const completed = results.reduce(function (sum, entry) { return sum + entry.completedPairs; }, 0);
    const points = results.reduce(function (sum, entry) {
      return sum + entry.totalScore;
    }, 0);
    const result = {
      status: "not-promoted", score: completed ? points / completed : null,
      completedPairs: completed,
      excludedPairs: results.reduce(function (sum, entry) { return sum + entry.excludedPairs; }, 0),
      opponents: results
    };
    if (results.some(function (entry) { return entry.completedPairs === 0; })) {
      result.reason = "Each selected opponent must have at least one scored pair.";
      return result;
    }
    if (points * 2 <= completed) {
      result.reason = "Combined score against the selected opponents did not exceed 50% on completed pairs.";
      return result;
    }
    database.exec("BEGIN IMMEDIATE");
    try {
      const current = getActiveConfiguration();
      const baseline = {
        model: job.baselineModel,
        playerId: job.baselinePlayerId || "connection-neural-1",
        search: job.baselineSearch || null
      };
      if (hash(current) !== hash(baseline)) {
        result.reason = "The active neural player changed after this plan started.";
      } else {
        if (typeof options.saveActiveConfiguration !== "function") {
          throw new Error("Automatic promotion is not configured.");
        }
        options.saveActiveConfiguration({
          model: job.finalist.model, playerId: job.finalist.playerId, search: job.finalist.search
        });
        result.status = "promoted";
        result.reason = "Combined score against the selected opponents exceeded 50% on completed pairs.";
      }
      result.at = new Date().toISOString();
      job.promotion = result;
      persist(job);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      delete job.promotion;
      throw error;
    }
    return result;
  }

  function completePhase(job) {
    const phase = job.phases[job.phaseIndex];
    phase.status = "completed";
    phase.finishedAt = new Date().toISOString();
    const tasks = job.tasks.filter(function (entry) { return entry.phase === phase.id && !entry.validationExcluded; });
    if (phase.id === "normalization" || phase.id === "architecture" || phase.id === "search") {
      const scored = tasks.map(function (entry) {
        const result = summarizeTask(entry);
        return { task: entry, score: result.analysis.challengerScore, pairs: result.completedPairs };
      }).filter(function (entry) { return entry.pairs > 0 && entry.score !== null; });
      scored.sort(function (a, b) { return b.score - a.score; });
      if (scored.length) {
        const best = scored[0];
        if (phase.id === "search" || !job.finalist || job.finalist.score < best.score) {
          job.finalist = {
            label: best.task.label, model: best.task.challengerOptions.model,
            playerId: best.task.challengerId, search: best.task.search, score: best.score,
            taskId: best.task.id
          };
        }
        phase.conclusion = "Exploratory leader: " + best.task.label + " (" +
          (best.score * 100).toFixed(1) + "% over " + best.pairs +
          " completed pairs); not independently validated.";
      } else {
        phase.conclusion = "No completed color-swapped pairs; no candidate can be ranked.";
      }
    } else if (phase.id === "validation") {
      const comparisons = tasks.map(function (entry) {
        const analysis = summarizeTask(entry).analysis;
        const score = analysis.challengerScore === null ? "no completed pairs"
          : (analysis.challengerScore * 100).toFixed(1) + "% score";
        return entry.championId + ": " + score + " (" + analysis.status + ")";
      });
      job.promotion = decidePromotion(job, tasks);
      phase.conclusion = "Final comparisons: " + comparisons.join("; ") + ". " +
        (job.promotion.status === "promoted" ? "Finalist automatically promoted. " : "Finalist not promoted. ") +
        job.promotion.reason + " Unfinished pairs are excluded; a score above 50% does not establish statistical significance.";
    } else {
      phase.conclusion = "Baseline comparisons completed; unfinished games are excluded from pair scores.";
    }
    job.conclusions.push({ phaseId: phase.id, at: phase.finishedAt, text: phase.conclusion });
    job.phaseIndex += 1;
    if (job.phaseIndex === job.phases.length) {
      job.status = "completed";
      job.finishedAt = phase.finishedAt;
    }
    persist(job);
  }

  async function execute(job) {
    if (job.executing) return;
    Object.defineProperty(job, "executing", { value: true, writable: true, configurable: true, enumerable: false });
    if (!job.inFlight) {
      Object.defineProperty(job, "inFlight", { value: new Map(), enumerable: false });
    }
    try {
      updateFinalLimit(job);
      while (job.status === "running") {
        const phase = job.phases[job.phaseIndex];
        if (!phase) break;
        if (phase.id === "validation") {
          prepareValidation(job);
          updateValidationTasks(job);
        }
        if (!job.tasks.some(function (entry) { return entry.phase === phase.id; })) {
          job.tasks.push.apply(job.tasks, createTasks(job, phase.id));
        }
        phase.status = "running";
        phase.startedAt = phase.startedAt || new Date().toISOString();
        persist(job);
        const tasks = job.tasks.filter(function (entry) { return entry.phase === phase.id && !entry.validationExcluded; });
        const queue = [];
        tasks.forEach(function (entry) {
          let remaining = entry.pairs - Object.keys(entry.results).length;
          for (let index = 0; index < entry.seeds.length && remaining > 0; index += 1) {
            if (!Object.prototype.hasOwnProperty.call(entry.results, index)) {
              queue.push({ task: entry, index: index });
              remaining -= 1;
            }
          }
          if (remaining > 0) throw new Error("Not enough seeds to complete " + entry.label + ".");
        });
        let next = 0;
        let workerFailure = null;
        const workers = new Set();
        async function consume(item) {
          const entry = item.task;
          entry.startedAt = entry.startedAt || new Date().toISOString();
          const started = Date.now();
          let matches;
          job.inFlight.set(entry.id, (job.inFlight.get(entry.id) || 0) + 1);
          try {
            matches = await runPair({
              championId: entry.championId, challengerId: entry.challengerId,
              championOptions: entry.championOptions, challengerOptions: entry.challengerOptions,
              pairIndex: item.index, seed: entry.seeds[item.index], maxPlies: job.maxPlies
            });
            if (!Array.isArray(matches) || matches.length !== 2) {
              throw new Error("A pair finished without both color-swapped games.");
            }
            entry.results[item.index] = matches;
            const elapsed = Date.now() - started;
            entry.pairWallMs = (entry.pairWallMs || 0) + elapsed;
            job.pairWallMs += elapsed;
            job.completedPairs += 1;
            if (Object.keys(entry.results).length === entry.pairs) {
              entry.finishedAt = new Date().toISOString();
            }
            persist(job);
          } catch (error) {
            workerFailure = error;
          } finally {
            const remaining = job.inFlight.get(entry.id) - 1;
            if (remaining) job.inFlight.set(entry.id, remaining);
            else job.inFlight.delete(entry.id);
          }
        }
        function refillWorkers() {
          while (job.status === "running" && !workerFailure &&
              workers.size < job.workerCount && next < queue.length) {
            const item = queue[next++];
            const worker = consume(item).finally(function () { workers.delete(worker); });
            workers.add(worker);
          }
        }
        Object.defineProperty(job, "refillWorkers", { value: refillWorkers, configurable: true, enumerable: false });
        refillWorkers();
        while (workers.size) {
          await Promise.race(workers);
          refillWorkers();
        }
        delete job.refillWorkers;
        if (workerFailure) throw workerFailure;
        if (job.status === "pausing") {
          job.status = "paused";
          phase.status = "paused";
          persist(job);
          break;
        }
        if (job.status !== "running") break;
        completePhase(job);
      }
    } catch (error) {
      job.status = "failed";
      job.error = error.message;
      if (job.phases[job.phaseIndex]) job.phases[job.phaseIndex].status = "failed";
      try {
        persist(job);
      } catch (persistError) {
        console.error("Could not save failed experiment workflow:", persistError);
      }
    } finally {
      delete job.refillWorkers;
      job.executing = false;
    }
  }

  function create(settings) {
    settings = settings || {};
    const active = database.prepare("SELECT id FROM experiment_workflows WHERE status IN ('running','pausing','paused') AND json_extract(state_json, '$.schemaVersion') = 2 LIMIT 1").get();
    if (active) throw new Error("A tuning plan is already running or paused.");
    const workerCount = settings.workerCount === undefined ? 10 : settings.workerCount;
    const screeningPairs = settings.screeningPairs === undefined ? 10 : settings.screeningPairs;
    const finalPairs = settings.finalPairs === undefined ? DEFAULT_FINAL_PAIRS : settings.finalPairs;
    const maxPlies = settings.maxPlies === undefined ? 200 : settings.maxPlies;
    const seed = settings.seed === undefined ? 20261128 : settings.seed;
    for (const [name, value, max] of [["workerCount", workerCount, 50],
      ["screeningPairs", screeningPairs, 1000], ["finalPairs", finalPairs, 1000],
      ["maxPlies", maxPlies, 200]]) {
      if (!Number.isInteger(value) || value < 1 || value > max) throw new Error("Invalid " + name + ".");
    }
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw new Error("Invalid seed.");
    const activeConfiguration = getActiveConfiguration();
    const job = {
      schemaVersion: 2, id: crypto.randomUUID(), startedAt: new Date().toISOString(),
      status: "running", seed: seed, workerCount: workerCount, screeningPairs: screeningPairs,
      finalPairs: finalPairs, maxPlies: maxPlies, baselineModel: Neural.validateModel(activeConfiguration.model),
      baselinePlayerId: activeConfiguration.playerId, baselineSearch: activeConfiguration.search,
      phases: PHASES.map(function (phase) {
        return { id: phase[0], name: phase[1], status: "queued" };
      }),
      phaseIndex: 0, tasks: [], conclusions: [], finalist: null, validationPolicy: "top-two-v1",
      validationLimitVersion: "50-v1",
      completedPairs: 0, pairWallMs: 0
    };
    job.baselineHash = hash(job.baselineModel);
    persist(job);
    jobs.set(job.id, job);
    setImmediate(function () { execute(job); });
    return job;
  }

  function action(job, operation) {
    if (operation === "pause" && job.status === "running") {
      job.status = job.executing ? "pausing" : "paused";
      persist(job);
    } else if (operation === "resume" && ["pausing", "paused", "failed"].includes(job.status)) {
      const wasPausing = job.status === "pausing";
      const active = database.prepare("SELECT id FROM experiment_workflows WHERE id != ? AND status IN ('running','pausing','paused') AND json_extract(state_json, '$.schemaVersion') = 2 LIMIT 1").get(job.id);
      if (active) throw new Error("Another tuning plan is already running or paused.");
      job.status = "running";
      job.error = null;
      persist(job);
      if (wasPausing && job.refillWorkers) job.refillWorkers();
      else setImmediate(function () { execute(job); });
    } else if (operation === "rollback" && ["completed", "restarted"].includes(job.status) &&
        job.promotion && job.promotion.status === "promoted" && !job.promotion.rolledBackAt) {
      database.exec("BEGIN IMMEDIATE");
      try {
        const promoted = {
          model: job.finalist.model, playerId: job.finalist.playerId, search: job.finalist.search
        };
        if (hash(getActiveConfiguration()) !== hash(promoted)) {
          throw new Error("The active neural player has changed since this promotion.");
        }
        options.saveActiveConfiguration({
          model: job.baselineModel, playerId: job.baselinePlayerId || "connection-neural-1",
          search: job.baselineSearch || null
        });
        job.promotion.rolledBackAt = new Date().toISOString();
        job.conclusions.push({
          at: job.promotion.rolledBackAt, phaseId: "validation",
          text: "Promotion rolled back; the previous active neural player was restored."
        });
        persist(job);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        if (job.promotion.rolledBackAt) {
          delete job.promotion.rolledBackAt;
          job.conclusions.pop();
        }
        throw error;
      }
    } else if (operation === "restart" && ["paused", "failed", "completed"].includes(job.status)) {
      const active = database.prepare("SELECT id FROM experiment_workflows WHERE id != ? AND status IN ('running','pausing','paused') AND json_extract(state_json, '$.schemaVersion') = 2 LIMIT 1").get(job.id);
      if (active) throw new Error("Another tuning plan is already running or paused.");
      const previousStatus = job.status;
      job.status = "restarted";
      persist(job);
      try {
        return create({
          seed: job.seed, workerCount: job.workerCount, screeningPairs: job.screeningPairs,
          finalPairs: job.finalPairs, maxPlies: job.maxPlies
        });
      } catch (error) {
        job.status = previousStatus;
        persist(job);
        throw error;
      }
    } else {
      throw new Error("Cannot " + operation + " a workflow in status " + job.status + ".");
    }
    return job;
  }

  function latest() {
    const row = database.prepare("SELECT id FROM experiment_workflows WHERE json_extract(state_json, '$.schemaVersion') = 2 ORDER BY started_at DESC, rowid DESC LIMIT 1").get();
    return row ? get(row.id) : null;
  }

  function view(job) {
    const tasks = job.tasks.filter(function (entry) { return !entry.validationExcluded; }).map(function (entry) {
      const result = summarizeTask(entry);
      const completed = Object.keys(entry.results).length;
      return {
        id: entry.id, phase: entry.phase, label: entry.label, modelHash: entry.modelHash,
        parameterCount: entry.parameterCount || parameterCount(entry.challengerOptions.model),
        playerId: entry.challengerId, opponentId: entry.championId, search: entry.search,
        pairs: entry.pairs, finishedPairs: completed, startedAt: entry.startedAt,
        inFlightPairs: job.inFlight ? job.inFlight.get(entry.id) || 0 : 0,
        finishedAt: entry.finishedAt, summary: result.summary, analysis: result.analysis,
        pairWallMs: entry.pairWallMs || 0,
        estimatedRemainingMs: !entry.startedAt || !completed ? null
          : Math.ceil((entry.pairs - completed) * (entry.pairWallMs || 0) / completed / job.workerCount)
      };
    });
    const phases = job.phases.map(function (phase) {
      const phaseTasks = tasks.filter(function (entry) { return entry.phase === phase.id; });
      const total = phaseTasks.reduce(function (sum, entry) { return sum + entry.pairs; }, 0);
      const done = phaseTasks.reduce(function (sum, entry) { return sum + entry.finishedPairs; }, 0);
      const elapsed = phaseTasks.reduce(function (sum, entry) { return sum + entry.pairWallMs; }, 0);
      const remainingWork = done ? phaseTasks.reduce(function (sum, entry) {
        const average = entry.finishedPairs ? entry.pairWallMs / entry.finishedPairs : elapsed / done;
        return sum + (entry.pairs - entry.finishedPairs) * average;
      }, 0) : 0;
      return Object.assign({}, phase, {
        progress: total ? done / total : 0,
        finishedPairs: done, totalPairs: total,
        estimatedRemainingMs: total && done
          ? Math.ceil(remainingWork / job.workerCount) : null
      });
    });
    return {
      id: job.id, status: job.status, startedAt: job.startedAt, updatedAt: job.updatedAt,
      finishedAt: job.finishedAt || null, error: job.error || null,
      seed: job.seed, workerCount: job.workerCount, screeningPairs: job.screeningPairs,
      activeWorkers: job.inFlight
        ? Array.from(job.inFlight.values()).reduce(function (sum, count) { return sum + count; }, 0)
        : 0,
      finalPairs: job.finalPairs, maxPlies: job.maxPlies, baselineHash: job.baselineHash,
      validationEnginePolicy: "top-two-50-v1", validationPolicy: job.validationPolicy || null,
      validationLimitVersion: job.validationLimitVersion || null, previousFinalPairs: job.previousFinalPairs || null,
      validationOpponents: job.validationOpponents || null,
      phases: phases, tasks: tasks, conclusions: job.conclusions,
      promotion: job.promotion || null,
      finalist: job.finalist ? {
        label: job.finalist.label, playerId: job.finalist.playerId,
        score: job.finalist.score, taskId: job.finalist.taskId,
        modelHash: hash(job.finalist.model), search: job.finalist.search,
        architecture: [job.finalist.model.hiddenWeights[0].length, job.finalist.model.hiddenWeights.length]
          .concat((job.finalist.model.extraHiddenLayers || []).map(function (layer) { return layer.biases.length; }), [1]),
        parameterCount: parameterCount(job.finalist.model)
      } : null,
      estimatedRemainingMs: null
    };
  }

  return { create: create, get: get, latest: latest, action: action, view: view };
}

module.exports = { createManager: createManager, summarizeTask: summarizeTask };
