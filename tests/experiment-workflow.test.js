"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { DatabaseSync } = require("node:sqlite");
const Neural = require("../computer-players/neural.js");
const Workflow = require("../experiment-workflow.js");

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE experiment_workflows (
    id TEXT PRIMARY KEY, started_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    status TEXT NOT NULL, state_json TEXT NOT NULL
  )`);
  return db;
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

test("runs every phase, persists full evidence and does not activate the finalist", async function () {
  const db = database();
  const original = Neural.getDefaultModel();
  const calls = [];
  const manager = Workflow.createManager(db, function () { return original; }, {
    confirmationPairs: 1,
    runPair: async function (data) { calls.push(data); return matches(data); }
  });
  const job = manager.create({ screeningPairs: 1, finalPairs: 1, workerCount: 3 });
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
  assert.deepEqual(Neural.getDefaultModel(), original);
  const saved = JSON.parse(db.prepare("SELECT state_json FROM experiment_workflows WHERE id = ?").get(job.id).state_json);
  assert.equal(saved.tasks.length, 51);
  assert.equal(saved.tasks[0].results[0].length, 2);
  assert.equal(saved.tasks[0].parameterCount, 193);
  assert.equal(saved.tasks.find(function (entry) {
    return entry.label === "Normalized baseline mutation 1";
  }).changedParameters.length, 6);
  assert.equal(manager.view(job).tasks[0].analysis.status, "inconclusive");
  db.close();
});

test("pause drains workers, resumes without duplicate pairs, and restart preserves evidence", async function () {
  const db = database();
  const pending = [];
  const calls = [];
  let delayed = true;
  const manager = Workflow.createManager(db, Neural.getDefaultModel, {
    confirmationPairs: 1,
    runPair: function (data) {
      calls.push(data);
      if (!delayed) return Promise.resolve(matches(data));
      return new Promise(function (resolve) { pending.push(function () { resolve(matches(data)); }); });
    }
  });
  const job = manager.create({ screeningPairs: 1, finalPairs: 1, workerCount: 2 });
  await waitFor(function () { return pending.length === 2; });
  manager.action(job, "pause");
  assert.equal(job.status, "pausing");
  pending.splice(0).forEach(function (resolve) { resolve(); });
  await waitFor(function () { return job.status === "paused"; });
  assert.equal(job.completedPairs, 2);
  delayed = false;
  manager.action(job, "resume");
  await waitFor(function () { return job.status === "completed" || job.status === "failed"; });
  assert.equal(job.status, "completed", job.error);
  assert.equal(calls.length, 51);
  const replacement = manager.action(job, "restart");
  assert.notEqual(replacement.id, job.id);
  assert.equal(manager.get(job.id).status, "restarted");
  manager.action(replacement, "pause");
  await waitFor(function () { return replacement.status === "paused"; });
  db.close();
});

test("recovers interrupted jobs and excludes unfinished and out-of-order pairs", async function () {
  const db = database();
  const manager = Workflow.createManager(db, Neural.getDefaultModel, {
    runPair: function () { return new Promise(function () {}); }
  });
  const job = manager.create({ screeningPairs: 2, finalPairs: 1, workerCount: 1 });
  await waitFor(function () { return job.tasks.length > 0; });
  const recovered = Workflow.createManager(db, Neural.getDefaultModel, {});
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
  const manager = Workflow.createManager(db, Neural.getDefaultModel, {
    runPair: async function () { throw new Error("worker failed"); }
  });
  const job = manager.create({ screeningPairs: 1, finalPairs: 1, workerCount: 2 });
  await waitFor(function () { return job.status === "failed"; });
  assert.match(manager.view(job).error, /worker failed/);
  assert.equal(manager.get(job.id).phases[0].status, "failed");
  const replacement = manager.create({ screeningPairs: 1, finalPairs: 1, workerCount: 1 });
  manager.action(replacement, "pause");
  assert.throws(function () { manager.action(job, "resume"); }, /Another tuning plan/);
  assert.throws(function () { manager.action(job, "restart"); }, /Another tuning plan/);
  assert.equal(job.status, "failed");
  db.close();
});
