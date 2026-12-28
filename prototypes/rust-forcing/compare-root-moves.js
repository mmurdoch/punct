"use strict";

const crypto = require("node:crypto");
const Game = require("../../game.js");
const Feedback = require("../../feedback.js");
const AI = require("../../computer-players/ai.js");
const Neural = require("../../computer-players/neural.js");
const Rust = require("./player.js");
const Tournament = require("../../tournament.js");
const Tuner = require("../../tune-weights.js");

const base = "connection-neural-normalized-search-4-6-1000-tuning-";
const widths = [4, 8, 10];
const usage = "Usage: node prototypes\\rust-forcing\\compare-root-moves.js " +
  "matches [width] [pairs] [seed] [candidate-nodes] [server-url] [workers] | " +
  "benchmark [width] [seed] [candidate-nodes] [server-url] | reviews [seed] [server-url]";

function integer(value, fallback, name, maximum, minimum) {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(result) || result < minimum || result > maximum) {
    throw new Error(name + " must be an integer from " + minimum + " to " + maximum + ".");
  }
  return result;
}

async function getJson(server, path) {
  const url = new URL(path, server).href;
  const response = await fetch(url);
  if (!response.ok) throw new Error("Could not load " + url + ": HTTP " + response.status);
  return response.json();
}

async function loadModel(server) {
  const model = Neural.validateModel((await getJson(server, "/api/best-ai-model")).model);
  return { model: model, modelSha256: crypto.createHash("sha256").update(JSON.stringify(model)).digest("hex") };
}

function candidate(width, nodes, model) {
  return { model: model, experimentalRootAll: true, experimentalRootWidth: width,
    experimentalNodeLimit: nodes };
}

function baseline(model) {
  return { model: model, experimentalRootAll: false, experimentalRootWidth: 4 };
}

