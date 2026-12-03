"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { once } = require("node:events");
const { DatabaseSync } = require("node:sqlite");

test("local server persists games and parallel comparison matches in SQLite", {
  timeout: 60000
}, async function (context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "punct-server-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  const legacyDatabase = new DatabaseSync(databasePath);
  legacyDatabase.exec(`
    CREATE TABLE tournaments (
      id TEXT PRIMARY KEY,
      started_at TEXT NOT NULL,
      finished_at TEXT,
      seed INTEGER NOT NULL,
      pairs INTEGER NOT NULL,
      champion_id TEXT NOT NULL,
      challenger_id TEXT NOT NULL,
      engine_version TEXT NOT NULL,
      max_plies INTEGER NOT NULL,
      worker_count INTEGER NOT NULL,
      status TEXT NOT NULL,
      completed_matches INTEGER NOT NULL DEFAULT 0,
      summary_json TEXT,
      error_message TEXT
    );
    CREATE TABLE tournament_matches (
      id TEXT PRIMARY KEY,
      tournament_id TEXT NOT NULL REFERENCES tournaments(id),
      pair_index INTEGER NOT NULL,
      match_index INTEGER NOT NULL,
      seed INTEGER NOT NULL,
      champion_color TEXT NOT NULL,
      status TEXT NOT NULL,
      winner_id TEXT,
      winner_color TEXT,
      win_method TEXT NOT NULL,
      result TEXT,
      score_json TEXT,
      plies INTEGER NOT NULL,
      duration_ms INTEGER NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT NOT NULL,
      search_text TEXT NOT NULL,
      actions_json TEXT NOT NULL,
      UNIQUE(tournament_id, pair_index, match_index)
    )
  `);
  legacyDatabase.close();
  const child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
    env: Object.assign({}, process.env, {
      PORT: "0",
      PUNCT_DB_PATH: databasePath
    }),
    stdio: ["ignore", "pipe", "pipe"]
  });
  let baseUrl;
  let startupOutput = "";
  const startup = new Promise(function (resolve, reject) {
    const timer = setTimeout(function () {
      reject(new Error("Local server did not start. Output: " + startupOutput));
    }, 10000);
    child.stdout.on("data", function (chunk) {
      startupOutput += chunk.toString();
      const match = startupOutput.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });
    child.stderr.on("data", function (chunk) {
      startupOutput += chunk.toString();
    });
    child.on("exit", function (code) {
      if (!baseUrl) {
        clearTimeout(timer);
        reject(new Error("Local server exited before starting (" + code + "). " + startupOutput));
      }
    });
  });
  context.after(async function () {
    if (child.exitCode === null) {
      child.kill();
      await once(child, "exit");
    }
    fs.rmSync(directory, { recursive: true, force: true });
  });

  baseUrl = await startup;
  const healthResponse = await fetch(baseUrl + "/api/health");
  assert.equal(healthResponse.status, 200);
  assert.equal((await healthResponse.json()).ok, true);
  for (const playerScript of [
    "balanced.js",
    "defensive.js",
    "index.js",
    "search.js",
    "search-2.js",
    "search-3.js",
    "shared.js"
  ]) {
    const response = await fetch(baseUrl + "/computer-players/" + playerScript);
    assert.equal(response.status, 200, playerScript + " should be served");
  }
  const workerSettingsResponse = await fetch(baseUrl + "/api/settings/worker-count");
  const workerSettings = await workerSettingsResponse.json();
  assert.equal(workerSettings.maxWorkerCount, 50);
  assert.equal(workerSettings.workerCount, Math.min(10, workerSettings.maxWorkerCount));
  const maximumWorkerSettingsResponse = await fetch(baseUrl + "/api/settings/worker-count", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workerCount: workerSettings.maxWorkerCount })
  });
  assert.equal(maximumWorkerSettingsResponse.status, 200);
  assert.equal((await maximumWorkerSettingsResponse.json()).workerCount, 50);
  const savedWorkerSettingsResponse = await fetch(baseUrl + "/api/settings/worker-count", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workerCount: 1 })
  });
  assert.equal(savedWorkerSettingsResponse.status, 200);
  assert.equal((await savedWorkerSettingsResponse.json()).workerCount, 1);
  const invalidWorkerSettingsResponse = await fetch(baseUrl + "/api/settings/worker-count", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workerCount: workerSettings.maxWorkerCount + 1 })
  });
  assert.equal(invalidWorkerSettingsResponse.status, 400);
  const foreignRequest = await fetch(baseUrl + "/api/records", {
    headers: { Origin: "http://example.invalid" }
  });
  assert.equal(foreignRequest.status, 403);

  const savedRecord = {
    schemaVersion: 1,
    id: "server-test-game",
    ruleset: "standard",
    mode: "human-human",
    status: "completed",
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:01:00.000Z",
    players: { white: "human", black: "human" },
    actions: [],
    outcome: { winner: "white", result: "White wins by connecting opposite sides.", score: null }
  };
  const saveResponse = await fetch(baseUrl + "/api/records", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ record: savedRecord })
  });
  assert.equal(saveResponse.status, 201);
  const archiveResponse = await fetch(baseUrl + "/api/records?mode=human-human&winMethod=connection");
  const archive = await archiveResponse.json();
  assert.equal(archive.total, 1);
  assert.equal(archive.records[0].id, savedRecord.id);
  assert.equal(archive.records[0].winMethod, "connection");

  const legacyTournament = {
    startedAt: "2025-01-01T00:00:00.000Z",
    finishedAt: "2025-01-01T00:01:00.000Z",
    seed: 3,
    pairs: 1,
    championId: "connection-heuristic-1",
    challengerId: "connection-heuristic-2-defense",
    matches: [
      {
        seed: 3,
        championColor: "white",
        status: "completed",
        winnerId: "connection-heuristic-1",
        result: "White wins by connecting opposite sides.",
        plies: 10,
        durationMs: 100,
        actions: []
      },
      {
        seed: 3,
        championColor: "black",
        status: "completed",
        winnerId: "connection-heuristic-1",
        result: "Black wins by connecting opposite sides.",
        plies: 11,
        durationMs: 110,
        actions: []
      }
    ]
  };
  const legacyResponse = await fetch(baseUrl + "/api/legacy-import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "legacy-server-test",
      records: [],
      tournaments: [legacyTournament]
    })
  });
  const legacyImport = await legacyResponse.json();
  assert.equal(legacyImport.tournamentMatches, 2);
  const legacyArchiveResponse = await fetch(
    baseUrl + "/api/records?source=comparison&outcome=white&winMethod=connection"
  );
  const legacyArchive = await legacyArchiveResponse.json();
  assert.equal(legacyArchive.total, 1);
  assert.equal(legacyArchive.records[0].outcome.winner, "white");
  const legacyTournamentResponse = await fetch(baseUrl + "/api/tournaments?limit=1");
  const legacyResult = (await legacyTournamentResponse.json()).tournaments[0];
  assert.equal(legacyResult.analysis.completedPairs, 1);
  assert.equal(legacyResult.analysisRuns, 1);
  const duplicateSeedImport = await fetch(baseUrl + "/api/legacy-import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "legacy-server-test-duplicate",
      records: [],
      tournaments: [Object.assign({}, legacyTournament, {
        startedAt: "2025-02-01T00:00:00.000Z",
        finishedAt: "2025-02-01T00:01:00.000Z"
      })]
    })
  });
  assert.equal(duplicateSeedImport.status, 200);
  const pooledResponse = await fetch(baseUrl + "/api/tournaments?limit=1");
  const pooledTournament = (await pooledResponse.json()).tournaments[0];
  assert.equal(pooledTournament.analysis.completedPairs, 1);
  assert.equal(pooledTournament.analysisRuns, 1);
  const repeatedImportResponse = await fetch(baseUrl + "/api/legacy-import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source: "legacy-server-test",
      records: [],
      tournaments: []
    })
  });
  assert.equal((await repeatedImportResponse.json()).alreadyImported, true);

  const tournamentResponse = await fetch(baseUrl + "/api/tournaments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      championId: "connection-heuristic-1",
      challengerId: "connection-heuristic-2-defense",
      pairs: 2,
      seed: 32811,
      maxPlies: 1,
      workerCount: 1
    })
  });
  assert.equal(tournamentResponse.status, 202);
  const started = await tournamentResponse.json();
  assert.ok(started.workerCount >= 1 && started.workerCount <= 2);

  let tournament;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const response = await fetch(baseUrl + "/api/tournaments/" + started.id);
    tournament = await response.json();
    if (["completed", "failed", "cancelled"].includes(tournament.status)) break;
    await new Promise(function (resolve) { setTimeout(resolve, 100); });
  }
  assert.equal(tournament.status, "completed", tournament.error || "Tournament did not finish.");
  assert.equal(tournament.matches.length, 4);
  assert.equal(tournament.sequentialAnalysis.method, "bounded-pair-score-confidence-sequence-v1");
  assert.equal(tournament.sequentialAnalysis.completedPairs, 0);
  assert.equal(tournament.sequentialAnalysis.excludedPairs, 2);
  assert.equal(tournament.sequentialAnalysis.status, "inconclusive");
  assert.equal(tournament.sequentialAnalysis.stopReason, "maximum-pairs");
  assert.equal(tournament.sequentialHistory.length, 3);
  assert.deepEqual(tournament.sequentialHistory.map(function (point) {
    return point.examinedPairs;
  }), [0, 1, 2]);
  assert.deepEqual(tournament.sequentialHistory.map(function (point) {
    return [point.lowerBound, point.upperBound];
  }), [[0, 1], [0, 1], [0, 1]]);
  assert.equal(tournament.workerCount, 1);
  assert.equal(tournament.performanceDiagnostics.stages.length, 1);
  const stage = tournament.performanceDiagnostics.stages[0];
  assert.equal(stage.status, "completed");
  assert.equal(stage.workerCount, 1);
  assert.equal(stage.pairs, 2);
  assert.equal(stage.matchCount, 4);
  assert.ok(stage.wallMs > 0);
  assert.ok(stage.aiActionMs > 0);
  assert.ok(stage.workerRuntimeMs > 0);
  assert.ok(Number.isFinite(stage.mainEventLoopUtilizationPercent));
  const persistedDatabase = new DatabaseSync(databasePath);
  const persistedDiagnostics = persistedDatabase.prepare(
    "SELECT performance_json, sequential_analysis_json, sequential_history_json " +
      "FROM tournaments WHERE id = ?"
  ).get(started.id);
  assert.ok(persistedDiagnostics.performance_json);
  assert.equal(JSON.parse(persistedDiagnostics.performance_json).stages.length, 1);
  assert.equal(
    JSON.parse(persistedDiagnostics.sequential_analysis_json).stopReason,
    "maximum-pairs"
  );
  assert.equal(JSON.parse(persistedDiagnostics.sequential_history_json).length, 3);
  persistedDatabase.close();
  assert.equal(tournament.matches.every(function (match) {
    return match.status === "interrupted" && match.winMethod === "unfinished";
  }), true);

  const comparisonArchive = await fetch(baseUrl + "/api/records?source=comparison&winMethod=unfinished");
  const comparisonRecords = await comparisonArchive.json();
  assert.equal(comparisonRecords.total, 4);
  const gameRecord = await fetch(baseUrl + "/api/records/" + encodeURIComponent(
    comparisonRecords.records.find(function (record) {
      return record.tournament.id === started.id;
    }).id
  ));
  const fullRecord = await gameRecord.json();
  assert.equal(fullRecord.actions.length, 1);
  assert.equal(fullRecord.source, undefined);
  assert.equal(fullRecord.winMethod, "unfinished");
});
