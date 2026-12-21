"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const Neural = require("../computer-players/neural.js");
const Tournament = require("../tournament.js");
const Workflow = require("../experiment-workflow.js");

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE experiment_workflows (
    id TEXT PRIMARY KEY, started_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    status TEXT NOT NULL, state_json TEXT NOT NULL
  );
  CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  return db;
}

function manager(db, options) {
  function getActive() {
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'active'").get();
    return row ? JSON.parse(row.value) : {
      model: Neural.getDefaultModel(), playerId: "connection-neural-1", search: null
    };
  }
  return Workflow.createManager(db, Neural.getDefaultModel, Object.assign({
    getActiveConfiguration: getActive,
    saveActiveConfiguration: function (configuration) {
      db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('active', ?)").run(JSON.stringify(configuration));
    }
  }, options));
}

function matches(data, status) {
  return ["white", "black"].map(function (color) {
    return { championColor: color, status: status || "completed",
      winnerId: data.challengerId, durationMs: 1, plyDurationsMs: [1] };
  });
}

async function waitFor(predicate) {
  for (let i = 0; i < 500; i += 1) {
    if (predicate()) return;
    await new Promise(function (resolve) { setTimeout(resolve, 5); });
  }
  throw new Error("Timed out waiting for workflow");
}

test("defaults final validation to 50 pairs per opponent", function () {
  const db = database();
  const workflow = manager(db, {});
  const job = workflow.create({ screeningPairs: 1, workerCount: 1 });
  assert.equal(job.finalPairs, 50);
  workflow.action(job, "pause");
  db.close();
});

test("updates the final-pair limit when an older run resumes before validation", async function () {
  const db = database();
  const pending = [];
  const workflow = manager(db, {
    runPair: function (data) {
      return new Promise(function (resolve) { pending.push(function () { resolve(matches(data)); }); });
    }
  });
  const job = workflow.create({ screeningPairs: 1, finalPairs: 1000, workerCount: 1 });
  delete job.validationLimitVersion;
  workflow.action(job, "pause");
  workflow.action(job, "resume");
  await waitFor(function () { return pending.length === 1; });
  assert.equal(job.finalPairs, 50);
  assert.equal(job.previousFinalPairs, 1000);
  assert.equal(workflow.view(job).validationLimitVersion, "50-v1");
  workflow.action(job, "pause");
  pending.shift()();
  await waitFor(function () { return job.status === "paused"; });
  db.close();
});

test("runs every phase, persists evidence and promotes the winning player and search", async function () {
  const db = database();
  const calls = [];
  const workflow = manager(db, {
    runPair: async function (data) {
      calls.push(data);
      const result = matches(data);
      if (data.challengerId !== "connection-neural-search-1") {
        result.forEach(function (match) { match.winnerId = null; });
      }
      return result;
    }
  });
  const job = workflow.create({ screeningPairs: 1, finalPairs: 1, workerCount: 3 });
  await waitFor(function () { return job.status === "completed" || job.status === "failed"; });
  assert.equal(job.status, "completed", job.error);
  assert.deepEqual(job.phases.map(function (phase) { return phase.status; }),
    ["completed", "completed", "completed", "completed", "completed"]);
  assert.deepEqual(job.phases.map(function (phase) {
    return job.tasks.filter(function (task) { return task.phase === phase.id; }).length;
  }), [5, 12, 21, 5, 2]);
  assert.equal(calls.length, 45);
  assert.equal(job.tasks.filter(function (task) {
    return task.phase === "search" && task.search;
  }).length, 4);
  assert.deepEqual(job.validationOpponents.map(function (entry) { return entry.playerId; }),
    ["connection-heuristic-1", "connection-heuristic-2-defense"]);
  assert.equal(job.promotion.status, "promoted");
  assert.equal(job.promotion.score, 1);
  const active = JSON.parse(db.prepare("SELECT value FROM app_settings WHERE key = 'active'").get().value);
  assert.equal(active.playerId, "connection-neural-search-1");
  assert.deepEqual(active.search, { rootWidth: 2, searchDepth: 3, nodeLimit: 24 });
  assert.deepEqual(active.model, job.finalist.model);
  const saved = JSON.parse(db.prepare("SELECT state_json FROM experiment_workflows WHERE id = ?").get(job.id).state_json);
  assert.equal(saved.tasks.length, 45);
  assert.equal(saved.tasks[0].results[0].length, 2);
  assert.equal(saved.tasks[0].parameterCount, 193);
  assert.equal(saved.tasks.find(function (entry) {
    return entry.label === "Normalized baseline mutation 1";
  }).changedParameters.length, 6);
  assert.equal(workflow.view(job).tasks[0].analysis.status, "inconclusive");
  const changed = structuredClone(active);
  changed.model.outputBias += 1;
  db.prepare("UPDATE app_settings SET value = ? WHERE key = 'active'").run(JSON.stringify(changed));
  assert.throws(function () { workflow.action(job, "rollback"); }, /changed since/);
  assert.deepEqual(JSON.parse(db.prepare("SELECT value FROM app_settings WHERE key = 'active'").get().value), changed);
  db.prepare("UPDATE app_settings SET value = ? WHERE key = 'active'").run(JSON.stringify(active));
  workflow.action(job, "rollback");
  assert.ok(job.promotion.rolledBackAt);
  const restored = JSON.parse(db.prepare("SELECT value FROM app_settings WHERE key = 'active'").get().value);
  assert.equal(restored.playerId, "connection-neural-1");
  assert.deepEqual(restored.model, job.baselineModel);
  assert.throws(function () { workflow.action(job, "rollback"); }, /Cannot rollback/);
  db.close();
});

