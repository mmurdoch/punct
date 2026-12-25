"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const Game = require("../game.js");

test("SQLite record API preserves decision provenance through save, read, and interruption", {
  timeout: 60000
}, async function (context) {
  const database = path.join(__dirname, "..", "record-provenance-test-" + process.pid + ".sqlite");
  let child;
  context.after(async function () {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
    for (const suffix of ["", "-shm", "-wal"]) {
      if (fs.existsSync(database + suffix)) fs.unlinkSync(database + suffix);
    }
  });
  async function startServer() {
    child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
      env: Object.assign({}, process.env, { PORT: "0", PUNCT_DB_PATH: database }),
      stdio: ["ignore", "pipe", "pipe"]
    });
    return new Promise(function (resolve, reject) {
      let output = "";
      const timer = setTimeout(function () { reject(new Error("Server did not start: " + output)); }, 10000);
      function onData(chunk) {
        output += chunk.toString();
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      }
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.on("exit", function (code) {
        clearTimeout(timer);
        reject(new Error("Server exited: " + code + " " + output));
      });
    });
  }
  let base = await startServer();
  const record = {
    schemaVersion: 1, id: "provenance", ruleset: "standard", mode: "human-ai",
    status: "in-progress", startedAt: "2026-01-01T00:00:00Z",
    actions: [{ ply: 1, player: "white", controller: "computer", type: "place",
      pieceId: "W-line-middle-0", to: { anchor: { q: -5, r: 0 }, orientation: 0 }, decision: {
      schemaVersion: 1, model: { hiddenWeights: [[0.5]] },
      random: { algorithm: "mulberry32", before: 12, after: 34 },
      thinkingTimeMs: 42,
      summary: { forcingThreat: { status: "unknown", checked: 1, total: 3 },
        selection: { neuralRank: 2, inOriginalShortlist: true, tacticalOverride: null } }
    } }]
  };
  const saved = await fetch(base + "/api/records", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ record: record })
  });
  assert.equal(saved.status, 201);
  let response = await fetch(base + "/api/records/provenance");
  assert.deepEqual(await response.json(), record);
  record.actions[0].annotation = { questionable: true, note: "Consider another move" };
  response = await fetch(base + "/api/records", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ record: record })
  });
  assert.equal(response.status, 201);
  response = await fetch(base + "/api/records/provenance");
  assert.deepEqual(await response.json(), record);
  response = await fetch(base + "/api/records/provenance/interrupt", { method: "POST" });
  assert.equal(response.status, 200);
  response = await fetch(base + "/api/records/provenance");
  const interrupted = await response.json();
  assert.equal(interrupted.status, "interrupted");
  assert.deepEqual(interrupted.actions, record.actions);

  async function waitForJob(url) {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const job = await (await fetch(url)).json();
      if (job.status === "completed") return job;
      if (job.status === "failed") throw new Error(job.error);
      await new Promise(function (resolve) { setTimeout(resolve, 50); });
    }
    throw new Error("Job did not finish");
  }
  response = await fetch(base + "/api/tournaments", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      championId: "connection-neural-best", challengerId: "connection-neural-1",
      pairs: 1, seed: 3, maxPlies: 1, workerCount: 1
    })
  });
  assert.equal(response.status, 202);
  const tournament = await response.json();
  await waitForJob(base + "/api/tournaments/" + tournament.id);
  const archive = await (await fetch(base + "/api/records?source=comparison")).json();
  const tournamentRecord = archive.records.find(function (entry) {
    return entry.tournament.id === tournament.id;
  });
  const fullMatch = await (await fetch(base + "/api/records/" + encodeURIComponent(tournamentRecord.id))).json();
  assert.equal(fullMatch.actions.length, 1);
  assert.ok(fullMatch.actions[0].decision);
  assert.ok(Number.isFinite(fullMatch.actions[0].decision.thinkingTimeMs));
  assert.equal(fullMatch.actions[0].decision.random.algorithm, "mulberry32");
  assert.equal(Game.loadGameState(Game.createGameState(fullMatch.actions)).moveCount, 1);

  response = await fetch(base + "/api/tuning", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ playerId: "connection-neural-1", trials: 1, pairs: 1,
      workerCount: 1, seed: 5, maxPlies: 1 })
  });
  assert.equal(response.status, 202);
  const tuning = await response.json();
  await waitForJob(base + "/api/tuning/" + tuning.id);
  const candidates = await (await fetch(base + "/api/tuning/" + tuning.id + "/candidates")).json();
  const decision = candidates.candidates[0].gameMoves[0].decisions[0];
  assert.ok(decision.model);
  assert.ok(Number.isFinite(decision.thinkingTimeMs));
  assert.equal(decision.summary, null);
  assert.equal(decision.random.algorithm, "mulberry32");
  const game = candidates.candidates[0].gameMoves[0];
  let annotationsUrl = base + "/api/tuning/" + tuning.id + "/annotations";
  const annotation = {
    candidate: 0, pair: game.pairIndex, game: game.gameIndex, ply: 1,
    actions: game.gameState.actions.slice(0, 1),
    annotation: { questionable: true, note: "Check this move" }
  };
  const putAnnotation = function (body) {
    return fetch(annotationsUrl, {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
    });
  };
  assert.equal((await putAnnotation(annotation)).status, 200);
  const query = "?candidate=0&pair=" + game.pairIndex + "&game=" + game.gameIndex;
  let stored = await (await fetch(annotationsUrl + query)).json();
  assert.deepEqual(stored.annotations, [{
    ply: 1, actions: annotation.actions, annotation: annotation.annotation
  }]);
  child.kill();
  await once(child, "exit");
  base = await startServer();
  annotationsUrl = base + "/api/tuning/" + tuning.id + "/annotations";
  stored = await (await fetch(annotationsUrl + query)).json();
  assert.deepEqual(stored.annotations[0].annotation, annotation.annotation);
  const stale = JSON.parse(JSON.stringify(annotation));
  stale.actions[0].orientation = (stale.actions[0].orientation + 1) % 6;
  assert.equal((await putAnnotation(stale)).status, 400);
  stored = await (await fetch(annotationsUrl + query)).json();
  assert.deepEqual(stored.annotations[0].annotation, annotation.annotation);
  assert.equal((await fetch(annotationsUrl + "?candidate=0&pair=0")).status, 400);
  annotation.annotation = null;
  assert.equal((await putAnnotation(annotation)).status, 200);
  assert.deepEqual((await (await fetch(annotationsUrl + query)).json()).annotations, []);
});

