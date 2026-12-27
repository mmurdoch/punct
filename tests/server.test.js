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
  timeout: 180000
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
  const neuralModelResponse = await fetch(baseUrl + "/api/neural-model");
  assert.equal(neuralModelResponse.status, 200);
  const neuralModel = await neuralModelResponse.json();
  const bestAiModel = await (await fetch(baseUrl + "/api/best-ai-model")).json();
  assert.equal(bestAiModel.model.hiddenWeights[0][7], -143.1511326879263);
  assert.equal(neuralModel.model.hiddenWeights[2][1], 1.2358717805473134);
  assert.equal(neuralModel.playerId, "connection-neural-1");
  assert.equal(neuralModel.search, null);
  for (const page of ["/neural-network.html", "/neural-network.js", "/game-search-worker.js",
    "/computer-players/ai.js"]) {
    const response = await fetch(baseUrl + page);
    assert.equal(response.status, 200, page + " should be served");
  }
  for (const page of [
    "/",
    "/index.html",
    "/ai-comparison.html",
    "/ai-player.html",
    "/best-ai.html",
    "/neural-network.html",
    "/records.html"
  ]) {
    const response = await fetch(baseUrl + page);
    assert.equal(response.status, 200, page + " should be served");
  }
  const aiPlayerHtml = await (await fetch(baseUrl + "/ai-player.html")).text();
  assert.match(aiPlayerHtml, /<title>PÜNCT — AI Player<\/title>/);
  assert.match(aiPlayerHtml, /How the <em>AI Player<\/em> works/);
  assert.match(aiPlayerHtml, /class="best-ai-step best-ai-network" href="neural-network\.html"/);
  assert.match(aiPlayerHtml, /same Best AI model/);
  assert.equal(await (await fetch(baseUrl + "/best-ai.html")).text(), aiPlayerHtml);
  for (const page of ["/", "/ai-comparison.html", "/ai-player.html", "/neural-network.html", "/records.html"]) {
    const html = await (await fetch(baseUrl + page)).text();
    assert.match(html, /href="ai-player\.html"(?: aria-current="page")?>AI Player<\/a>/, page);
    const header = html.match(/<header\b[\s\S]*?<\/header>/);
    assert.ok(header, page);
    if (page !== "/") {
      assert.match(header[0], /href="index\.html">Play<\/a>/, page);
    }
    if (["/", "/ai-comparison.html", "/ai-player.html",
      "/neural-network.html"].includes(page)) {
      assert.match(header[0], /href="records\.html">Game history<\/a>/, page);
    }
    assert.doesNotMatch(header[0], /href="neural-network\.html"/, page);
    if (page !== "/ai-player.html") {
      assert.doesNotMatch(html, /href="neural-network\.html"/, page);
    }
  }
  assert.equal((await fetch(baseUrl + "/ai-tuning.html")).status, 404);
  assert.equal((await fetch(baseUrl + "/api/experiment-workflow")).status, 404);
  const historicalDatabase = new DatabaseSync(databasePath);
  historicalDatabase.prepare(`
    INSERT INTO tuning_jobs (id, started_at, updated_at, status, options_json, progress_json)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run("retired-tuning", "2026-01-01", "2026-01-01", "interrupted",
    JSON.stringify({ playerId: "connection-heuristic-1" }), "{}");
  historicalDatabase.close();
  const retired = await (await fetch(baseUrl + "/api/tuning/retired-tuning")).json();
  assert.equal(retired.canResume, false);
  assert.match(retired.resumeError, /retired player/);
  assert.equal((await fetch(baseUrl + "/api/tuning/retired-tuning/resume", { method: "POST" })).status, 400);
  const comparisonHtml = await (await fetch(baseUrl + "/ai-comparison.html")).text();
  assert.doesNotMatch(comparisonHtml, /id="experiment-workflow-title"/);
  assert.match(comparisonHtml, /id="tuning-title"/);
  assert.doesNotMatch(comparisonHtml, /Tournament setup|id="tuning-player"/);
  assert.match(comparisonHtml, /temporary mutations of Best AI/);
  assert.equal((await fetch(baseUrl + "/ai-control-mockup.html")).status, 404);
  assert.equal((await fetch(baseUrl + "/ai-control-mockup.js")).status, 404);
  assert.doesNotMatch(comparisonHtml, /Control mockup/);
  for (const playerScript of [
    "index.js",
    "neural.js",
    "neural-search.js",
    "shared.js"
  ]) {
    const response = await fetch(baseUrl + "/computer-players/" + playerScript);
    assert.equal(response.status, 200, playerScript + " should be served");
  }
  for (const asset of ["index.js", "player.js", "punct_player.wasm"]) {
    const response = await fetch(baseUrl + "/prototypes/rust-forcing/" + asset);
    assert.equal(response.status, 200, asset + " should be served");
    if (asset.endsWith(".wasm")) {
      assert.equal(response.headers.get("content-type"), "application/wasm");
      assert.equal(WebAssembly.validate(await response.arrayBuffer()), true);
    }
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
  const invalidTuningResponse = await fetch(baseUrl + "/api/tuning", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      playerId: "connection-search-1",
      trials: 1,
      pairs: 1,
      seed: 1
    })
  });
  assert.equal(invalidTuningResponse.status, 400);
  const startedTuningResponse = await fetch(baseUrl + "/api/tuning", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      playerId: "connection-neural-1",
      trials: 100,
      pairs: 1,
      seed: 1,
      maxPlies: 1
    })
  });
  assert.equal(startedTuningResponse.status, 202);
  const startedTuning = await startedTuningResponse.json();
  assert.equal(startedTuning.options.workerCount, 10);
  const duplicateTuningResponse = await fetch(baseUrl + "/api/tuning", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      playerId: "connection-neural-1",
      trials: 1,
      pairs: 1,
      seed: 2
    })
  });
  assert.equal(duplicateTuningResponse.status, 400);
  const cancelledTuningResponse = await fetch(
    baseUrl + "/api/tuning/" + startedTuning.id,
    { method: "DELETE" }
  );
  assert.equal(cancelledTuningResponse.status, 202);
  let tuning;
  const tuningDeadline = Date.now() + 60000;
  while (Date.now() < tuningDeadline) {
    const response = await fetch(baseUrl + "/api/tuning/" + startedTuning.id);
    tuning = await response.json();
    if (["completed", "cancelled", "failed"].includes(tuning.status)) break;
    await new Promise(function (resolve) { setTimeout(resolve, 50); });
  }
  assert.equal(tuning.status, "cancelled", tuning.error || "Tuning did not cancel.");
  assert.equal(tuning.result.cancelled, true);
  const neuralTuningResponse = await fetch(baseUrl + "/api/tuning", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      playerId: "connection-neural-1",
      trials: 1,
      pairs: 1,
      workerCount: 2,
      seed: 3,
      maxPlies: 1
    })
  });
  assert.equal(neuralTuningResponse.status, 202);
  const neuralTuningJob = await neuralTuningResponse.json();
  assert.equal(neuralTuningJob.options.workerCount, 2);
  let neuralTuning;
  const neuralTuningDeadline = Date.now() + 30000;
  while (Date.now() < neuralTuningDeadline) {
    const response = await fetch(baseUrl + "/api/tuning/" + neuralTuningJob.id);
    neuralTuning = await response.json();
    if (["completed", "cancelled", "failed"].includes(neuralTuning.status)) break;
    await new Promise(function (resolve) { setTimeout(resolve, 50); });
  }
  assert.equal(neuralTuning.status, "completed", neuralTuning.error || "Neural tuning did not complete.");
  assert.equal(neuralTuning.result.candidates[0].moves, 2);
  assert.equal(neuralTuning.progress.candidates[0].moves, 2);
  assert.deepEqual(neuralTuning.result.candidates[0].gameMoves.map(function (game) {
    return { pairIndex: game.pairIndex, gameIndex: game.gameIndex, moves: game.moves, status: game.status };
  }), [
    { pairIndex: 0, gameIndex: 0, moves: 1, status: "finished" },
    { pairIndex: 0, gameIndex: 1, moves: 1, status: "finished" }
  ]);
  assert.deepEqual(neuralTuning.progress.candidates[0].gameMoves.map(function (game) {
    return { pairIndex: game.pairIndex, gameIndex: game.gameIndex, moves: game.moves, status: game.status };
  }), neuralTuning.result.candidates[0].gameMoves.map(function (game) {
    return { pairIndex: game.pairIndex, gameIndex: game.gameIndex, moves: game.moves, status: game.status };
  }));
  assert.ok(neuralTuning.progress.candidates[0].gameMoves.every(function (game) { return game.hasGameState; }));
  assert.equal(neuralTuning.result.modelSaved, false);
  assert.equal(neuralTuning.result.modelAutoUpdated, false);
  assert.equal(neuralTuning.result.modelSourceUpdated, false);
  assert.equal(neuralTuning.result.sourceUpdateError, null);
  const savedNeuralModelResponse = await fetch(baseUrl + "/api/neural-model");
  assert.deepEqual(
    (await savedNeuralModelResponse.json()).model,
    neuralTuning.result.baselineModel
  );
  const continuousTuningResponse = await fetch(baseUrl + "/api/tuning", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      playerId: "connection-neural-1",
      trials: null,
      pairs: 1,
      seed: 5,
      maxPlies: 1
    })
  });
  assert.equal(continuousTuningResponse.status, 202);
  const continuousTuningJob = await continuousTuningResponse.json();
  const continuousTuningCancelResponse = await fetch(
    baseUrl + "/api/tuning/" + continuousTuningJob.id,
    { method: "DELETE" }
  );
  assert.equal(continuousTuningCancelResponse.status, 202);
  let continuousTuning;
  const continuousTuningDeadline = Date.now() + 30000;
  while (Date.now() < continuousTuningDeadline) {
    const response = await fetch(baseUrl + "/api/tuning/" + continuousTuningJob.id);
    continuousTuning = await response.json();
    if (["completed", "cancelled", "failed"].includes(continuousTuning.status)) break;
    await new Promise(function (resolve) { setTimeout(resolve, 50); });
  }
  assert.equal(
    continuousTuning.status,
    "cancelled",
    continuousTuning.error || "Continuous tuning did not stop after cancellation."
  );
  assert.equal(continuousTuning.options.trials, null);
  assert.equal(continuousTuning.result.cancelled, true);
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
  assert.deepEqual(legacyArchive.matchingStats, { completed: 1, interrupted: 0 });
  const firstPage = await (await fetch(baseUrl + "/api/records?source=comparison&limit=1&offset=0")).json();
  const secondPage = await (await fetch(baseUrl + "/api/records?source=comparison&limit=1&offset=1")).json();
  assert.equal(firstPage.total, secondPage.total);
  assert.notEqual(firstPage.records[0].id, secondPage.records[0].id);
  assert.equal(firstPage.records[0].startedAt, secondPage.records[0].startedAt);
  const legacyRecord = await (await fetch(
    baseUrl + "/api/records/" + encodeURIComponent(legacyArchive.records[0].id)
  )).json();
  assert.equal(legacyRecord.tournament.championId, "connection-heuristic-1");
  assert.equal(legacyRecord.tournament.challengerId, "connection-heuristic-2-defense");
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
      championId: "connection-neural-1",
      challengerId: "connection-neural-best",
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
  assert.equal(tournament.engineVersion, require("../tournament.js").ENGINE_VERSION);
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

  const neuralTournamentResponse = await fetch(baseUrl + "/api/tournaments", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      championId: "connection-neural-best",
      challengerId: "connection-neural-1",
      pairs: 1,
      seed: 4,
      maxPlies: 1,
      workerCount: 1
    })
  });
  assert.equal(neuralTournamentResponse.status, 202);
  const neuralTournamentJob = await neuralTournamentResponse.json();
  let neuralTournament;
  const neuralTournamentDeadline = Date.now() + 30000;
  while (Date.now() < neuralTournamentDeadline) {
    const response = await fetch(baseUrl + "/api/tournaments/" + neuralTournamentJob.id);
    neuralTournament = await response.json();
    if (["completed", "cancelled", "interrupted", "failed"].includes(neuralTournament.status)) {
      break;
    }
    await new Promise(function (resolve) { setTimeout(resolve, 50); });
  }
  assert.equal(
    neuralTournament.status,
    "completed",
    neuralTournament.error || "Comparison with the persisted neural model did not complete."
  );
});

test("player tuning results survive server restart, including interrupted progress", {
  timeout: 180000
}, async function (context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "punct-tuning-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  let child;
  async function stopServer() {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill();
      await once(child, "exit");
    }
  }
  context.after(async function () {
    await stopServer();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  async function startServer() {
    child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
      env: Object.assign({}, process.env, { PORT: "0", PUNCT_DB_PATH: databasePath }),
      stdio: ["ignore", "pipe", "pipe"]
    });
    const processToStart = child;
    return new Promise(function (resolve, reject) {
      let output = "";
      const timer = setTimeout(function () { reject(new Error("Server did not start: " + output)); }, 10000);
      processToStart.stdout.on("data", function (chunk) {
        output += chunk.toString();
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (match) {
          clearTimeout(timer);
          resolve(match[0]);
        }
      });
      processToStart.stderr.on("data", function (chunk) { output += chunk.toString(); });
      processToStart.on("exit", function (code) {
        clearTimeout(timer);
        reject(new Error("Server exited before starting (" + code + "): " + output));
      });
    });
  }
  async function startTuning(baseUrl, trials, overrides) {
    const response = await fetch(baseUrl + "/api/tuning", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.assign({
        playerId: "connection-neural-1", trials: trials, pairs: 1,
        workerCount: 1, seed: 3, maxPlies: 1
      }, overrides || {}))
    });
    assert.equal(response.status, 202);
    return (await response.json()).id;
  }
  async function waitForJob(baseUrl, id, predicate, timeoutMs) {
    const deadline = Date.now() + (timeoutMs || 90000);
    while (Date.now() < deadline) {
      const job = await (await fetch(baseUrl + "/api/tuning/" + id)).json();
      if (predicate(job)) return job;
      assert.notEqual(job.status, "failed", job.error);
      await new Promise(function (resolve) { setTimeout(resolve, 30); });
    }
    throw new Error("Tuning job did not reach the expected state");
  }

  let baseUrl = await startServer();
  const completedId = await startTuning(baseUrl, 1);
  const completed = await waitForJob(baseUrl, completedId, function (job) {
    return job.status === "completed";
  });
  const database = new DatabaseSync(databasePath);
  database.exec(`
    CREATE TRIGGER reject_tuning_candidate BEFORE INSERT ON tuning_candidates
    BEGIN SELECT RAISE(FAIL, 'test write failure'); END
  `);
  const failedId = await startTuning(baseUrl, 1);
  const failed = await waitForJob(baseUrl, failedId, function (job) {
    return job.status === "failed";
  });
  assert.match(failed.error, /Could not save player tuning results:.*test write failure/);
  database.exec("DROP TRIGGER reject_tuning_candidate");
  database.close();
  const interruptedId = await startTuning(baseUrl, null, { maxPlies: 2 });
  const partialGame = await waitForJob(baseUrl, interruptedId, function (job) {
    return job.progress.completedTrials >= 2 && job.progress.checkpoint.games.length === 1 &&
      job.progress.checkpoint.inProgressGames.some(function (game) {
        return game.gameState.actions.length === 1;
      });
  });
  await stopServer();
  const checkpointDatabase = new DatabaseSync(databasePath);
  checkpointDatabase.prepare(
    "DELETE FROM tuning_candidates WHERE job_id = ? AND candidate_index >= ?"
  ).run(interruptedId, partialGame.progress.completedTrials);
  checkpointDatabase.prepare("UPDATE tuning_jobs SET progress_json = ? WHERE id = ?")
    .run(JSON.stringify(partialGame.progress), interruptedId);
  checkpointDatabase.close();
  baseUrl = await startServer();

  const restored = await (await fetch(baseUrl + "/api/tuning/" + completedId)).json();
  assert.equal(restored.status, "completed");
  assert.deepEqual(restored.result, completed.result);
  const interrupted = await (await fetch(baseUrl + "/api/tuning/" + interruptedId)).json();
  assert.equal(interrupted.status, "interrupted");
  assert.equal(interrupted.canResume, true, interrupted.resumeError);
  assert.ok(interrupted.progress.completedTrials >= 2);
  const latest = await (await fetch(baseUrl + "/api/tuning?limit=1")).json();
  assert.equal(latest.jobs[0].id, interruptedId);
  const candidates = await (await fetch(
    baseUrl + "/api/tuning/" + interruptedId + "/candidates?limit=1&offset=1"
  )).json();
  assert.equal(candidates.candidates.length, 1);
  assert.equal(candidates.candidates[0].index, 1);
  assert.ok(candidates.candidates[0].model);
  const savedCandidate = await (await fetch(
    baseUrl + "/api/tuning/" + completedId + "/candidates"
  )).json();
  assert.deepEqual(savedCandidate.candidates, completed.result.candidates);

  const firstResume = await fetch(baseUrl + "/api/tuning/" + interruptedId + "/resume", { method: "POST" });
  assert.equal(firstResume.status, 202, await firstResume.text());
  const resumed = await waitForJob(baseUrl, interruptedId, function (job) {
    return job.progress.completedTrials > interrupted.progress.completedTrials;
  });
  const resumedCandidate = await (await fetch(
    baseUrl + "/api/tuning/" + interruptedId + "/candidates?limit=1&offset=" +
      interrupted.progress.completedTrials
  )).json();
  const savedGame = interrupted.progress.checkpoint.games[0];
  const activeGame = interrupted.progress.checkpoint.inProgressGames[0];
  assert.ok(resumedCandidate.candidates[0].gameMoves.some(function (game) {
    return game.pairIndex === savedGame.pairIndex && game.gameIndex === savedGame.gameIndex &&
      game.moves === savedGame.moves && game.status === "finished";
  }));
  assert.ok(resumedCandidate.candidates[0].gameDurationsMs.includes(savedGame.match.durationMs));
  const continuedGame = resumedCandidate.candidates[0].gameMoves.find(function (game) {
    return game.pairIndex === activeGame.pairIndex && game.gameIndex === activeGame.gameIndex;
  });
  assert.deepEqual(continuedGame.gameState.actions.slice(0, activeGame.gameState.actions.length),
    activeGame.gameState.actions);
  assert.equal(continuedGame.moves, 2);
  const duplicateResume = await fetch(baseUrl + "/api/tuning/" + interruptedId + "/resume", { method: "POST" });
  assert.equal(duplicateResume.status, 400);
  const retained = await (await fetch(
    baseUrl + "/api/tuning/" + interruptedId + "/candidates?limit=1&offset=1"
  )).json();
  assert.deepEqual(retained.candidates[0], candidates.candidates[0]);
  await stopServer();
  baseUrl = await startServer();
  const interruptedAgain = await (await fetch(baseUrl + "/api/tuning/" + interruptedId)).json();
  assert.equal(interruptedAgain.status, "interrupted");
  assert.ok(interruptedAgain.progress.completedTrials >= resumed.progress.completedTrials);
  assert.equal(interruptedAgain.canResume, true, interruptedAgain.resumeError);
  const secondResume = await fetch(baseUrl + "/api/tuning/" + interruptedId + "/resume", { method: "POST" });
  assert.equal(secondResume.status, 202, await secondResume.text());
  await waitForJob(baseUrl, interruptedId, function (job) {
    return job.progress.completedTrials > interruptedAgain.progress.completedTrials;
  });
  const pauseResponse = await fetch(baseUrl + "/api/tuning/" + interruptedId + "/pause", { method: "POST" });
  assert.equal(pauseResponse.status, 202);
  const paused = await waitForJob(baseUrl, interruptedId, function (job) {
    return job.status === "paused";
  });
  assert.equal(paused.canResume, true, paused.resumeError);
  await new Promise(function (resolve) { setTimeout(resolve, 100); });
  assert.deepEqual((await (await fetch(baseUrl + "/api/tuning/" + interruptedId)).json()).progress, paused.progress);
  await stopServer();
  baseUrl = await startServer();
  const pausedAfterRestart = await (await fetch(baseUrl + "/api/tuning/" + interruptedId)).json();
  assert.equal(pausedAfterRestart.status, "paused");
  assert.equal(pausedAfterRestart.canResume, true, pausedAfterRestart.resumeError);
  assert.deepEqual(pausedAfterRestart.progress, paused.progress);
  const resumePaused = await fetch(baseUrl + "/api/tuning/" + interruptedId + "/resume", { method: "POST" });
  assert.equal(resumePaused.status, 202, await resumePaused.text());
  await waitForJob(baseUrl, interruptedId, function (job) {
    return job.progress.completedTrials > paused.progress.completedTrials;
  });
  assert.equal((await fetch(baseUrl + "/api/tuning/" + interruptedId + "/pause", { method: "POST" })).status, 202);
  await waitForJob(baseUrl, interruptedId, function (job) { return job.status === "paused"; });
  const finishPaused = await fetch(baseUrl + "/api/tuning/" + interruptedId, { method: "DELETE" });
  assert.equal(finishPaused.status, 202);
  assert.equal((await (await fetch(baseUrl + "/api/tuning/" + interruptedId)).json()).status, "cancelled");
  assert.equal((await fetch(baseUrl + "/api/tuning/" + interruptedId + "/resume", { method: "POST" })).status, 400);

  const parallelId = await startTuning(baseUrl, null, { pairs: 2, workerCount: 2, maxPlies: 2 });
  await waitForJob(baseUrl, parallelId, function (job) {
    return job.progress.checkpoint.inProgressGames.length > 0;
  });
  assert.equal((await fetch(baseUrl + "/api/tuning/" + parallelId + "/pause", { method: "POST" })).status, 202);
  const parallelPaused = await waitForJob(baseUrl, parallelId, function (job) { return job.status === "paused"; });
  assert.equal(parallelPaused.canResume, true, parallelPaused.resumeError);
  assert.equal((await fetch(baseUrl + "/api/tuning/" + parallelId + "/resume", { method: "POST" })).status, 202);
  await waitForJob(baseUrl, parallelId, function (job) {
    return job.progress.completedTrials > parallelPaused.progress.completedTrials;
  });
  await fetch(baseUrl + "/api/tuning/" + parallelId, { method: "DELETE" });
  await waitForJob(baseUrl, parallelId, function (job) { return job.status === "cancelled"; });

  const bestAiResponse = await fetch(baseUrl + "/api/tuning", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      playerId: "connection-neural-normalized-search-4-6-1000",
      trials: null, pairs: 1, workerCount: 1, seed: 3
    })
  });
  assert.equal(bestAiResponse.status, 202);
  const bestAiId = (await bestAiResponse.json()).id;
  await waitForJob(baseUrl, bestAiId, function (job) {
    return job.progress.currentCandidate && job.progress.currentCandidate.gameMoves.length > 0;
  });
  assert.equal((await fetch(baseUrl + "/api/tuning/" + bestAiId + "/pause", { method: "POST" })).status, 202);
  const bestAiPaused = await waitForJob(baseUrl, bestAiId, function (job) { return job.status === "paused"; }, 15000);
  assert.equal(bestAiPaused.canResume, true, bestAiPaused.resumeError);
  assert.equal((await fetch(baseUrl + "/api/tuning/" + bestAiId, { method: "DELETE" })).status, 202);

  const legacyDatabase = new DatabaseSync(databasePath);
  const legacyOptions = {
    playerId: "connection-neural-normalized-search-4-6-1000",
    trials: null, pairs: 1, workerCount: 1, seed: 3, maxPlies: 1
  };
  const legacyModel = require("../tournament.js").PLAYERS[legacyOptions.playerId].getModel();
  const changes = require("../tune-weights.js").createNeuralCandidates(1, legacyOptions.seed, legacyModel)[0].changedParameters;
  const legacyProgress = {
    completedTrials: 0, totalTrials: null,
    currentCandidate: {
      completedGames: 0, changedParameters: changes,
      gameMoves: [{ pairIndex: 0, gameIndex: 0, moves: 4, status: "running" }]
    },
    candidates: []
  };
  const insertLegacy = legacyDatabase.prepare(`
    INSERT INTO tuning_jobs (id, started_at, updated_at, status, options_json, progress_json, result_json, error)
    VALUES (?, ?, ?, 'interrupted', ?, ?, NULL, NULL)
  `);
  const now = new Date().toISOString();
  insertLegacy.run("legacy-safe", now, now, JSON.stringify(legacyOptions), JSON.stringify(legacyProgress));
  legacyProgress.currentCandidate.completedGames = 1;
  insertLegacy.run("legacy-partial", now, now, JSON.stringify(legacyOptions), JSON.stringify(legacyProgress));
  const invalidProgress = structuredClone(interrupted.progress);
  const checkpoint = invalidProgress.checkpoint;
  checkpoint.candidate = require("../tune-weights.js")
    .createNeuralCandidateGenerator(interrupted.options.seed, checkpoint.randomDraws)
    .next(checkpoint.currentBaselineModel);
  checkpoint.candidate.model.outputBias += 1;
  insertLegacy.run("invalid-sequence", now, now, JSON.stringify(interrupted.options), JSON.stringify(invalidProgress));
  legacyDatabase.prepare(`
    INSERT INTO tuning_candidates (job_id, candidate_index, result_json)
    SELECT 'invalid-sequence', candidate_index, result_json FROM tuning_candidates
    WHERE job_id = ? AND candidate_index < ?
  `).run(interruptedId, checkpoint.completedTrials);
  legacyDatabase.close();
  const legacySafe = await (await fetch(baseUrl + "/api/tuning/legacy-safe")).json();
  assert.equal(legacySafe.canResume, true, legacySafe.resumeError);
  assert.match(legacySafe.resumeWarning, /no saved position/);
  const bestJobs = await (await fetch(baseUrl +
    "/api/tuning?limit=100&playerId=connection-neural-normalized-search-4-6-1000")).json();
  assert.ok(bestJobs.jobs.some(function (job) { return job.id === "legacy-safe"; }));
  assert.ok(bestJobs.jobs.every(function (job) {
    return job.options.playerId === "connection-neural-normalized-search-4-6-1000";
  }));
  const legacyPartial = await (await fetch(baseUrl + "/api/tuning/legacy-partial")).json();
  assert.equal(legacyPartial.canResume, false);
  assert.match(legacyPartial.resumeError, /individual game results/);
  assert.equal((await fetch(baseUrl + "/api/tuning/legacy-partial/resume", { method: "POST" })).status, 400);
  const invalidSequence = await (await fetch(baseUrl + "/api/tuning/invalid-sequence")).json();
  assert.equal(invalidSequence.canResume, false);
  assert.match(invalidSequence.resumeError, /no longer matches/);
});