test("pause drains workers, resumes without duplicate pairs, and restart preserves evidence", async function () {
  const db = database();
  const pending = [];
  const calls = [];
  let delayed = true;
  const workflow = manager(db, {
    runPair: function (data) {
      calls.push(data);
      if (!delayed) return Promise.resolve(matches(data));
      return new Promise(function (resolve) { pending.push(function () { resolve(matches(data)); }); });
    }
  });
  const job = workflow.create({ screeningPairs: 1, finalPairs: 1, workerCount: 2 });
  await waitFor(function () { return pending.length === 2; });
  assert.equal(workflow.view(job).activeWorkers, 2);
  assert.equal(workflow.view(job).tasks.reduce(function (sum, task) {
    return sum + task.inFlightPairs;
  }, 0), 2);
  workflow.action(job, "pause");
  assert.equal(job.status, "pausing");
  pending.splice(0).forEach(function (resolve) { resolve(); });
  await waitFor(function () { return job.status === "paused"; });
  assert.equal(job.completedPairs, 2);
  assert.equal(workflow.view(job).activeWorkers, 0);
  delayed = false;
  workflow.action(job, "resume");
  await waitFor(function () { return job.status === "completed" || job.status === "failed"; });
  assert.equal(job.status, "completed", job.error);
  assert.equal(calls.length, 45);
  const replacement = workflow.action(job, "restart");
  assert.notEqual(replacement.id, job.id);
  assert.equal(workflow.get(job.id).status, "restarted");
  workflow.action(replacement, "pause");
  await waitFor(function () { return replacement.status === "paused"; });
  db.close();
});

test("resuming a pending pause restores worker capacity without repeating pairs", async function () {
  const db = database();
  const pending = [];
  const calls = [];
  let delayed = true;
  const workflow = manager(db, {
    runPair: function (data) {
      calls.push(data);
      if (!delayed) return Promise.resolve(matches(data));
      return new Promise(function (resolve) { pending.push(function () { resolve(matches(data)); }); });
    }
  });
  const job = workflow.create({ screeningPairs: 3, finalPairs: 1, workerCount: 3 });
  await waitFor(function () { return pending.length === 3; });
  workflow.action(job, "pause");
  assert.equal(job.status, "pausing");
  workflow.action(job, "resume");
  assert.equal(job.status, "running");
  assert.equal(calls.length, 3);

  workflow.action(job, "pause");
  pending.shift()();
  await waitFor(function () { return workflow.view(job).activeWorkers === 2; });
  assert.equal(calls.length, 3);
  workflow.action(job, "resume");
  assert.equal(workflow.view(job).activeWorkers, 3);
  assert.equal(calls.length, 4);
  delayed = false;
  pending.splice(0).forEach(function (resolve) { resolve(); });
  await waitFor(function () { return job.status === "completed" || job.status === "failed"; });
  assert.equal(job.status, "completed", job.error);
  assert.equal(calls.length, 131);
  assert.equal(job.completedPairs, calls.length);
  assert.ok(job.tasks.every(function (task) { return Object.keys(task.results).length === task.pairs; }));
  db.close();
});