test("server restart resumes tuning with its persisted historical decisions", { timeout: 90000 }, async function (context) {
  const database = path.join(__dirname, "..", "record-provenance-resume-" + process.pid + ".sqlite");
  let child;
  async function stop() {
    if (child && child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
  }
  context.after(async function () {
    await stop();
    for (const suffix of ["", "-shm", "-wal"]) {
      if (fs.existsSync(database + suffix)) fs.unlinkSync(database + suffix);
    }
  });
  async function start() {
    child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
      env: Object.assign({}, process.env, { PORT: "0", PUNCT_DB_PATH: database }),
      stdio: ["ignore", "pipe", "pipe"]
    });
    return new Promise(function (resolve, reject) {
      let output = "";
      const timer = setTimeout(function () { reject(new Error("Server did not start: " + output)); }, 10000);
      function read(chunk) {
        output += chunk.toString();
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) { clearTimeout(timer); resolve(match[0]); }
      }
      child.stdout.on("data", read);
      child.stderr.on("data", read);
      child.once("exit", function (code) {
        clearTimeout(timer);
        reject(new Error("Server exited: " + code + " " + output));
      });
    });
  }
  async function waitForJob(base, id, predicate) {
    const deadline = Date.now() + 45000;
    while (Date.now() < deadline) {
      const job = await (await fetch(base + "/api/tuning/" + id)).json();
      if (predicate(job)) return job;
      if (job.status === "failed") throw new Error(job.error);
      await new Promise(function (resolve) { setTimeout(resolve, 40); });
    }
    throw new Error("Tuning job did not reach expected state");
  }
  let base = await start();
  const response = await fetch(base + "/api/tuning", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ playerId: "connection-neural-1", trials: 1, pairs: 1,
      workerCount: 1, seed: 11, maxPlies: 3 })
  });
  assert.equal(response.status, 202);
  const id = (await response.json()).id;
  await waitForJob(base, id, function (job) {
    return job.progress.checkpoint.inProgressGames.some(function (game) {
      return game.decisions && game.decisions.length > 0;
    });
  });
  await stop();
  base = await start();
  const restored = await (await fetch(base + "/api/tuning/" + id)).json();
  assert.equal(restored.status, "interrupted");
  assert.equal(restored.canResume, true, restored.resumeError);
  const saved = restored.progress.checkpoint.inProgressGames[0];
  assert.ok(saved.decisions.length > 0);
  assert.ok(Number.isFinite(saved.decisions[0].thinkingTimeMs));
  assert.equal((await fetch(base + "/api/tuning/" + id + "/resume", { method: "POST" })).status, 202);
  await waitForJob(base, id, function (job) { return job.status === "completed"; });
  const candidates = await (await fetch(base + "/api/tuning/" + id + "/candidates")).json();
  const game = candidates.candidates[0].gameMoves.find(function (item) {
    return item.pairIndex === saved.pairIndex && item.gameIndex === saved.gameIndex;
  });
  assert.deepEqual(game.decisions.slice(0, saved.decisions.length), saved.decisions);
  assert.equal(game.decisions.length, game.gameState.actions.length);
});
