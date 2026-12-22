"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");
const Tuner = require("../tune-weights.js");
const best = require("../computer-players/normalized-baseline-search.js");

test("Best AI promotions are atomic, persistent, and reject stale tuning runs", { timeout: 60000 }, async function (context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "punct-best-ai-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  let child;
  async function stop() {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit");
    }
  }
  context.after(async function () {
    await stop();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  async function start() {
    child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
      env: { ...process.env, PORT: "0", PUNCT_DB_PATH: databasePath },
      stdio: ["ignore", "pipe", "pipe"]
    });
    const server = child;
    return new Promise(function (resolve, reject) {
      let output = "";
      const timer = setTimeout(function () { reject(new Error("Server did not start: " + output)); }, 10000);
      server.stdout.on("data", function (chunk) {
        output += chunk.toString();
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      });
      server.stderr.on("data", function (chunk) { output += chunk.toString(); });
      server.on("exit", function (code) {
        clearTimeout(timer);
        reject(new Error("Server exited before starting (" + code + "): " + output));
      });
    });
  }
  async function waitForJob(baseUrl, id, predicate) {
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const job = await (await fetch(baseUrl + "/api/tuning/" + id)).json();
      if (predicate(job)) return job;
      if (job.status === "failed") throw new Error(job.error);
      await new Promise(function (resolve) { setTimeout(resolve, 30); });
    }
    throw new Error("Tuning job did not reach the expected state");
  }

  let baseUrl = await start();
  const model = best.getModel();
  const options = { playerId: best.id, trials: 1, pairs: 1, workerCount: 1, seed: 3, maxPlies: 1 };
  const candidate = Tuner.createNeuralCandidates(1, options.seed, model)[0];
  const progress = {
    completedTrials: 0, totalTrials: 1, currentCandidate: null, candidates: [],
    checkpoint: {
      version: 1, baselineModel: model, baselineWeights: null, currentBaselineModel: model,
      baselineCandidateIndex: null, completedTrials: 0, randomDraws: 0, best: null, candidate: candidate,
      games: ["white", "black"].map(function (color, index) {
        return { pairIndex: 0, gameIndex: index, moves: 0, match: {
          status: "completed", championColor: color,
          winnerId: best.id + "-tuning-candidate", durationMs: 0, plies: 0
        } };
      }),
      inProgressGames: [], elapsedMs: 0
    }
  };
  const database = new DatabaseSync(databasePath);
  const insert = database.prepare(`
    INSERT INTO tuning_jobs (id, started_at, updated_at, status, options_json, progress_json, result_json, error)
    VALUES (?, ?, ?, 'interrupted', ?, ?, NULL, NULL)
  `);
  const now = new Date().toISOString();
  for (const id of ["best-failure", "best-success", "best-stale"]) {
    insert.run(id, now, now, JSON.stringify(options), JSON.stringify(progress));
  }
  database.exec(`
    CREATE TRIGGER reject_best_candidate BEFORE INSERT ON tuning_candidates
    BEGIN SELECT RAISE(FAIL, 'test promotion write failure'); END
  `);
  assert.equal((await fetch(baseUrl + "/api/tuning/best-failure/resume", { method: "POST" })).status, 202);
  const failure = await waitForJob(baseUrl, "best-failure", function (job) { return job.status === "failed"; });
  assert.match(failure.error, /test promotion write failure/);
  assert.deepEqual((await (await fetch(baseUrl + "/api/best-ai-model")).json()).model, model);
  database.exec("DROP TRIGGER reject_best_candidate");
  database.close();

  assert.equal((await fetch(baseUrl + "/api/tuning/best-success/resume", { method: "POST" })).status, 202);
  const promoted = await waitForJob(baseUrl, "best-success", function (job) { return job.status === "completed"; });
  assert.equal(promoted.result.candidates[0].promoted, true);
  assert.equal(promoted.result.modelAutoUpdated, true);
  assert.deepEqual((await (await fetch(baseUrl + "/api/best-ai-model")).json()).model, candidate.model);
  assert.notDeepEqual((await (await fetch(baseUrl + "/api/neural-model")).json()).model, candidate.model);
  const stale = await (await fetch(baseUrl + "/api/tuning/best-stale")).json();
  assert.equal(stale.canResume, false);
  assert.match(stale.resumeError, /Best AI changed/);
  await stop();
  baseUrl = await start();
  assert.deepEqual((await (await fetch(baseUrl + "/api/best-ai-model")).json()).model, candidate.model);
  const legacyResult = {
    index: 0, model: candidate.model, mutations: candidate.mutations,
    changedParameters: candidate.changedParameters, score: { value: 1 },
    moves: 0, gameMoves: [], gameDurationsMs: [], durationMs: 0, promoted: true
  };
  const legacyProgress = {
    ...progress, completedTrials: 1, totalTrials: 2,
    checkpoint: {
      ...progress.checkpoint, currentBaselineModel: candidate.model, baselineCandidateIndex: 0,
      completedTrials: 1, randomDraws: 12, best: legacyResult, candidate: null, games: []
    }
  };
  const legacyDatabase = new DatabaseSync(databasePath);
  legacyDatabase.prepare("DELETE FROM app_settings WHERE key = 'best_ai_model'").run();
  legacyDatabase.prepare(`
    INSERT INTO tuning_jobs (id, started_at, updated_at, status, options_json, progress_json, result_json, error)
    VALUES ('legacy-promotion', ?, ?, 'interrupted', ?, ?, NULL, NULL)
  `).run(now, now, JSON.stringify({ ...options, trials: 2 }), JSON.stringify(legacyProgress));
  legacyDatabase.prepare("INSERT INTO tuning_candidates (job_id, candidate_index, result_json) VALUES (?, ?, ?)")
    .run("legacy-promotion", 0, JSON.stringify(legacyResult));
  legacyDatabase.close();
  assert.equal((await fetch(baseUrl + "/api/tuning/legacy-promotion/resume", { method: "POST" })).status, 202);
  assert.deepEqual((await (await fetch(baseUrl + "/api/best-ai-model")).json()).model, candidate.model);
  await fetch(baseUrl + "/api/tuning/legacy-promotion", { method: "DELETE" });
  await stop();
  baseUrl = await start();
  const nextResponse = await fetch(baseUrl + "/api/tuning", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(options)
  });
  assert.equal(nextResponse.status, 202);
  const created = await nextResponse.json();
  const next = await waitForJob(baseUrl, created.id, function (job) {
    return job.progress && job.progress.checkpoint;
  });
  assert.deepEqual(next.progress.checkpoint.baselineModel, candidate.model);
  await fetch(baseUrl + "/api/tuning/" + created.id, { method: "DELETE" });
});