test("phase estimates account for slower tasks and never undercut a known task estimate", async function () {
  const db = database();
  const pending = [];
  const workflow = manager(db, {
    runPair: function (data) {
      return new Promise(function (resolve) { pending.push(function () { resolve(matches(data)); }); });
    }
  });
  const job = workflow.create({ screeningPairs: 10, finalPairs: 1, workerCount: 8 });
  await waitFor(function () { return pending.length === 8; });
  assert.equal(workflow.view(job).phases[0].estimatedRemainingMs, null);
  workflow.action(job, "pause");
  pending.splice(0).forEach(function (resolve) { resolve(); });
  await waitFor(function () { return job.status === "paused"; });

  const fast = job.tasks[0];
  const slow = job.tasks[1];
  fast.results = Object.fromEntries(Array.from({ length: 10 }, function (_, index) {
    return [index, matches({ challengerId: fast.challengerId })];
  }));
  fast.startedAt = fast.finishedAt = new Date().toISOString();
  fast.pairWallMs = 1000;
  slow.results = { 0: matches({ challengerId: slow.challengerId }), 1: matches({ challengerId: slow.challengerId }) };
  slow.startedAt = new Date().toISOString();
  slow.pairWallMs = 20000;

  const view = workflow.view(job);
  assert.equal(view.tasks[1].estimatedRemainingMs, 10000);
  assert.equal(view.phases[0].estimatedRemainingMs, 16563);
  assert.ok(view.phases[0].estimatedRemainingMs >= view.tasks[1].estimatedRemainingMs);
  assert.equal(view.phases[1].estimatedRemainingMs, null);
  job.tasks = [fast, slow];
  assert.equal(workflow.view(job).phases[0].estimatedRemainingMs, 10000);
  db.close();
});

test("recovers interrupted jobs and excludes unfinished and out-of-order pairs", async function () {
  const db = database();
  const workflow = manager(db, {
    runPair: function () { return new Promise(function () {}); }
  });
  const job = workflow.create({ screeningPairs: 2, finalPairs: 1, workerCount: 1 });
  await waitFor(function () { return job.tasks.length > 0; });
  const recovered = manager(db, {});
  const restored = recovered.get(job.id);
  assert.equal(restored.status, "paused");
  assert.match(restored.conclusions.at(-1).text, /Server stopped/);
  const task = restored.tasks[0];
  const data = { challengerId: task.challengerId };
  task.results[1] = matches(data);
  assert.equal(Workflow.summarizeTask(task).analysis.completedPairs, 0);
  task.results[0] = matches(data, "interrupted");
  const analysis = Workflow.summarizeTask(task).analysis;
  assert.equal(analysis.completedPairs, 1);
  assert.equal(analysis.excludedPairs, 1);
  db.close();
});

test("worker errors stop the plan and remain visible", async function () {
  const db = database();
  const workflow = manager(db, {
    runPair: async function () { throw new Error("worker failed"); }
  });
  const job = workflow.create({ screeningPairs: 1, finalPairs: 1, workerCount: 2 });
  await waitFor(function () { return job.status === "failed"; });
  assert.match(workflow.view(job).error, /worker failed/);
  assert.equal(workflow.get(job.id).phases[0].status, "failed");
  const replacement = workflow.create({ screeningPairs: 1, finalPairs: 1, workerCount: 1 });
  workflow.action(replacement, "pause");
  assert.throws(function () { workflow.action(job, "resume"); }, /Another tuning plan/);
  assert.throws(function () { workflow.action(job, "restart"); }, /Another tuning plan/);
  assert.equal(job.status, "failed");
  db.close();
});

