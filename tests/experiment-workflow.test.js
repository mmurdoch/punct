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

test("runs every phase, persists evidence and promotes the winning player and search", async function () {
  const db = database();
  const calls = [];
  const workflow = manager(db, {
    confirmationPairs: 1,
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
  }), [5, 12, 21, 5, 8]);
  assert.equal(calls.length, 51);
  assert.equal(job.tasks.filter(function (task) {
    return task.phase === "search" && task.search;
  }).length, 4);
  assert.equal(job.tasks.filter(function (task) {
    return task.phase === "validation" && task.label.includes("confirmation");
  }).length, 2);
  assert.equal(job.promotion.status, "promoted");
  assert.equal(job.promotion.score, 1);
  const active = JSON.parse(db.prepare("SELECT value FROM app_settings WHERE key = 'active'").get().value);
  assert.equal(active.playerId, "connection-neural-search-1");
  assert.deepEqual(active.search, { rootWidth: 2, searchDepth: 3, nodeLimit: 24 });
  assert.deepEqual(active.model, job.finalist.model);
  const saved = JSON.parse(db.prepare("SELECT state_json FROM experiment_workflows WHERE id = ?").get(job.id).state_json);
  assert.equal(saved.tasks.length, 51);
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
    confirmationPairs: 1,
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
  assert.equal(calls.length, 51);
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
    confirmationPairs: 1,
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
  assert.equal(calls.length, 137);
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

test("promotion requires a score above 50% and at least one completed pair", async function () {
  for (const outcome of ["draw", "interrupted"]) {
    const db = database();
    const finalSeed = Tournament.createPairSeeds(20261128 + 500000, 1)[0];
    const workflow = manager(db, {
      confirmationPairs: 1,
      runPair: async function (data) {
        if (data.seed !== finalSeed) return matches(data);
        const result = matches(data, outcome === "interrupted" ? "interrupted" : "completed");
        if (outcome === "draw") result.forEach(function (match) { match.winnerId = null; });
        return result;
      }
    });
    const job = workflow.create({ screeningPairs: 1, finalPairs: 1, workerCount: 2 });
    await waitFor(function () { return ["completed", "failed"].includes(job.status); });
    assert.equal(job.status, "completed", job.error);
    assert.equal(job.promotion.status, "not-promoted");
    assert.equal(job.promotion.score, outcome === "draw" ? 0.5 : null);
    assert.equal(db.prepare("SELECT value FROM app_settings WHERE key = 'active'").get(), undefined);
    db.close();
  }
});

test("does not overwrite a newer active player and uses the incumbent's search in comparisons", async function () {
  const db = database();
  const original = {
    model: Neural.getDefaultModel(), playerId: "connection-neural-search-1",
    search: { rootWidth: 4, searchDepth: 4, nodeLimit: 100 }
  };
  db.prepare("INSERT INTO app_settings (key, value) VALUES ('active', ?)").run(JSON.stringify(original));
  const finalSeed = Tournament.createPairSeeds(20261128 + 500000, 1)[0];
  const newer = structuredClone(original);
  newer.model.outputBias += 1;
  const calls = [];
  const workflow = manager(db, {
    confirmationPairs: 1,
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
  const comparison = calls.find(function (data) { return data.seed === finalSeed; });
  assert.equal(comparison.championOptions.activePlayerId, original.playerId);
  assert.equal(comparison.championOptions.nodeLimit, 100);
  db.close();
});

test("promotion and workflow evidence commit atomically and can be retried after failure", async function () {
  const db = database();
  let fail = true;
  const workflow = manager(db, {
    confirmationPairs: 1,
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