function metrics(matches, playerId) {
  const decisions = matches.flatMap(function (match) {
    return match.actions.map(function (action) { return action.decision; }).filter(function (decision) {
      return decision && decision.playerId === playerId;
    });
  });
  const times = decisions.map(function (decision) { return decision.thinkingTimeMs; })
    .filter(function (time) { return Number.isFinite(time) && time >= 0; })
    .sort(function (a, b) { return a - b; });
  const depthCounts = {};
  decisions.forEach(function (decision) {
    const search = decision.summary && decision.summary.search;
    if (!search || !Number.isInteger(search.completedDepth)) return;
    const depth = search.completedDepth;
    depthCounts[depth] = (depthCounts[depth] || 0) + 1;
  });
  return {
    decisions: decisions.length,
    timedDecisions: times.length,
    meanThinkingMs: times.length ? times.reduce(function (a, b) { return a + b; }, 0) / times.length : null,
    medianThinkingMs: times.length
      ? (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2 : null,
    p95ThinkingMs: times.length ? times[Math.ceil(times.length * 0.95) - 1] : null,
    completedDepthCounts: depthCounts
  };
}

async function matches(args) {
  if (args.length > 6) throw new Error(usage);
  const width = integer(args[0], 4, "Width", 700, 1);
  const pairs = integer(args[1], 20, "Pairs", Tournament.MAX_PAIRS, 1);
  const seed = integer(args[2], 1, "Seed", 4294967295, 0);
  const nodes = integer(args[3], 1000, "Candidate nodes", 100000, 1);
  const server = args[4] || "http://127.0.0.1:4173";
  const workers = integer(args[5], 1, "Workers", 50, 1);
  const loaded = await loadModel(server);
  console.error("Running " + pairs + " colour-swapped pairs; full root ranking, width " + width +
    ", candidate node limit " + nodes + ", workers " + workers + ".");
  const options = {
    championId: base + "baseline", challengerId: base + "candidate",
    pairs: pairs, seed: seed,
    championOptions: baseline(loaded.model),
    challengerOptions: candidate(width, nodes, loaded.model),
    onMatch: function (match, count, total) {
      console.error("Game " + count + "/" + total + ": " +
        (match.status !== "completed" ? match.interruptedReason :
          match.winnerId === base + "baseline" ? "baseline win" :
            match.winnerId === base + "candidate" ? "candidate win" : "draw") +
        ", " + match.plies + " plies");
    }
  };
  const started = performance.now();
  const result = await runTournament(options, workers);
  const wallTimeMs = performance.now() - started;
  const scores = [];
  let excludedPairs = 0;
  for (let index = 0; index < result.matches.length; index += 2) {
    const score = Tournament.scoreCompletedPair(result.matches.slice(index, index + 2),
      result.championId, result.challengerId);
    if (score === null) excludedPairs += 1;
    else scores.push(score);
  }
  return {
    experiment: "full-root-ranking", experimentVersion: 1, width: width, pairs: pairs, seed: seed,
    baselineNodes: 1000, candidateNodes: nodes, modelSource: server,
    workers: workers, wallTimeMs: wallTimeMs,
    aiCodeVersion: AI.codeVersion, engineVersion: Tournament.ENGINE_VERSION,
    modelSha256: loaded.modelSha256, model: loaded.model,
    summary: result.summary,
    comparison: Tournament.analyzeComparison(result.matches, result.championId, result.challengerId),
    sequentialComparison: Tournament.analyzeSequentialScores(scores, {
      excludedPairs: excludedPairs, stopReason: "completed"
    }),
    baseline: metrics(result.matches, result.championId),
    candidate: metrics(result.matches, result.challengerId),
    games: result.matches.map(function (match) {
      return { seed: match.seed, championColor: match.championColor, status: match.status,
        interruptedReason: match.interruptedReason, winnerId: match.winnerId,
        winnerColor: match.winnerColor, plies: match.plies };
    })
  };
}

async function runTournament(options, workers) {
  if (workers === 1) return Tournament.run(options);
  const inputs = Object.assign({
    isCancelled: function () { return false; },
    onMove: function () {},
    onGameStart: function () {},
    reportMoves: false
  }, options);
  const result = await Tuner.runParallelTournament(inputs, workers);
  if (result.cancelled || result.matches.length !== options.pairs * 2) {
    throw new Error("Parallel tournament did not return every game.");
  }
  return {
    matches: result.matches, championId: options.championId, challengerId: options.challengerId,
    summary: Tournament.summarize(result.matches, options.championId, options.challengerId)
  };
}

async function benchmark(args) {
  if (args.length > 4) throw new Error(usage);
  const width = integer(args[0], 8, "Width", 700, 1);
  const seed = integer(args[1], 10001, "Seed", 4294967295, 0);
  const nodes = integer(args[2], 1000, "Candidate nodes", 100000, 1);
  const server = args[3] || "http://127.0.0.1:4173";
  const loaded = await loadModel(server);
  const workerCounts = [1, 2, 4, 6, 8, 12];
  const results = [];
  for (const workers of workerCounts) {
    console.error("Benchmarking " + workers + " workers (12 games, up to 8 plies each)...");
    const started = performance.now();
    const result = await runTournament({
      championId: base + "baseline", challengerId: base + "candidate",
      pairs: 6, seed: seed, maxPlies: 8,
      championOptions: baseline(loaded.model),
      challengerOptions: candidate(width, nodes, loaded.model),
      onMatch: function () {}
    }, workers);
    const wallTimeMs = performance.now() - started;
    if (result.matches.some(function (match) {
      return match.status !== "completed" && match.interruptedReason !== "ply-limit";
    })) throw new Error("Benchmark game ended unexpectedly.");
    results.push({ workers: workers, wallTimeMs: wallTimeMs,
      plies: result.matches.reduce(function (sum, match) { return sum + match.plies; }, 0),
      pliesPerSecond: result.matches.reduce(function (sum, match) { return sum + match.plies; }, 0) /
        (wallTimeMs / 1000) });
  }
  const best = results.reduce(function (left, right) {
    return right.pliesPerSecond > left.pliesPerSecond ? right : left;
  });
  return {
    experiment: "root-ranking-worker-benchmark", width: width, seed: seed, candidateNodes: nodes,
    modelSha256: loaded.modelSha256, aiCodeVersion: AI.codeVersion,
    pairs: 6, maxPlies: 8, results: results, fastestWorkers: best.workers,
    note: "Short opening games; real throughput can differ with longer games, CPU load and thermal throttling."
  };
}

function equivalent(position, left, right) {
  return Feedback.describePosition(Feedback.resultOf(position, left)) ===
    Feedback.describePosition(Feedback.resultOf(position, right));
}

function findRank(position, moves, alternative) {
  const target = Feedback.describePosition(Feedback.resultOf(position, alternative));
  const index = moves.findIndex(function (move) {
    const action = move.action;
    return action.type === alternative.type && action.anchor.q === alternative.anchor.q &&
      action.anchor.r === alternative.anchor.r &&
      Feedback.describePosition(Feedback.resultOf(position, action)) === target;
  });
  return index < 0 ? null : index + 1;
}

function reviewRun(position, alternative, model, seed, width) {
  let summary = null;
  let trace = null;
  const options = Object.assign({}, width === null ? baseline(model) : candidate(width, 1000, model), {
    random: Tournament.createRandom(seed),
    onDecision: function (value) { summary = value; },
    onTrace: function (value) { trace = value; }
  });
  const started = performance.now();
  const action = Rust.chooseAction(position, position.turn, options);
  const thinkingMs = performance.now() - started;
  if (!action || !summary || !trace) throw new Error("Review decision did not return an action and trace.");
  const rank = findRank(position, trace.rootMoves, alternative);
  return {
    width: width === null ? 4 : width, fullRootRanking: width !== null,
    rankedMoves: trace.rootMoves.length, preferredRank: rank,
    preferredInShortlist: trace.rootMoves.length
      ? findRank(position, trace.shortlist.map(function (entry) { return { action: entry }; }), alternative) !== null
      : null,
    chosePreferred: equivalent(position, action, alternative),
    action: Feedback.toAction(action), reason: summary.reason,
    tacticalOverride: summary.selection.tacticalOverride,
    completedDepth: summary.search.completedDepth, nodes: summary.search.nodes, thinkingMs: thinkingMs
  };
}

async function reviews(args) {
  if (args.length > 2) throw new Error(usage);
  const seed = integer(args[0], 1, "Seed", 4294967295, 0);
  const server = args[1] || "http://127.0.0.1:4173";
  const loaded = await loadModel(server);
  const list = await getJson(server, "/api/feedback");
  const items = list.items.filter(function (item) {
    return item.status === "reviewed" && item.hasAlternative;
  });
  const results = [];
  for (const item of items) {
    console.error("Review " + (results.length + 1) + "/" + items.length + ": " + item.id);
    const detail = await getJson(server, "/api/feedback/" + encodeURIComponent(item.id));
    if (detail.item.status !== "reviewed" || !detail.alternative || detail.item.analysisKey !== item.analysisKey) {
      throw new Error("Review " + item.id + " changed while the experiment was running; rerun it.");
    }
    const position = Game.loadGameState(Game.createGameState(detail.before));
    const runs = [reviewRun(position, detail.alternative, loaded.model, seed, null)];
    widths.forEach(function (width) {
      runs.push(reviewRun(position, detail.alternative, loaded.model, seed, width));
    });
    results.push({
      id: item.id, game: detail.item.game, ply: detail.item.ply,
      preferred: detail.alternative,
      analysisKey: detail.item.analysisKey,
      analysisStatus: detail.item.analysis ? detail.item.analysis.status : null,
      analysisOutdated: detail.item.analysis ? detail.item.analysis.outdated : null,
      preferredTactics: detail.analysis ? detail.analysis.comparison.alternative.tactics.result : null,
      runs: runs
    });
  }
  const summary = ["baseline"].concat(widths.map(String)).map(function (variant, index) {
    const runs = results.map(function (entry) { return entry.runs[index]; });
    return {
      variant: variant, reviews: runs.length,
      rankingReached: runs.filter(function (run) { return run.rankedMoves > 0; }).length,
      preferredRanked: runs.filter(function (run) { return run.preferredRank !== null; }).length,
      preferredInShortlist: runs.filter(function (run) { return run.preferredInShortlist === true; }).length,
      chosePreferred: runs.filter(function (run) { return run.chosePreferred; }).length
    };
  });
  return {
    experiment: "reviewed-positions", experimentVersion: 1, seed: seed, modelSource: server,
    aiCodeVersion: AI.codeVersion, engineVersion: Tournament.ENGINE_VERSION,
    modelSha256: loaded.modelSha256, model: loaded.model,
    note: "A null rank means ranking was bypassed or the move was not sampled; check rankedMoves. A null shortlist means ranking was bypassed. Results are not evidence of match strength.",
    summary: summary, reviews: results
  };
}

async function run(args) {
  if (args[0] === "matches") return matches(args.slice(1));
  if (args[0] === "benchmark") return benchmark(args.slice(1));
  if (args[0] === "reviews") return reviews(args.slice(1));
  throw new Error(usage);
}

if (require.main === module) {
  run(process.argv.slice(2)).then(function (report) {
    console.log(JSON.stringify(report, null, 2));
    if (report.summary && report.summary.interrupted) process.exitCode = 1;
  }).catch(function (error) {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { run: run, runTournament: runTournament, matches: matches, benchmark: benchmark, reviews: reviews,
  reviewRun: reviewRun, metrics: metrics };