test("promotion requires a combined score above 50% and scored pairs against both opponents", async function () {
  for (const outcome of ["draw", "interrupted"]) {
    const db = database();
    const finalSeeds = [1, 2].map(function (index) {
      return Tournament.createPairSeeds(20261128 + 500000 + index * 10000, 1)[0];
    });
    const workflow = manager(db, {
      runPair: async function (data) {
        if (!finalSeeds.includes(data.seed)) return matches(data);
        if (outcome === "interrupted" && data.seed === finalSeeds[0]) return matches(data);
        const result = matches(data, outcome === "interrupted" ? "interrupted" : "completed");
        if (outcome === "draw") result.forEach(function (match) { match.winnerId = null; });
        return result;
      }
    });
    const job = workflow.create({ screeningPairs: 1, finalPairs: 1, workerCount: 2 });
    await waitFor(function () { return ["completed", "failed"].includes(job.status); });
    assert.equal(job.status, "completed", job.error);
    assert.equal(job.promotion.status, "not-promoted");
    assert.equal(job.promotion.score, outcome === "draw" ? 0.5 : 1);
    if (outcome === "interrupted") assert.match(job.promotion.reason, /each selected opponent/i);
    assert.equal(db.prepare("SELECT value FROM app_settings WHERE key = 'active'").get(), undefined);
    db.close();
  }
});

test("selects the strongest baseline opponents and weights their final scores by scored pairs", async function () {
  const db = database();
  const finalSeeds = [4, 5].map(function (index) {
    return Tournament.createPairSeeds(20261128 + 500000 + index * 10000, 2);
  });
  const workflow = manager(db, {
    runPair: async function (data) {
      const result = matches(data);
      if (data.challengerId === "connection-neural-best") {
        if (["connection-search-2", "connection-search-3"].includes(data.championId)) {
          result.forEach(function (match) { match.winnerId = data.championId; });
        }
      } else if (data.seed === finalSeeds[1][0]) {
        result.forEach(function (match) { match.winnerId = data.championId; });
      } else if (data.seed === finalSeeds[1][1]) {
        return matches(data, "interrupted");
      }
      return result;
    }
  });
  const job = workflow.create({ screeningPairs: 1, finalPairs: 2, workerCount: 2 });
  await waitFor(function () { return ["completed", "failed"].includes(job.status); });
  assert.equal(job.status, "completed", job.error);
  assert.deepEqual(job.validationOpponents.map(function (entry) { return entry.playerId; }),
    ["connection-search-2", "connection-search-3"]);
  assert.equal(job.promotion.completedPairs, 3);
  assert.equal(job.promotion.excludedPairs, 1);
  assert.equal(job.promotion.score, 2 / 3);
  assert.equal(job.promotion.status, "promoted");
  db.close();
});

test("does not promote a mathematically tied combined score with unequal sample sizes", async function () {
  const db = database();
  const finalSeeds = [1, 2].map(function (index) {
    return new Set(Tournament.createPairSeeds(20261128 + 500000 + index * 10000, 52));
  });
  const workflow = manager(db, {
    runPair: async function (data) {
      if (finalSeeds[0].has(data.seed)) {
        if (data.pairIndex >= 2) return matches(data, "interrupted");
        const result = matches(data);
        result.forEach(function (match) { match.winnerId = data.championId; });
        return result;
      }
      const result = matches(data);
      if (finalSeeds[1].has(data.seed) && data.pairIndex >= 27) {
        result.forEach(function (match) { match.winnerId = data.championId; });
      }
      return result;
    }
  });
  const job = workflow.create({ screeningPairs: 1, finalPairs: 52, workerCount: 3 });
  await waitFor(function () { return ["completed", "failed"].includes(job.status); });
  assert.equal(job.status, "completed", job.error);
  assert.equal(job.promotion.completedPairs, 54);
  assert.equal(job.promotion.score, 0.5);
  assert.equal(job.promotion.status, "not-promoted");
  db.close();
});

test("stops validation if fewer than two baseline opponents have scored pairs", async function () {
  const db = database();
  const workflow = manager(db, {
    runPair: async function (data) {
      return data.challengerId === "connection-neural-best" && data.championId !== "connection-heuristic-1"
        ? matches(data, "interrupted") : matches(data);
    }
  });
  const job = workflow.create({ screeningPairs: 1, finalPairs: 1, workerCount: 2 });
  await waitFor(function () { return ["completed", "failed"].includes(job.status); });
  assert.equal(job.status, "failed");
  assert.match(job.error, /fewer than two baseline comparisons have scored pairs/);
  assert.equal(job.tasks.filter(function (entry) { return entry.phase === "validation"; }).length, 0);
  assert.equal(db.prepare("SELECT value FROM app_settings WHERE key = 'active'").get(), undefined);
  db.close();
});

test("limits unfinished legacy validation while retaining and scoring all saved pairs", async function () {
  const db = database();
  const pending = [];
  const initial = manager(db, {
    runPair: function (data) {
      return new Promise(function (resolve) { pending.push(function () { resolve(matches(data)); }); });
    }
  });
  const job = initial.create({ screeningPairs: 1, finalPairs: 1, workerCount: 1 });
  await waitFor(function () { return pending.length === 1; });
  initial.action(job, "pause");
  pending.shift()();
  await waitFor(function () { return job.status === "paused"; });
  const now = new Date().toISOString();
  job.tasks.forEach(function (entry) {
    entry.results = { 0: matches({ challengerId: entry.challengerId }) };
    entry.startedAt = entry.finishedAt = now;
  });
  const model = job.baselineModel;
  job.finalist = { label: "Legacy finalist", model: model, playerId: "connection-neural-1", search: null, score: 1 };
  job.phaseIndex = 4;
  job.phases.forEach(function (phase, index) { phase.status = index === 4 ? "paused" : "completed"; });
  delete job.validationPolicy;
  delete job.validationLimitVersion;
  job.finalPairs = 1000;
  const legacy = job.tasks.map(function (baseline, index) {
    const entry = structuredClone(baseline);
    entry.id = "legacy-" + index;
    entry.phase = "validation";
    entry.label = "Legacy finalist vs " + entry.championId;
    entry.challengerId = "connection-neural-1";
    entry.challengerOptions = { model: model };
    entry.pairs = 1000;
    entry.seeds = Tournament.createPairSeeds(20261128 + 510000 + index * 10000, 1000);
    const indexes = index === 0
      ? Array.from({ length: 50 }, function (_, i) { return i; }).filter(function (i) { return i !== 20; }).concat([60, 61])
      : index === 1 ? Array.from({ length: 48 }, function (_, i) { return i; }).concat([100])
        : index === 2 ? [0] : [];
    entry.results = Object.fromEntries(indexes.map(function (i) {
      const result = matches({ challengerId: entry.challengerId });
      if (index === 0 && i === 61) result.forEach(function (match) { match.winnerId = entry.championId; });
      return [i, result];
    }));
    entry.startedAt = indexes.length ? now : null;
    entry.finishedAt = null;
    return entry;
  });
  const confirmation = structuredClone(legacy[0]);
  confirmation.id = "legacy-confirmation";
  confirmation.championId = "connection-neural-baseline";
  confirmation.label = "Legacy finalist independent confirmation 1";
  job.tasks.push.apply(job.tasks, legacy.concat([confirmation]));
  db.prepare("UPDATE experiment_workflows SET state_json = ? WHERE id = ?").run(JSON.stringify(job), job.id);

  const calls = [];
  const restored = manager(db, { runPair: async function (data) { calls.push(data); return matches(data); } });
  const updated = restored.get(job.id);
  restored.action(updated, "resume");
  await waitFor(function () { return ["completed", "failed"].includes(updated.status); });
  assert.equal(updated.status, "completed", updated.error);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].championId, "connection-heuristic-2-defense");
  assert.equal(calls[0].pairIndex, 48);
  assert.equal(updated.finalPairs, 50);
  assert.equal(updated.previousFinalPairs, 1000);
  assert.equal(updated.promotion.status, "promoted");
  assert.equal(updated.promotion.completedPairs, 101);
  assert.equal(updated.promotion.score, 100 / 101);
  assert.equal(updated.tasks.find(function (entry) { return entry.id === "legacy-0"; }).pairs, 51);
  assert.equal(updated.tasks.find(function (entry) { return entry.id === "legacy-1"; }).pairs, 50);
  assert.equal(updated.tasks.find(function (entry) { return entry.id === "legacy-0"; }).results[0].length, 2);
  const excluded = updated.tasks.find(function (entry) { return entry.id === "legacy-2"; });
  assert.equal(excluded.validationExcluded, true);
  assert.equal(excluded.results[0].length, 2);
  assert.equal(updated.tasks.find(function (entry) { return entry.id === "legacy-confirmation"; }).validationExcluded, true);
  assert.ok(!restored.view(updated).tasks.some(function (entry) { return entry.id === excluded.id; }));
  const saved = JSON.parse(db.prepare("SELECT state_json FROM experiment_workflows WHERE id = ?").get(job.id).state_json);
  assert.equal(saved.tasks.find(function (entry) { return entry.id === excluded.id; }).results[0].length, 2);

  db.prepare("DELETE FROM app_settings WHERE key = 'active'").run();
  const selected = structuredClone(job);
  selected.id += "-selected";
  selected.validationPolicy = "top-two-v1";
  selected.validationOpponents = [
    { playerId: "connection-heuristic-1", incumbentScore: 1, completedPairs: 1 },
    { playerId: "connection-heuristic-2-defense", incumbentScore: 1, completedPairs: 1 }
  ];
  selected.tasks.filter(function (entry) { return entry.phase === "validation"; }).forEach(function (entry) {
    entry.validationExcluded = !["legacy-0", "legacy-1"].includes(entry.id);
  });
  db.prepare(`INSERT INTO experiment_workflows (id, started_at, updated_at, status, state_json)
    VALUES (?, ?, ?, ?, ?)`).run(selected.id, selected.startedAt, selected.updatedAt, selected.status, JSON.stringify(selected));
  calls.length = 0;
  const selectedJob = restored.get(selected.id);
  restored.action(selectedJob, "resume");
  await waitFor(function () { return ["completed", "failed"].includes(selectedJob.status); });
  assert.equal(selectedJob.status, "completed", selectedJob.error);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].pairIndex, 48);
  assert.equal(selectedJob.promotion.completedPairs, 101);
  assert.equal(selectedJob.promotion.score, 100 / 101);
  db.close();
});

test("does not overwrite a newer active player and uses the incumbent's search in comparisons", async function () {
  const db = database();
  const original = {
    model: Neural.getDefaultModel(), playerId: "connection-neural-search-1",
    search: { rootWidth: 4, searchDepth: 4, nodeLimit: 100 }
  };
  db.prepare("INSERT INTO app_settings (key, value) VALUES ('active', ?)").run(JSON.stringify(original));
  const finalSeed = Tournament.createPairSeeds(20261128 + 510000, 1)[0];
  const newer = structuredClone(original);
  newer.model.outputBias += 1;
  const calls = [];
  const workflow = manager(db, {
    runPair: async function (data) {
      calls.push(data);
      if (data.seed === finalSeed) {
        db.prepare("UPDATE app_settings SET value = ? WHERE key = 'active'").run(JSON.stringify(newer));
      }
      return matches(data);
    }
  });
  const job = workflow.create({ screeningPairs: 1, finalPairs: 1, workerCount: 2 });
  await waitFor(function () { return ["completed", "failed"].includes(job.status); });
  assert.equal(job.status, "completed", job.error);
  assert.equal(job.promotion.status, "not-promoted");
  assert.match(job.promotion.reason, /changed/);
  assert.deepEqual(JSON.parse(db.prepare("SELECT value FROM app_settings WHERE key = 'active'").get().value), newer);
  const comparison = calls.find(function (data) { return data.championId === "connection-neural-baseline"; });
  assert.equal(comparison.championOptions.activePlayerId, original.playerId);
  assert.equal(comparison.championOptions.nodeLimit, 100);
  db.close();
});

test("promotion and workflow evidence commit atomically and can be retried after failure", async function () {
  const db = database();
  let fail = true;
  const workflow = manager(db, {
    runPair: async function (data) { return matches(data); },
    saveActiveConfiguration: function (configuration) {
      db.prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('active', ?)").run(JSON.stringify(configuration));
      if (fail) throw new Error("Cannot save player");
    }
  });
  const job = workflow.create({ screeningPairs: 1, finalPairs: 1, workerCount: 2 });
  await waitFor(function () { return job.status === "failed"; });
  assert.match(job.error, /Cannot save player/);
  assert.equal(db.prepare("SELECT value FROM app_settings WHERE key = 'active'").get(), undefined);
  assert.equal(job.promotion, undefined);
  fail = false;
  workflow.action(job, "resume");
  await waitFor(function () { return ["completed", "failed"].includes(job.status); });
  assert.equal(job.status, "completed", job.error);
  assert.equal(job.promotion.status, "promoted");
  assert.ok(db.prepare("SELECT value FROM app_settings WHERE key = 'active'").get());
  db.close();
});
