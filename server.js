"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { monitorEventLoopDelay, performance } = require("node:perf_hooks");
const { Worker } = require("node:worker_threads");
const Game = require("./game.js");
globalThis.PunctGame = Game;
const Tournament = require("./tournament.js");
const WeightTuner = require("./tune-weights.js");
const NeuralPlayer = require("./computer-players/neural.js");
const NeuralModelSource = require("./computer-players/neural-model-source.js");
const { DatabaseSync } = require("node:sqlite");

const ROOT = __dirname;
const DB_PATH = process.env.PUNCT_DB_PATH || path.join(ROOT, "data", "punct.sqlite");
const PORT = process.env.PORT === undefined ? 4173 : Number(process.env.PORT);
const MAX_BODY_BYTES = 20 * 1024 * 1024;
const AVAILABLE_CPU_COUNT = Math.max(
  1,
  typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length
);
const STATIC_FILES = {
  "/": "index.html",
  "/index.html": "index.html",
  "/ai-comparison.html": "ai-comparison.html",
  "/ai-tuning-plan.html": "ai-tuning-plan.html",
  "/ai-control-mockup.html": "ai-control-mockup.html",
  "/ai-control-mockup.js": "ai-control-mockup.js",
  "/neural-network.html": "neural-network.html",
  "/records.html": "records.html",
  "/app.js": "app.js",
  "/comparison.js": "comparison.js",
  "/neural-network.js": "neural-network.js",
  "/computer-players/balanced.js": "computer-players/balanced.js",
  "/computer-players/defensive.js": "computer-players/defensive.js",
  "/computer-players/index.js": "computer-players/index.js",
  "/computer-players/neural.js": "computer-players/neural.js",
  "/computer-players/neural-search.js": "computer-players/neural-search.js",
  "/computer-players/search.js": "computer-players/search.js",
  "/computer-players/search-2.js": "computer-players/search-2.js",
  "/computer-players/search-3.js": "computer-players/search-3.js",
  "/computer-players/shared.js": "computer-players/shared.js",
  "/game.js": "game.js",
  "/records.js": "records.js",
  "/storage.js": "storage.js",
  "/styles.css": "styles.css",
  "/tournament.js": "tournament.js"
};
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8"
};

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const database = new DatabaseSync(DB_PATH);
database.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
database.exec(`
  CREATE TABLE IF NOT EXISTS game_records (
    id TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    winner TEXT,
    win_method TEXT NOT NULL,
    engine_version TEXT,
    ai_version TEXT,
    players_json TEXT NOT NULL,
    action_count INTEGER NOT NULL,
    result_text TEXT,
    search_text TEXT NOT NULL,
    record_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS game_records_started_idx ON game_records(started_at);

  CREATE TABLE IF NOT EXISTS tournaments (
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
    sequential_analysis_json TEXT,
    sequential_history_json TEXT,
    performance_json TEXT,
    error_message TEXT
  );
  CREATE INDEX IF NOT EXISTS tournaments_started_idx ON tournaments(started_at);

  CREATE TABLE IF NOT EXISTS tournament_matches (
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
    ply_durations_json TEXT NOT NULL DEFAULT '[]',
    started_at TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    search_text TEXT NOT NULL,
    actions_json TEXT NOT NULL,
    UNIQUE(tournament_id, pair_index, match_index)
  );
  CREATE INDEX IF NOT EXISTS tournament_matches_started_idx ON tournament_matches(started_at);

  CREATE TABLE IF NOT EXISTS legacy_imports (
    source TEXT PRIMARY KEY,
    imported_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS experiment_workflows (
    id TEXT PRIMARY KEY,
    started_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    status TEXT NOT NULL,
    state_json TEXT NOT NULL
  );
`);
const tournamentMatchColumns = database.prepare("PRAGMA table_info(tournament_matches)").all();
if (!tournamentMatchColumns.some(function (column) {
  return column.name === "ply_durations_json";
})) {
  database.exec("ALTER TABLE tournament_matches ADD COLUMN ply_durations_json TEXT NOT NULL DEFAULT '[]'");
}
const tournamentColumns = database.prepare("PRAGMA table_info(tournaments)").all();
if (!tournamentColumns.some(function (column) {
  return column.name === "performance_json";
})) {
  database.exec("ALTER TABLE tournaments ADD COLUMN performance_json TEXT");
}
if (!tournamentColumns.some(function (column) {
  return column.name === "sequential_analysis_json";
})) {
  database.exec("ALTER TABLE tournaments ADD COLUMN sequential_analysis_json TEXT");
}
if (!tournamentColumns.some(function (column) {
  return column.name === "sequential_history_json";
})) {
  database.exec("ALTER TABLE tournaments ADD COLUMN sequential_history_json TEXT");
}
database.prepare(`
  INSERT OR IGNORE INTO app_settings (key, value) VALUES ('worker_count', '10')
`).run();

database.prepare(`
  UPDATE game_records
  SET status = 'interrupted', ended_at = COALESCE(ended_at, ?), updated_at = ?
  WHERE status = 'in-progress'
`).run(new Date().toISOString(), new Date().toISOString());
database.prepare(`
  UPDATE tournaments
  SET status = 'interrupted', finished_at = COALESCE(finished_at, ?)
  WHERE status IN ('queued', 'running', 'cancelling')
`).run(new Date().toISOString());

const activeJobs = new Map();
const activeTuningJobs = new Map();
const insertGameRecord = database.prepare(`
  INSERT INTO game_records (
    id, mode, status, started_at, ended_at, winner, win_method, engine_version,
    ai_version, players_json, action_count, result_text, search_text, record_json, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(id) DO UPDATE SET
    mode = excluded.mode,
    status = excluded.status,
    started_at = excluded.started_at,
    ended_at = excluded.ended_at,
    winner = excluded.winner,
    win_method = excluded.win_method,
    engine_version = excluded.engine_version,
    ai_version = excluded.ai_version,
    players_json = excluded.players_json,
    action_count = excluded.action_count,
    result_text = excluded.result_text,
    search_text = excluded.search_text,
    record_json = excluded.record_json,
    updated_at = excluded.updated_at
  WHERE excluded.action_count >= game_records.action_count
`);

function isValidGameRecord(record) {
  return !!record && typeof record === "object" &&
    typeof record.id === "string" && record.id.length > 0 &&
    ["human-human", "human-ai", "ai-ai"].indexOf(record.mode) >= 0 &&
    ["in-progress", "interrupted", "completed"].indexOf(record.status) >= 0 &&
    Array.isArray(record.actions) && typeof record.startedAt === "string" &&
    (!record.ruleset || record.ruleset === "standard") &&
    (record.status !== "completed" ||
      !!record.outcome && typeof record.outcome.result === "string");
}

function deriveWinMethod(record) {
  if (record.winMethod) return record.winMethod;
  if (record.status !== "completed" || !record.outcome) return "unfinished";
  if (!record.outcome.winner) return "draw";
  return record.outcome.score ? "central-control" : "connection";
}

function saveGameRecord(record) {
  if (!isValidGameRecord(record)) throw new Error("The game record has an unsupported format.");
  const outcome = record.outcome || null;
  const serialized = JSON.stringify(record);
  const searchable = [
    record.id,
    record.mode,
    record.status,
    record.startedAt,
    record.endedAt || "",
    record.aiVersion || "",
    record.engineVersion || "",
    outcome ? outcome.result : "",
    record.players ? JSON.stringify(record.players) : "",
    serialized
  ].join(" ").toLowerCase();
  insertGameRecord.run(
    record.id,
    record.mode,
    record.status,
    record.startedAt,
    record.endedAt || null,
    outcome ? outcome.winner || null : null,
    deriveWinMethod(record),
    record.engineVersion || null,
    record.aiVersion || null,
    JSON.stringify(record.players || {}),
    record.actions.length,
    outcome ? outcome.result || null : null,
    searchable,
    serialized,
    new Date().toISOString()
  );
}

const MAX_WORKER_COUNT = 50;

function getMaximumWorkerCount() {
  return MAX_WORKER_COUNT;
}

function getPreferredWorkerCount() {
  const setting = database.prepare(
    "SELECT value FROM app_settings WHERE key = 'worker_count'"
  ).get();
  const count = setting ? Number(setting.value) : 10;
  return Math.max(1, Math.min(
    Number.isInteger(count) ? count : 10,
    getMaximumWorkerCount()
  ));
}

function savePreferredWorkerCount(count) {
  database.prepare(`
    INSERT INTO app_settings (key, value) VALUES ('worker_count', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(String(count));
}

function getNeuralModel() {
  const setting = database.prepare(
    "SELECT value FROM app_settings WHERE key = 'neural_model'"
  ).get();
  return setting
    ? NeuralPlayer.validateModel(JSON.parse(setting.value))
    : NeuralPlayer.createInitialModel();
}

function saveNeuralModel(model) {
  const validatedModel = NeuralPlayer.validateModel(model);
  database.prepare(`
    INSERT INTO app_settings (key, value) VALUES ('neural_model', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(validatedModel));
}

function updateNeuralModelSource(model) {
  return NeuralModelSource.updateInitialModelFile(
    path.join(ROOT, "computer-players", "neural.js"),
    model
  );
}

function refreshTournamentSummary(tournamentId) {
  const readStartedAt = performance.now();
  const tournament = database.prepare(
    "SELECT champion_id, challenger_id FROM tournaments WHERE id = ?"
  ).get(tournamentId);
  if (!tournament) {
    return { summaryReadMs: performance.now() - readStartedAt, summaryComputeMs: 0, summaryWriteMs: 0 };
  }
  const rows = database.prepare(`
    SELECT status, winner_id AS winnerId, champion_color AS championColor,
      duration_ms AS durationMs, plies, ply_durations_json
    FROM tournament_matches WHERE tournament_id = ?
  `).all(tournamentId);
  const summaryReadMs = performance.now() - readStartedAt;
  const summaryComputeStartedAt = performance.now();
  rows.forEach(function (match) {
    match.plyDurationsMs = parseJson(match.ply_durations_json, []);
  });
  const summary = Tournament.summarize(rows, tournament.champion_id, tournament.challenger_id);
  const summaryComputeMs = performance.now() - summaryComputeStartedAt;
  const summaryWriteStartedAt = performance.now();
  database.prepare(`
    UPDATE tournaments SET completed_matches = ?, summary_json = ? WHERE id = ?
  `).run(rows.length, JSON.stringify(summary), tournamentId);
  return {
    summaryReadMs: summaryReadMs,
    summaryComputeMs: summaryComputeMs,
    summaryWriteMs: performance.now() - summaryWriteStartedAt
  };
}

function saveTournamentMatch(tournamentId, pairIndex, matchIndex, match) {
  const saveStartedAt = performance.now();
  const tournament = database.prepare(
    "SELECT champion_id, challenger_id FROM tournaments WHERE id = ?"
  ).get(tournamentId);
  if (!tournament) throw new Error("Tournament not found while saving a match.");
  const id = tournamentId + "-pair-" + (pairIndex + 1) + "-game-" + (matchIndex + 1);
  const actions = Array.isArray(match.actions) ? match.actions : [];
  const searchable = [
    tournament.champion_id,
    tournament.challenger_id,
    match.result || "",
    match.status,
    JSON.stringify(actions)
  ].join(" ").toLowerCase();
  const matchInsertStartedAt = performance.now();
  database.prepare(`
    INSERT INTO tournament_matches (
      id, tournament_id, pair_index, match_index, seed, champion_color, status,
      winner_id, winner_color, win_method, result, score_json, plies, duration_ms,
      ply_durations_json, started_at, ended_at, search_text, actions_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      status = excluded.status, winner_id = excluded.winner_id,
      winner_color = excluded.winner_color, win_method = excluded.win_method,
      result = excluded.result, score_json = excluded.score_json, plies = excluded.plies,
      duration_ms = excluded.duration_ms, ended_at = excluded.ended_at,
      ply_durations_json = excluded.ply_durations_json,
      search_text = excluded.search_text, actions_json = excluded.actions_json
  `).run(
    id,
    tournamentId,
    pairIndex,
    matchIndex,
    match.seed,
    match.championColor,
    match.status,
    match.winnerId || null,
    match.winnerColor || null,
    match.winMethod || "unfinished",
    match.result || null,
    match.score ? JSON.stringify(match.score) : null,
    match.plies || 0,
    match.durationMs || 0,
    JSON.stringify(Array.isArray(match.plyDurationsMs) ? match.plyDurationsMs : []),
    match.startedAt || new Date().toISOString(),
    match.endedAt || new Date().toISOString(),
    searchable,
    JSON.stringify(actions)
  );
  const matchInsertMs = performance.now() - matchInsertStartedAt;
  const summaryMetrics = refreshTournamentSummary(tournamentId);
  return Object.assign({
    matchInsertMs: matchInsertMs,
    matchSaveTotalMs: performance.now() - saveStartedAt
  }, summaryMetrics);
}

function runWorkerPair(job, pairIndex) {
  return new Promise(function (resolve, reject) {
    const pairStartedAt = performance.now();
    const persistence = {
      matchCount: 0,
      matchInsertMs: 0,
      matchSaveTotalMs: 0,
      summaryReadMs: 0,
      summaryComputeMs: 0,
      summaryWriteMs: 0
    };
    const worker = new Worker(path.join(ROOT, "tournament-worker.js"), {
      workerData: {
        tournamentId: job.id,
        championId: job.championId,
        challengerId: job.challengerId,
        championOptions: job.championOptions,
        challengerOptions: job.challengerOptions,
        seed: job.pairSeeds[pairIndex],
        pairIndex: pairIndex,
        maxPlies: job.maxPlies
      }
    });
    job.workers.add(worker);
    let settled = false;
    function finish(error, result) {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve(result);
    }
    worker.on("message", function (message) {
      try {
        if (message.type === "match") {
          const saveMetrics = saveTournamentMatch(
            job.id, message.pairIndex, message.matchIndex, message.match
          );
          persistence.matchCount += 1;
          persistence.matchInsertMs += saveMetrics.matchInsertMs;
          persistence.matchSaveTotalMs += saveMetrics.matchSaveTotalMs;
          persistence.summaryReadMs += saveMetrics.summaryReadMs;
          persistence.summaryComputeMs += saveMetrics.summaryComputeMs;
          persistence.summaryWriteMs += saveMetrics.summaryWriteMs;
          job.completedMatches += 1;
        } else if (message.type === "pair-complete") {
          finish(null, {
            matches: message.matches || [],
            diagnostics: Object.assign({}, message.diagnostics || {}, persistence, {
              pairWallMs: performance.now() - pairStartedAt
            })
          });
        } else if (message.type === "pair-error") {
          finish(new Error(message.error || "A tournament worker failed."));
        }
      } catch (error) {
        finish(error);
      }
    });
    worker.on("error", finish);
    worker.on("exit", function (code) {
      job.workers.delete(worker);
      if (!settled) {
        finish(new Error("Tournament worker exited unexpectedly (code " + code + ")."));
      }
    });
    if (job.cancelRequested) worker.postMessage({ type: "cancel" });
  });
}

function updateSequentialAnalysis(job, stopReason) {
  job.sequentialAnalysis = Tournament.analyzeSequentialScores(job.sequentialScores, {
    excludedPairs: job.sequentialExcludedPairs,
    stopReason: stopReason || job.sequentialStopReason
  });
  const lastHistoryPoint = job.sequentialHistory[job.sequentialHistory.length - 1];
  if (!lastHistoryPoint ||
      lastHistoryPoint.examinedPairs !== job.sequentialAnalysis.examinedPairs) {
    job.sequentialHistory.push({
      examinedPairs: job.sequentialAnalysis.examinedPairs,
      completedPairs: job.sequentialAnalysis.completedPairs,
      challengerScore: job.sequentialAnalysis.challengerScore,
      lowerBound: job.sequentialAnalysis.lowerBound,
      upperBound: job.sequentialAnalysis.upperBound
    });
  }
  database.prepare(
    "UPDATE tournaments SET sequential_analysis_json = ?, sequential_history_json = ? WHERE id = ?"
  ).run(
    JSON.stringify(job.sequentialAnalysis),
    JSON.stringify(job.sequentialHistory),
    job.id
  );
}

function requestSequentialStop(job, reason) {
  if (job.sequentialStopReason) return;
  job.sequentialStopReason = reason;
  if (reason === "statistical-boundary" || reason === "boundary-conflict") {
    job.status = "stopping";
    database.prepare("UPDATE tournaments SET status = 'stopping' WHERE id = ?").run(job.id);
    job.workers.forEach(function (worker) {
      worker.postMessage({ type: "cancel" });
    });
  }
  updateSequentialAnalysis(job, reason);
}

function recordSequentialPair(job, pairIndex, matches) {
  job.sequentialPairResults.set(pairIndex, matches);
  while (job.sequentialPairResults.has(job.nextSequentialPairIndex) &&
      !job.sequentialStopReason) {
    const orderedPairIndex = job.nextSequentialPairIndex;
    const pairMatches = job.sequentialPairResults.get(orderedPairIndex);
    job.sequentialPairResults.delete(orderedPairIndex);
    job.nextSequentialPairIndex += 1;
    const score = Tournament.scoreCompletedPair(
      pairMatches,
      job.championId,
      job.challengerId
    );
    if (score === null) job.sequentialExcludedPairs += 1;
    else job.sequentialScores.push(score);

    updateSequentialAnalysis(job);
    if (job.sequentialAnalysis.status === "challenger-better" ||
        job.sequentialAnalysis.status === "champion-better") {
      requestSequentialStop(job, "statistical-boundary");
    } else if (job.sequentialAnalysis.status === "conflicting-evidence") {
      requestSequentialStop(job, "boundary-conflict");
    }
  }
}

function runWorkerStage(job, workerCount, phase) {
  const startedAt = performance.now();
  const cpuStartedAt = process.cpuUsage();
  const mainEventLoopStartedAt = performance.eventLoopUtilization();
  const mainEventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
  mainEventLoopDelay.enable();
  let activeWorkers = 0;
  let stagePlies = 0;
  let stagePairs = 0;
  let aiActionMs = 0;
  const plyDurationsMs = [];
  const diagnostics = {
    phase: phase || "Sequential run",
    workerCount: workerCount,
    status: "running",
    pairs: 0,
    plies: 0,
    wallMs: 0,
    processCpuMs: 0,
    cpuCoresUsed: 0,
    cpuPercentOfMachine: 0,
    aiActionMs: 0,
    pairWallMs: 0,
    workerRuntimeMs: 0,
    workerEventLoopActiveMs: 0,
    workerEventLoopIdleMs: 0,
    workerEventLoopUtilizationPercent: null,
    matchCount: 0,
    matchInsertMs: 0,
    matchSaveTotalMs: 0,
    summaryReadMs: 0,
    summaryComputeMs: 0,
    summaryWriteMs: 0,
    mainEventLoopUtilizationPercent: 0,
    mainEventLoopDelayP95Ms: null,
    mainEventLoopDelayMaxMs: null
  };
  job.performanceDiagnostics.currentStage = diagnostics;
  let settled = false;
  return new Promise(function (resolve) {
    function updateDiagnostics() {
      const wallMs = Math.max(1, performance.now() - startedAt);
      const cpuUsage = process.cpuUsage(cpuStartedAt);
      const processCpuMs = (cpuUsage.user + cpuUsage.system) / 1000;
      const eventLoopUsage = performance.eventLoopUtilization(mainEventLoopStartedAt);
      const workerEventLoopMs = diagnostics.workerEventLoopActiveMs +
        diagnostics.workerEventLoopIdleMs;
      const delayP95Ms = mainEventLoopDelay.percentile(95) / 1e6;
      const delayMaxMs = mainEventLoopDelay.max / 1e6;
      diagnostics.pairs = stagePairs;
      diagnostics.plies = stagePlies;
      diagnostics.wallMs = wallMs;
      diagnostics.processCpuMs = processCpuMs;
      diagnostics.cpuCoresUsed = processCpuMs / wallMs;
      diagnostics.cpuPercentOfMachine =
        diagnostics.cpuCoresUsed / AVAILABLE_CPU_COUNT * 100;
      diagnostics.aiActionMs = aiActionMs;
      diagnostics.workerEventLoopUtilizationPercent = workerEventLoopMs > 0
        ? diagnostics.workerEventLoopActiveMs / workerEventLoopMs * 100
        : null;
      diagnostics.mainEventLoopUtilizationPercent = eventLoopUsage.utilization * 100;
      diagnostics.mainEventLoopDelayP95Ms = Number.isFinite(delayP95Ms) ? delayP95Ms : null;
      diagnostics.mainEventLoopDelayMaxMs = Number.isFinite(delayMaxMs) ? delayMaxMs : null;
    }

    const diagnosticsTimer = setInterval(updateDiagnostics, 1000);

    function finishIfDone() {
      if (settled || activeWorkers > 0) return;
      const exhaustedPairs = job.nextPairIndex >= job.pairs;
      if (!exhaustedPairs && !job.cancelRequested && !job.sequentialStopReason &&
          !job.errorMessage) return;
      settled = true;
      updateDiagnostics();
      clearInterval(diagnosticsTimer);
      mainEventLoopDelay.disable();
      diagnostics.status = job.errorMessage
        ? "failed"
        : job.cancelRequested ? "cancelled"
          : job.sequentialStopReason ? "statistically-stopped" : "completed";
      job.performanceDiagnostics.stages.push(Object.assign({}, diagnostics));
      job.performanceDiagnostics.currentStage = null;
      database.prepare("UPDATE tournaments SET performance_json = ? WHERE id = ?")
        .run(JSON.stringify(job.performanceDiagnostics), job.id);
      resolve({
        workerCount: workerCount,
        pairs: stagePairs,
        plies: stagePlies,
        elapsedMs: diagnostics.wallMs,
        plyDurationsMs: plyDurationsMs,
        diagnostics: Object.assign({}, diagnostics)
      });
    }

    function dispatch() {
      if (!job.cancelRequested && !job.sequentialStopReason && !job.errorMessage &&
          job.nextPairIndex < job.pairs) {
        while (activeWorkers < workerCount && job.nextPairIndex < job.pairs) {
          const pairIndex = job.nextPairIndex;
          job.nextPairIndex += 1;
          activeWorkers += 1;
          runWorkerPair(job, pairIndex).then(function (pairResult) {
            activeWorkers -= 1;
            stagePairs += 1;
            const pairDiagnostics = pairResult.diagnostics;
            diagnostics.pairWallMs += pairDiagnostics.pairWallMs;
            diagnostics.workerRuntimeMs += pairDiagnostics.workerRuntimeMs || 0;
            diagnostics.workerEventLoopActiveMs +=
              pairDiagnostics.workerEventLoopActiveMs || 0;
            diagnostics.workerEventLoopIdleMs +=
              pairDiagnostics.workerEventLoopIdleMs || 0;
            diagnostics.matchCount += pairDiagnostics.matchCount;
            diagnostics.matchInsertMs += pairDiagnostics.matchInsertMs;
            diagnostics.matchSaveTotalMs += pairDiagnostics.matchSaveTotalMs;
            diagnostics.summaryReadMs += pairDiagnostics.summaryReadMs;
            diagnostics.summaryComputeMs += pairDiagnostics.summaryComputeMs;
            diagnostics.summaryWriteMs += pairDiagnostics.summaryWriteMs;
            pairResult.matches.forEach(function (match) {
              const plies = Number.isInteger(match.plies) ? match.plies : 0;
              stagePlies += plies;
              if (!Array.isArray(match.plyDurationsMs)) return;
              match.plyDurationsMs.forEach(function (duration) {
                if (!Number.isFinite(duration) || duration < 0) return;
                plyDurationsMs.push(duration);
                aiActionMs += duration;
              });
            });
            recordSequentialPair(job, pairIndex, pairResult.matches);
            updateDiagnostics();
            dispatch();
          }).catch(function (error) {
            activeWorkers -= 1;
            job.errorMessage = error.message;
            job.cancelRequested = true;
            job.workers.forEach(function (worker) {
              worker.postMessage({ type: "cancel" });
            });
            dispatch();
          });
        }
      }
      finishIfDone();
    }

    dispatch();
  });
}

async function runTournamentJob(job) {
  job.status = job.cancelRequested ? "cancelling" : "running";
  database.prepare("UPDATE tournaments SET status = ? WHERE id = ?")
    .run(job.status, job.id);
  await runWorkerStage(job, job.workerCount, "Sequential run");
  if (job.errorMessage && !job.sequentialStopReason) {
    requestSequentialStop(job, "failed");
  } else if (job.cancelRequested && !job.sequentialStopReason) {
    requestSequentialStop(job, "cancelled");
  } else if (!job.sequentialStopReason) {
    requestSequentialStop(job, "maximum-pairs");
  }
  const status = job.errorMessage ? "failed" : job.cancelRequested ? "cancelled" : "completed";
  const finishedAt = new Date().toISOString();
  refreshTournamentSummary(job.id);
  const summary = database.prepare(
    "SELECT summary_json FROM tournaments WHERE id = ?"
  ).get(job.id);
  job.status = status;
  database.prepare(`
    UPDATE tournaments SET status = ?, finished_at = ?, summary_json = ?, error_message = ?
    WHERE id = ?
  `).run(status, finishedAt, summary ? summary.summary_json : null, job.errorMessage, job.id);
}

function createTournament(options) {
  const championId = options.championId;
  const challengerId = options.challengerId;
  const pairs = options.pairs;
  const seed = options.seed;
  const maxPlies = options.maxPlies === undefined ? Tournament.DEFAULT_MAX_PLIES : options.maxPlies;
  if (!Tournament.PLAYERS[championId] || !Tournament.PLAYERS[challengerId] ||
      championId === challengerId) {
    throw new Error("Choose different registered champion and challenger players.");
  }
  if (!Number.isInteger(pairs) || pairs < 1 || pairs > Tournament.MAX_PAIRS) {
    throw new Error("Choose between 1 and " + Tournament.MAX_PAIRS + " color-swapped pairs.");
  }
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
    throw new Error("The seed must be an integer from 0 to 4294967295.");
  }
  if (!Number.isInteger(maxPlies) || maxPlies < 1 || maxPlies > Tournament.DEFAULT_MAX_PLIES) {
    throw new Error("The move limit must be between 1 and " + Tournament.DEFAULT_MAX_PLIES + ".");
  }
  if (options.workerCount !== undefined &&
      (!Number.isInteger(options.workerCount) ||
        options.workerCount < 1 || options.workerCount > getMaximumWorkerCount())) {
    throw new Error("The worker count must be between 1 and " + getMaximumWorkerCount() + ".");
  }
  const id = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const workerCount = options.workerCount === undefined
    ? getPreferredWorkerCount() : options.workerCount;
  if (options.workerCount !== undefined) savePreferredWorkerCount(workerCount);
  const neuralIds = ["connection-neural-1", "connection-neural-search-1"];
  const neuralModel = neuralIds.includes(championId) || neuralIds.includes(challengerId)
    ? getNeuralModel()
    : null;
  const job = {
    id: id,
    championId: championId,
    challengerId: challengerId,
    pairs: pairs,
    seed: seed,
    pairSeeds: Tournament.createPairSeeds(seed, pairs),
    maxPlies: maxPlies,
    workerCount: workerCount,
    championOptions: neuralIds.includes(championId)
      ? { model: neuralModel }
      : {},
    challengerOptions: neuralIds.includes(challengerId)
      ? { model: neuralModel }
      : {},
    performanceDiagnostics: {
      stages: [],
      currentStage: null
    },
    nextPairIndex: 0,
    nextSequentialPairIndex: 0,
    sequentialPairResults: new Map(),
    sequentialScores: [],
    sequentialExcludedPairs: 0,
    sequentialAnalysis: null,
    sequentialHistory: [],
    sequentialStopReason: null,
    completedMatches: 0,
    workers: new Set(),
    cancelRequested: false,
    status: "queued",
    errorMessage: null
  };
  database.prepare(`
    INSERT INTO tournaments (
      id, started_at, seed, pairs, champion_id, challenger_id, engine_version,
      max_plies, worker_count, status
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued')
  `).run(
    id,
    startedAt,
    seed,
    pairs,
    championId,
    challengerId,
    "2",
    maxPlies,
    workerCount
  );
  updateSequentialAnalysis(job);
  activeJobs.set(id, job);
  setImmediate(function () {
    runTournamentJob(job).catch(function (error) {
      job.errorMessage = error.message;
      job.status = "failed";
      database.prepare(`
        UPDATE tournaments SET status = 'failed', finished_at = ?, error_message = ?
        WHERE id = ?
      `).run(new Date().toISOString(), error.message, id);
    });
  });
  return job;
}

function requestCancellation(id) {
  const job = activeJobs.get(id);
  if (!job) return false;
  if (job.status !== "queued" && job.status !== "running" && job.status !== "stopping") return true;
  job.cancelRequested = true;
  job.status = "cancelling";
  database.prepare("UPDATE tournaments SET status = 'cancelling' WHERE id = ?").run(id);
  job.workers.forEach(function (worker) {
    worker.postMessage({ type: "cancel" });
  });
  return true;
}

function getTuningJob(id) {
  const job = activeTuningJobs.get(id);
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    options: job.options,
    progress: job.progress,
    result: job.result,
    error: job.error,
    modelSourceUpdated: job.modelSourceUpdated,
    sourceUpdateError: job.sourceUpdateError
  };
}

function createTuningJob(options, persistImprovements) {
  const normalized = WeightTuner.normalizeOptions(options);
  const completedJobs = Array.from(activeTuningJobs.values()).filter(function (job) {
    return ["completed", "cancelled", "failed"].includes(job.status);
  }).sort(function (left, right) {
    return left.createdAt - right.createdAt;
  });
  while (completedJobs.length >= 20) {
    const expired = completedJobs.shift();
    activeTuningJobs.delete(expired.id);
  }
  const hasActiveTuning = Array.from(activeTuningJobs.values()).some(function (job) {
    return ["queued", "running", "cancelling"].includes(job.status);
  });
  if (hasActiveTuning) throw new Error("A weight-tuning job is already running.");

  const id = crypto.randomUUID();
  const job = {
    id: id,
    createdAt: Date.now(),
    options: normalized,
    status: "queued",
    progress: {
      phase: "queued",
      completedTrials: 0,
      totalTrials: normalized.trials,
      currentCandidate: null,
      latestResult: null
    },
    result: null,
    error: null,
    modelAutoUpdated: false,
    modelSaved: false,
    modelSourceUpdated: false,
    sourceUpdateError: null,
    persistenceFailed: false,
    cancelRequested: false,
    worker: null
  };
  const worker = new Worker(path.join(ROOT, "tuning-worker.js"), {
    workerData: normalized.playerId === "connection-neural-1"
      ? Object.assign({}, normalized, { baselineModel: getNeuralModel() })
      : normalized
  });
  job.worker = worker;
  job.status = "running";
  activeTuningJobs.set(id, job);
  worker.on("message", function (message) {
    if (message.type === "progress") {
      job.progress = message.progress;
    } else if (message.type === "improvement") {
      if (persistImprovements === false) return;
      try {
        saveNeuralModel(message.improvement.model);
        job.modelSaved = true;
        job.modelAutoUpdated = true;
        try {
          updateNeuralModelSource(message.improvement.model);
          job.modelSourceUpdated = true;
        } catch (error) {
          job.sourceUpdateError = error.message;
        }
      } catch (error) {
        job.error = "Improved neural model could not be saved: " + error.message;
        job.persistenceFailed = true;
        job.status = "cancelling";
        worker.postMessage({ type: "cancel" });
      }
    } else if (message.type === "complete") {
      job.result = message.result;
      message.result.modelAutoUpdated = job.modelAutoUpdated;
      message.result.modelSaved = job.modelSaved;
      message.result.modelSourceUpdated = job.modelSourceUpdated;
      message.result.sourceUpdateError = job.sourceUpdateError;
      job.status = job.persistenceFailed
        ? "failed"
        : message.result.cancelled ? "cancelled" : "completed";
      job.worker = null;
    } else if (message.type === "error") {
      job.error = message.error || "Weight tuning failed.";
      job.status = "failed";
      job.worker = null;
    }
  });
  worker.on("error", function (error) {
    job.error = error.message;
    job.status = "failed";
    job.worker = null;
  });
  worker.on("exit", function (code) {
    if (job.status === "running" || job.status === "cancelling") {
      job.error = "Tuning worker exited unexpectedly (code " + code + ").";
      job.status = "failed";
      job.worker = null;
    }
  });
  return job;
}

function requestTuningCancellation(id) {
  const job = activeTuningJobs.get(id);
  if (!job) return false;
  if (job.status !== "queued" && job.status !== "running" && job.status !== "cancelling") {
    return true;
  }
  job.cancelRequested = true;
  job.status = "cancelling";
  if (job.worker) job.worker.postMessage({ type: "cancel" });
  return true;
}

const activeWorkflowJobs = new Map();
const WORKFLOW_PHASES = [
  { id: "baseline", name: "Baseline benchmark", kind: "tournament",
    estimateMs: 20 * 60 * 1000 },
  { id: "normalization", name: "Neural normalization and reset tuning", kind: "tuning",
    estimateMs: 45 * 60 * 1000 },
  { id: "wide-deep", name: "Wide and deep architectures", kind: "blocked",
    estimateMs: 0 },
  { id: "neural-search", name: "Neural-guided search", kind: "blocked",
    estimateMs: 0 },
  { id: "final-validation", name: "Final champion validation", kind: "tournament",
    estimateMs: 60 * 60 * 1000 }
];

function persistWorkflow(job) {
  const now = new Date().toISOString();
  const state = {
    id: job.id,
    status: job.status,
    startedAt: job.startedAt,
    updatedAt: now,
    seed: job.seed,
    workerCount: job.workerCount,
    pairs: job.pairs,
    trials: job.trials,
    phases: job.phases,
    conclusions: job.conclusions,
    estimatedRemainingMs: estimateWorkflowRemaining(job),
    activePhaseId: job.phases[job.phaseIndex] ? job.phases[job.phaseIndex].id : null
  };
  database.prepare(`
    INSERT INTO experiment_workflows (id, started_at, updated_at, status, state_json)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      updated_at = excluded.updated_at,
      status = excluded.status,
      state_json = excluded.state_json
  `).run(job.id, job.startedAt, now, job.status, JSON.stringify(state));
  job.updatedAt = now;
  return state;
}

function createWorkflowPhases() {
  return WORKFLOW_PHASES.map(function (phase) {
    return Object.assign({}, phase, {
      status: "queued",
      progress: 0,
      startedAt: null,
      finishedAt: null,
      conclusion: null,
      activeJobId: null
    });
  });
}

function estimateWorkflowRemaining(job) {
  let remaining = 0;
  job.phases.forEach(function (phase, index) {
    if (index < job.phaseIndex) return;
    if (phase.status === "completed" || phase.status === "skipped") return;
    if (phase.status === "running" && phase.estimateMs) {
      remaining += Math.max(0, phase.estimateMs * (1 - phase.progress));
    } else {
      remaining += phase.estimateMs || 0;
    }
  });
  if (remaining === 0 && job.status === "running") remaining = 60 * 1000;
  return remaining;
}

function workflowProgress(job, phase) {
  if (!phase.activeJobId) return;
  if (phase.kind === "tournament") {
    const tournament = getTournament(phase.activeJobId);
    if (tournament) {
      phase.progress = tournament.pairs
        ? Math.min(1, tournament.matches.length / (tournament.pairs * 2))
        : 0;
      if (phase.progress > 0 && tournament.matches.length) {
        const elapsed = Math.max(1, Date.now() - Date.parse(phase.startedAt));
        phase.estimateMs = elapsed / phase.progress;
      }
      if (["completed", "cancelled", "failed", "interrupted"].includes(tournament.status)) {
        finishWorkflowPhase(job, tournament);
      }
    }
  } else if (phase.kind === "tuning") {
    const tuning = getTuningJob(phase.activeJobId);
    if (tuning) {
      const progress = tuning.progress || {};
      if (progress.completedTrials !== undefined) {
        if (progress.totalTrials) {
          const candidateFraction = progress.currentCandidate && progress.currentCandidate.totalGames
            ? progress.currentCandidate.completedGames / progress.currentCandidate.totalGames
            : 0;
          phase.progress = Math.min(1,
            (progress.completedTrials + candidateFraction) / progress.totalTrials);
        }
      }
      if (["completed", "cancelled", "failed"].includes(tuning.status)) {
        finishWorkflowPhase(job, tuning);
      }
    }
  }
}

function finishWorkflowPhase(job, child) {
  const phase = job.phases[job.phaseIndex];
  if (!phase || phase.status !== "running") return;
  phase.completedJobId = phase.activeJobId;
  if (phase.kind === "tuning" && child.result) phase.result = child.result;
  phase.finishedAt = new Date().toISOString();
  phase.activeJobId = null;
  if (phase.kind === "tournament") {
    if (child.status === "completed") {
      phase.status = "completed";
      phase.progress = 1;
      const analysis = child.sequentialAnalysis;
      const conclusion = analysis && analysis.status === "challenger-better"
        ? "The challenger is statistically favored."
        : analysis && analysis.status === "champion-better"
          ? "The champion is statistically favored."
          : "The tournament ended without a decisive statistical result.";
      phase.conclusion = conclusion;
      job.conclusions.push({
        phaseId: phase.id,
        at: phase.finishedAt,
        text: conclusion
      });
    } else {
      phase.status = "paused";
      phase.conclusion = "The tournament stopped before the phase completed.";
      job.status = "paused";
    }
  } else if (phase.kind === "tuning") {
    if (child.status === "completed") {
      phase.status = "completed";
      phase.progress = 1;
      const best = child.result && child.result.best;
      const conclusion = best
        ? "Best candidate scored " + (best.score.value * 100).toFixed(1) +
          "% across " + best.score.games + " games."
        : "No completed tuning candidate produced a result.";
      phase.conclusion = conclusion;
      job.conclusions.push({
        phaseId: phase.id,
        at: phase.finishedAt,
        text: conclusion
      });
    } else {
      phase.status = "paused";
      phase.conclusion = "Tuning stopped before the phase completed.";
      job.status = "paused";
    }
  }
  persistWorkflow(job);
  if (job.status === "running") advanceWorkflow(job);
}

function startWorkflowPhase(job) {
  const phase = job.phases[job.phaseIndex];
  if (!phase || job.status !== "running") return;
  if (phase.status === "completed" || phase.status === "skipped") {
    advanceWorkflow(job);
    return;
  }
  if (phase.kind === "blocked") {
    phase.status = "blocked";
    job.status = "blocked";
    phase.finishedAt = new Date().toISOString();
    phase.conclusion = "The experimental scheduler for this phase is not yet implemented.";
    job.conclusions.push({
      phaseId: phase.id,
      at: phase.finishedAt,
      text: phase.conclusion
    });
    persistWorkflow(job);
    return;
  }
  phase.status = "running";
  phase.startedAt = new Date().toISOString();
  if (phase.kind === "tournament") {
    const isFinal = phase.id === "final-validation";
    const child = createTournament({
      championId: "connection-neural-1",
      challengerId: isFinal ? "connection-search-3" : "connection-heuristic-1",
      pairs: isFinal ? job.pairs : 20,
      seed: job.seed + job.phaseIndex,
      workerCount: job.workerCount
    });
    phase.activeJobId = child.id;
  } else if (phase.kind === "tuning") {
    const child = createTuningJob({
      playerId: "connection-neural-1",
      trials: job.trials,
      pairs: 5,
      workerCount: job.workerCount,
      seed: job.seed + job.phaseIndex
    }, false);
    phase.activeJobId = child.id;
  }
  persistWorkflow(job);
}

function advanceWorkflow(job) {
  if (job.status !== "running") return;
  while (job.phaseIndex < job.phases.length &&
         (job.phases[job.phaseIndex].status === "completed" ||
          job.phases[job.phaseIndex].status === "skipped")) {
    job.phaseIndex += 1;
  }
  if (job.phaseIndex >= job.phases.length) {
    job.status = "completed";
    job.finishedAt = new Date().toISOString();
    job.conclusions.push({
      phaseId: "workflow",
      at: job.finishedAt,
      text: "Plan execution completed. Review all phase conclusions before promoting a champion."
    });
    persistWorkflow(job);
    return;
  }
  startWorkflowPhase(job);
}

function tickWorkflow(job) {
  if (job.status === "running") {
    const phase = job.phases[job.phaseIndex];
    if (phase && phase.status === "running") workflowProgress(job, phase);
  }
  persistWorkflow(job);
  if (job.status === "running") {
    setTimeout(function () { tickWorkflow(job); }, 500);
  }
}

function getWorkflowState(job) {
  return persistWorkflow(job);
}

function createWorkflowJob(body) {
  if (Array.from(activeWorkflowJobs.values()).some(function (job) {
    return ["running", "paused"].includes(job.status);
  })) {
    throw new Error("A tuning plan workflow is already active.");
  }
  const pairs = body.pairs === undefined ? 100 : body.pairs;
  const trials = body.trials === undefined ? 12 : body.trials;
  const seed = body.seed === undefined ? 20261128 : body.seed;
  const workerCount = body.workerCount === undefined
    ? getPreferredWorkerCount() : body.workerCount;
  if (!Number.isInteger(pairs) || pairs < 1 || pairs > Tournament.MAX_PAIRS) {
    throw new Error("Choose between 1 and " + Tournament.MAX_PAIRS + " final-validation pairs.");
  }
  if (!Number.isInteger(trials) || trials < 1 || trials > 100) {
    throw new Error("Choose between 1 and 100 tuning trials.");
  }
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
    throw new Error("Choose a seed from 0 to 4294967295.");
  }
  if (!Number.isInteger(workerCount) || workerCount < 1 ||
      workerCount > getMaximumWorkerCount()) {
    throw new Error("Choose a valid worker count.");
  }
  const id = crypto.randomUUID();
  const job = {
    id,
    status: "running",
    startedAt: new Date().toISOString(),
    updatedAt: null,
    finishedAt: null,
    seed,
    workerCount,
    pairs,
    trials,
    phaseIndex: 0,
    phases: createWorkflowPhases(),
    conclusions: []
  };
  activeWorkflowJobs.set(id, job);
  persistWorkflow(job);
  advanceWorkflow(job);
  tickWorkflow(job);
  return job;
}

function parseJson(value, fallback) {
  if (value === null || value === undefined) return fallback;
  try { return JSON.parse(value); } catch (error) { return fallback; }
}

function toRecordSummary(row) {
  const isMatch = row.source === "comparison";
  const score = parseJson(row.score_json, null);
  return {
    id: row.id,
    source: row.source,
    mode: row.mode,
    status: row.status,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    actionCount: row.action_count,
    engineVersion: row.engine_version,
    aiVersion: row.ai_version,
    winMethod: row.win_method,
    players: isMatch ? {
      white: row.champion_color === "white" ? row.champion_id : row.challenger_id,
      black: row.champion_color === "black" ? row.champion_id : row.challenger_id
    } : parseJson(row.players_json, {}),
    outcome: row.status === "completed" ? {
      winner: row.winner,
      result: row.result_text,
      score: score
    } : null,
    tournament: isMatch ? {
      id: row.tournament_id,
      pair: row.pair_index + 1,
      seed: row.seed,
      championColor: row.champion_color,
      championId: row.champion_id,
      challengerId: row.challenger_id
    } : null
  };
}

const recordsQuery = `
  SELECT id, 'game' AS source, mode, status, started_at, ended_at, winner, win_method,
    engine_version, ai_version, players_json, action_count, result_text, NULL AS score_json,
    NULL AS tournament_id, NULL AS pair_index, NULL AS seed, NULL AS champion_color,
    NULL AS champion_id, NULL AS challenger_id, search_text
  FROM game_records
  UNION ALL
  SELECT m.id, 'comparison' AS source, 'ai-ai' AS mode, m.status, m.started_at,
    m.ended_at, m.winner_color AS winner, m.win_method, t.engine_version,
    t.champion_id || ' vs ' || t.challenger_id AS ai_version, '{}' AS players_json,
    m.plies AS action_count, m.result AS result_text, m.score_json, m.tournament_id,
    m.pair_index, m.seed, m.champion_color, t.champion_id, t.challenger_id, m.search_text
  FROM tournament_matches m JOIN tournaments t ON t.id = m.tournament_id
`;

function listRecords(params) {
  const clauses = [];
  const values = [];
  const mode = params.get("mode");
  const status = params.get("status");
  const outcome = params.get("outcome");
  const method = params.get("winMethod");
  const source = params.get("source");
  const query = (params.get("q") || "").trim().toLowerCase();
  if (["human-human", "human-ai", "ai-ai"].indexOf(mode) >= 0) {
    clauses.push("mode = ?");
    values.push(mode);
  }
  if (["in-progress", "interrupted", "completed"].indexOf(status) >= 0) {
    clauses.push("status = ?");
    values.push(status);
  }
  if (outcome === "white" || outcome === "black") {
    clauses.push("winner = ? AND status = 'completed'");
    values.push(outcome);
  } else if (outcome === "draw") {
    clauses.push("winner IS NULL AND status = 'completed'");
  }
  if (["connection", "central-control", "draw", "unfinished"].indexOf(method) >= 0) {
    clauses.push("win_method = ?");
    values.push(method);
  }
  if (source === "game" || source === "comparison") {
    clauses.push("source = ?");
    values.push(source);
  }
  if (query) {
    clauses.push("instr(search_text, ?) > 0");
    values.push(query);
  }
  const where = clauses.length ? " WHERE " + clauses.join(" AND ") : "";
  const total = database.prepare(
    "SELECT COUNT(*) AS count FROM (" + recordsQuery + ") AS all_records" + where
  ).get(...values).count;
  const limit = Math.max(1, Math.min(10000, Number(params.get("limit")) || 1000));
  const offset = Math.max(0, Number(params.get("offset")) || 0);
  const rows = database.prepare(
    "SELECT * FROM (" + recordsQuery + ") AS all_records" + where +
      " ORDER BY started_at DESC LIMIT ? OFFSET ?"
  ).all(...values, limit, offset);
  const stats = database.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN status = 'interrupted' THEN 1 ELSE 0 END) AS interrupted
    FROM (${recordsQuery}) AS all_records
  `).get();
  return {
    records: rows.map(toRecordSummary),
    total: total,
    offset: offset,
    limit: limit,
    stats: {
      total: stats.total || 0,
      completed: stats.completed || 0,
      interrupted: stats.interrupted || 0
    }
  };
}

function getCumulativeAnalysis(tournament) {
  const rows = database.prepare(`
    SELECT t.id AS tournament_id, t.started_at AS tournament_started_at,
      m.seed, m.pair_index, m.match_index, m.champion_color, m.status, m.winner_id
    FROM tournaments t JOIN tournament_matches m ON m.tournament_id = t.id
    WHERE t.status = 'completed' AND t.champion_id = ? AND t.challenger_id = ?
      AND t.engine_version = ? AND t.max_plies = ?
      AND t.sequential_analysis_json IS NULL
    ORDER BY t.started_at, m.pair_index, m.match_index
  `).all(
    tournament.champion_id,
    tournament.challenger_id,
    tournament.engine_version,
    tournament.max_plies
  );
  const candidatePairs = new Map();
  rows.forEach(function (row) {
    const key = row.tournament_id + ":" + row.seed;
    if (!candidatePairs.has(key)) {
      candidatePairs.set(key, {
        tournamentId: row.tournament_id,
        startedAt: row.tournament_started_at,
        seed: row.seed,
        matches: []
      });
    }
    candidatePairs.get(key).matches.push({
      pairIndex: row.pair_index,
      championColor: row.champion_color,
      status: row.status,
      winnerId: row.winner_id
    });
  });

  const pairsBySeed = new Map();
  candidatePairs.forEach(function (candidate) {
    if (!pairsBySeed.has(candidate.seed)) pairsBySeed.set(candidate.seed, []);
    pairsBySeed.get(candidate.seed).push(candidate);
  });
  function isCompletePair(candidate) {
    const colors = new Set(candidate.matches.map(function (match) {
      return match.championColor;
    }));
    return candidate.matches.length === 2 &&
      candidate.matches.every(function (match) { return match.status === "completed"; }) &&
      colors.has("white") && colors.has("black");
  }
  const analysisMatches = [];
  const contributingRuns = new Set();
  let pairIndex = 0;
  pairsBySeed.forEach(function (candidates) {
    candidates.sort(function (first, second) {
      return Number(isCompletePair(second)) - Number(isCompletePair(first)) ||
        first.startedAt.localeCompare(second.startedAt);
    });
    const selected = candidates[0];
    selected.matches.forEach(function (match) {
      analysisMatches.push({
        pairIndex: pairIndex,
        championColor: match.championColor,
        status: match.status,
        winnerId: match.winnerId
      });
    });
    if (isCompletePair(selected)) {
      contributingRuns.add(selected.tournamentId);
    }
    pairIndex += 1;
  });
  return {
    analysis: Tournament.analyzeComparison(
      analysisMatches,
      tournament.champion_id,
      tournament.challenger_id
    ),
    runs: contributingRuns.size
  };
}

function getTournament(tournamentId) {
  const row = database.prepare("SELECT * FROM tournaments WHERE id = ?").get(tournamentId);
  if (!row) return null;
  const job = activeJobs.get(tournamentId);
  const summaryMatches = database.prepare(`
    SELECT id, pair_index, match_index, seed, champion_color, status, winner_id,
      winner_color, win_method, result, score_json, plies, duration_ms,
      ply_durations_json, started_at, ended_at
    FROM tournament_matches WHERE tournament_id = ?
    ORDER BY pair_index, match_index
  `).all(tournamentId).map(function (match) {
    return {
      id: match.id,
      pairIndex: match.pair_index,
      matchIndex: match.match_index,
      seed: match.seed,
      championColor: match.champion_color,
      status: match.status,
      winnerId: match.winner_id,
      winnerColor: match.winner_color,
      winMethod: match.win_method,
      result: match.result,
      score: parseJson(match.score_json, null),
      plies: match.plies,
      durationMs: match.duration_ms,
      plyDurationsMs: parseJson(match.ply_durations_json, []),
      startedAt: match.started_at,
      endedAt: match.ended_at
    };
  });
  const matches = summaryMatches.map(function (match) {
    return {
      id: match.id,
      pairIndex: match.pairIndex,
      matchIndex: match.matchIndex,
      seed: match.seed,
      championColor: match.championColor,
      status: match.status,
      winnerId: match.winnerId,
      winnerColor: match.winnerColor,
      winMethod: match.winMethod,
      result: match.result,
      score: match.score,
      plies: match.plies,
      durationMs: match.durationMs,
      startedAt: match.startedAt,
      endedAt: match.endedAt
    };
  });
  const result = {
    id: row.id,
    schemaVersion: 1,
    engineVersion: row.engine_version,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    seed: row.seed,
    maxPlies: row.max_plies,
    pairs: row.pairs,
    championId: row.champion_id,
    challengerId: row.challenger_id,
    workerCount: row.worker_count,
    performanceDiagnostics: job
      ? job.performanceDiagnostics
      : parseJson(row.performance_json, { stages: [], currentStage: null }),
    status: row.status,
    completedMatches: row.completed_matches,
    error: row.error_message,
    matches: matches,
    summary: parseJson(row.summary_json, Tournament.summarize(
      summaryMatches, row.champion_id, row.challenger_id
    )),
    sequentialAnalysis: job
      ? job.sequentialAnalysis
      : parseJson(row.sequential_analysis_json, null),
    sequentialHistory: job
      ? job.sequentialHistory
      : parseJson(row.sequential_history_json, [])
  };
  if (!job && row.sequential_history_json === null && result.sequentialAnalysis) {
    result.sequentialHistory = Tournament.buildSequentialHistory(
      matches,
      row.champion_id,
      row.challenger_id,
      result.sequentialAnalysis.examinedPairs
    );
    database.prepare(
      "UPDATE tournaments SET sequential_history_json = ? WHERE id = ?"
    ).run(JSON.stringify(result.sequentialHistory), tournamentId);
  }
  if (!result.sequentialAnalysis && row.status === "completed") {
    const cumulative = getCumulativeAnalysis(row);
    result.analysis = cumulative.analysis;
    result.analysisRuns = cumulative.runs;
  }
  return result;
}

function getGameRecord(id) {
  const game = database.prepare("SELECT record_json FROM game_records WHERE id = ?").get(id);
  if (game) return parseJson(game.record_json, null);
  const row = database.prepare(`
    SELECT m.*, t.champion_id, t.challenger_id, t.engine_version
    FROM tournament_matches m JOIN tournaments t ON t.id = m.tournament_id
    WHERE m.id = ?
  `).get(id);
  if (!row) return null;
  return {
    schemaVersion: 1,
    id: row.id,
    ruleset: "standard",
    engineVersion: row.engine_version,
    aiVersion: row.champion_id + " vs " + row.challenger_id,
    mode: "ai-ai",
    players: {
      white: row.champion_color === "white" ? row.champion_id : row.challenger_id,
      black: row.champion_color === "black" ? row.champion_id : row.challenger_id
    },
    startedAt: row.started_at,
    endedAt: row.ended_at,
    status: row.status,
    winMethod: row.win_method,
    actions: parseJson(row.actions_json, []),
    outcome: row.status === "completed" ? {
      winner: row.winner_color,
      result: row.result,
      score: parseJson(row.score_json, null)
    } : null,
    tournament: {
      id: row.tournament_id,
      pair: row.pair_index + 1,
      seed: row.seed,
      championColor: row.champion_color,
      championId: row.champion_id,
      challengerId: row.challenger_id
    }
  };
}

function importLegacyTournaments(tournaments) {
  if (!Array.isArray(tournaments)) return 0;
  let imported = 0;
  tournaments.forEach(function (oldTournament, tournamentIndex) {
    if (!oldTournament || !Array.isArray(oldTournament.matches)) return;
    const startedAt = typeof oldTournament.startedAt === "string"
      ? oldTournament.startedAt
      : new Date().toISOString();
    const id = "legacy-" + crypto.createHash("sha256")
      .update(startedAt + ":" + String(oldTournament.seed) + ":" + String(tournamentIndex))
      .digest("hex").slice(0, 24);
    const championId = Tournament.PLAYERS[oldTournament.championId]
      ? oldTournament.championId : "connection-heuristic-1";
    const challengerId = Tournament.PLAYERS[oldTournament.challengerId]
      ? oldTournament.challengerId : "connection-heuristic-2-defense";
    if (championId === challengerId) return;
    const pairs = Number.isInteger(oldTournament.pairs) && oldTournament.pairs > 0
      ? Math.min(Tournament.MAX_PAIRS, oldTournament.pairs) : 1;
    const seed = Number.isInteger(oldTournament.seed) && oldTournament.seed >= 0
      ? oldTournament.seed >>> 0 : 1;
    const state = database.prepare("SELECT id FROM tournaments WHERE id = ?").get(id);
    if (!state) {
      database.prepare(`
        INSERT INTO tournaments (
          id, started_at, finished_at, seed, pairs, champion_id, challenger_id,
          engine_version, max_plies, worker_count, status, completed_matches, summary_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'completed', 0, '{}')
      `).run(
        id,
        startedAt,
        oldTournament.finishedAt || startedAt,
        seed,
        pairs,
        championId,
        challengerId,
        oldTournament.engineVersion || "2",
        Tournament.DEFAULT_MAX_PLIES
      );
    }
    oldTournament.matches.forEach(function (oldMatch, matchIndex) {
      if (!oldMatch || !["white", "black"].includes(oldMatch.championColor)) return;
      const pairIndex = Number.isInteger(oldMatch.pairIndex)
        ? oldMatch.pairIndex : Math.floor(matchIndex / 2);
      const colorIndex = Number.isInteger(oldMatch.matchIndex)
        ? oldMatch.matchIndex : matchIndex % 2;
      const winnerId = oldMatch.winnerId || null;
      let winnerColor = oldMatch.winnerColor || null;
      if (!winnerColor && winnerId === championId) winnerColor = oldMatch.championColor;
      if (!winnerColor && winnerId === challengerId) {
        winnerColor = oldMatch.championColor === "white" ? "black" : "white";
      }
      const result = oldMatch.result || null;
      const centralControl = !!oldMatch.score ||
        typeof result === "string" && /central-hexagon|space-control/i.test(result);
      const winMethod = oldMatch.winMethod || (oldMatch.status === "completed"
        ? winnerColor ? centralControl ? "central-control" : "connection" : "draw"
        : "unfinished");
      const record = {
        seed: oldMatch.seed === undefined ? (seed + pairIndex) >>> 0 : oldMatch.seed,
        championColor: oldMatch.championColor,
        status: oldMatch.status === "completed" ? "completed" : "interrupted",
        winnerId: winnerId,
        winnerColor: winnerColor,
        winMethod: winMethod,
        result: result,
        score: oldMatch.score || null,
        plies: oldMatch.plies || 0,
        durationMs: oldMatch.durationMs || 0,
        startedAt: oldMatch.startedAt || startedAt,
        endedAt: oldMatch.endedAt || oldMatch.startedAt || startedAt,
        actions: Array.isArray(oldMatch.actions) ? oldMatch.actions : []
      };
      saveTournamentMatch(id, pairIndex, colorIndex, record);
      imported += 1;
    });
    refreshTournamentSummary(id);
  });
  return imported;
}

function sendJson(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

function readJson(request) {
  return new Promise(function (resolve, reject) {
    let body = "";
    let size = 0;
    request.setEncoding("utf8");
    request.on("data", function (chunk) {
      size += Buffer.byteLength(chunk);
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Request body exceeds the allowed size."));
        request.destroy();
        return;
      }
      body += chunk;
    });
    request.on("end", function () {
      if (!body) {
        resolve({});
        return;
      }
      try { resolve(JSON.parse(body)); }
      catch (error) { reject(new Error("Request body must be valid JSON.")); }
    });
    request.on("error", reject);
  });
}

async function handleApi(request, response, url) {
  const pathname = url.pathname;
  if (request.method === "GET" && pathname === "/api/neural-model") {
    sendJson(response, 200, { model: getNeuralModel() });
    return;
  }
  if (request.method === "GET" && pathname === "/api/settings/worker-count") {
    sendJson(response, 200, {
      workerCount: getPreferredWorkerCount(),
      maxWorkerCount: getMaximumWorkerCount()
    });
    return;
  }
  if (request.method === "PUT" && pathname === "/api/settings/worker-count") {
    const body = await readJson(request);
    if (!Number.isInteger(body.workerCount) ||
        body.workerCount < 1 || body.workerCount > getMaximumWorkerCount()) {
      throw new Error("The worker count must be between 1 and " + getMaximumWorkerCount() + ".");
    }
    savePreferredWorkerCount(body.workerCount);
    sendJson(response, 200, {
      workerCount: getPreferredWorkerCount(),
      maxWorkerCount: getMaximumWorkerCount()
    });
    return;
  }
  if (request.method === "GET" && pathname === "/api/health") {
    sendJson(response, 200, { ok: true, database: path.basename(DB_PATH) });
    return;
  }
  if (request.method === "POST" && pathname === "/api/experiment-workflow") {
    const body = await readJson(request);
    const job = createWorkflowJob(body);
    sendJson(response, 202, getWorkflowState(job));
    return;
  }
  if (request.method === "GET" && pathname.startsWith("/api/experiment-workflow/")) {
    const id = decodeURIComponent(pathname.slice("/api/experiment-workflow/".length));
    const job = activeWorkflowJobs.get(id);
    if (!job) {
      sendJson(response, 404, { error: "Experiment workflow not found." });
      return;
    }
    sendJson(response, 200, getWorkflowState(job));
    return;
  }
  if (request.method === "POST" && pathname.endsWith("/pause")) {
    const id = decodeURIComponent(pathname.slice(
      "/api/experiment-workflow/".length,
      -"/pause".length
    ));
    const job = activeWorkflowJobs.get(id);
    if (!job) {
      sendJson(response, 404, { error: "Experiment workflow not found." });
      return;
    }
    job.status = "paused";
    const phase = job.phases[job.phaseIndex];
    if (phase && phase.activeJobId) {
      if (phase.kind === "tournament") requestCancellation(phase.activeJobId);
      if (phase.kind === "tuning") requestTuningCancellation(phase.activeJobId);
    }
    sendJson(response, 202, getWorkflowState(job));
    return;
  }
  if (request.method === "POST" && pathname.endsWith("/resume")) {
    const id = decodeURIComponent(pathname.slice(
      "/api/experiment-workflow/".length,
      -"/resume".length
    ));
    const job = activeWorkflowJobs.get(id);
    if (!job) {
      sendJson(response, 404, { error: "Experiment workflow not found." });
      return;
    }
    if (job.status === "paused") {
      job.status = "running";
      const phase = job.phases[job.phaseIndex];
      if (phase) {
        phase.status = "queued";
        phase.activeJobId = null;
        phase.startedAt = null;
        phase.finishedAt = null;
        phase.progress = 0;
      }
      advanceWorkflow(job);
      tickWorkflow(job);
    }
    sendJson(response, 202, getWorkflowState(job));
    return;
  }
  if (request.method === "POST" && pathname.endsWith("/restart")) {
    const id = decodeURIComponent(pathname.slice(
      "/api/experiment-workflow/".length,
      -"/restart".length
    ));
    const oldJob = activeWorkflowJobs.get(id);
    if (!oldJob) {
      sendJson(response, 404, { error: "Experiment workflow not found." });
      return;
    }
    const phase = oldJob.phases[oldJob.phaseIndex];
    if (phase && phase.activeJobId) {
      if (phase.kind === "tournament") requestCancellation(phase.activeJobId);
      if (phase.kind === "tuning") requestTuningCancellation(phase.activeJobId);
    }
    activeWorkflowJobs.delete(id);
    const restarted = createWorkflowJob({
      pairs: oldJob.pairs,
      trials: oldJob.trials,
      seed: oldJob.seed,
      workerCount: oldJob.workerCount
    });
    sendJson(response, 202, getWorkflowState(restarted));
    return;
  }
  if (request.method === "GET" && pathname === "/api/records") {
    sendJson(response, 200, listRecords(url.searchParams));
    return;
  }
  if (request.method === "POST" && pathname === "/api/records") {
    const body = await readJson(request);
    saveGameRecord(body.record || body);
    sendJson(response, 201, { saved: true, id: (body.record || body).id });
    return;
  }
  if (request.method === "POST" && pathname === "/api/legacy-import") {
    const body = await readJson(request);
    const source = typeof body.source === "string" ? body.source : "";
    if (!source || source.length > 200) throw new Error("Legacy import source is required.");
    const prior = database.prepare("SELECT source FROM legacy_imports WHERE source = ?").get(source);
    if (prior) {
      sendJson(response, 200, { imported: false, alreadyImported: true });
      return;
    }
    let recordCount = 0;
    const records = Array.isArray(body.records) ? body.records : [];
    for (const record of records) {
      saveGameRecord(record);
      recordCount += 1;
    }
    const tournamentMatches = importLegacyTournaments(body.tournaments);
    database.prepare("INSERT INTO legacy_imports (source, imported_at) VALUES (?, ?)")
      .run(source, new Date().toISOString());
    sendJson(response, 200, {
      imported: true,
      records: recordCount,
      tournamentMatches: tournamentMatches
    });
    return;
  }
  if (request.method === "GET" && pathname.startsWith("/api/records/")) {
    const id = decodeURIComponent(pathname.slice("/api/records/".length));
    const record = getGameRecord(id);
    if (!record) {
      sendJson(response, 404, { error: "Game record not found." });
      return;
    }
    sendJson(response, 200, record);
    return;
  }
  if (request.method === "POST" && pathname.startsWith("/api/records/") &&
      pathname.endsWith("/interrupt")) {
    const id = decodeURIComponent(pathname.slice(
      "/api/records/".length,
      -"/interrupt".length
    ));
    const record = getGameRecord(id);
    if (record && record.status === "in-progress") {
      record.status = "interrupted";
      record.endedAt = new Date().toISOString();
      record.winMethod = "unfinished";
      saveGameRecord(record);
    }
    sendJson(response, 200, { updated: !!record && record.status === "interrupted" });
    return;
  }
  if (request.method === "GET" && pathname === "/api/tournaments") {
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit")) || 10));
    const rows = database.prepare(
      "SELECT id FROM tournaments ORDER BY started_at DESC LIMIT ?"
    ).all(limit);
    sendJson(response, 200, { tournaments: rows.map(function (row) {
      return getTournament(row.id);
    }) });
    return;
  }
  if (request.method === "POST" && pathname === "/api/tuning") {
    const body = await readJson(request);
    const job = createTuningJob(body);
    sendJson(response, 202, {
      id: job.id,
      status: job.status,
      options: job.options
    });
    return;
  }
  if (request.method === "GET" && pathname.startsWith("/api/tuning/")) {
    const id = decodeURIComponent(pathname.slice("/api/tuning/".length));
    const job = getTuningJob(id);
    if (!job) {
      sendJson(response, 404, { error: "Weight-tuning job not found." });
      return;
    }
    sendJson(response, 200, job);
    return;
  }
  if (request.method === "DELETE" && pathname.startsWith("/api/tuning/")) {
    const id = decodeURIComponent(pathname.slice("/api/tuning/".length));
    const job = activeTuningJobs.get(id);
    if (!job) {
      sendJson(response, 404, { error: "Weight-tuning job not found." });
      return;
    }
    requestTuningCancellation(id);
    sendJson(response, 202, { id: id, status: job.status });
    return;
  }
  if (request.method === "POST" && pathname === "/api/tournaments") {
    const body = await readJson(request);
    const job = createTournament(body);
    sendJson(response, 202, {
      id: job.id,
      status: job.status,
      workerCount: Math.min(job.workerCount, job.pairs),
      preferredWorkerCount: job.workerCount,
      pairs: job.pairs
    });
    return;
  }
  if (request.method === "DELETE" && pathname.startsWith("/api/tournaments/")) {
    const id = decodeURIComponent(pathname.slice("/api/tournaments/".length));
    const exists = database.prepare("SELECT id FROM tournaments WHERE id = ?").get(id);
    if (!exists) {
      sendJson(response, 404, { error: "Tournament not found." });
      return;
    }
    requestCancellation(id);
    sendJson(response, 202, { id: id, status: "cancelling" });
    return;
  }
  if (request.method === "GET" && pathname.startsWith("/api/tournaments/")) {
    const id = decodeURIComponent(pathname.slice("/api/tournaments/".length));
    const tournament = getTournament(id);
    if (!tournament) {
      sendJson(response, 404, { error: "Tournament not found." });
      return;
    }
    sendJson(response, 200, tournament);
    return;
  }
  sendJson(response, 404, { error: "API endpoint not found." });
}

const server = http.createServer(function (request, response) {
  response.setHeader("Cache-Control", "no-store");
  const url = new URL(request.url, "http://127.0.0.1");
  const origin = request.headers.origin;
  const address = server.address();
  const port = address && address.port;
  const allowedOrigin = !origin ||
    origin === "http://127.0.0.1:" + port ||
    origin === "http://localhost:" + port ||
    origin === "null" && url.pathname === "/api/legacy-import" &&
      (request.method === "POST" || request.method === "OPTIONS");
  if (!allowedOrigin) {
    response.writeHead(403);
    response.end("Cross-origin requests are not allowed");
    return;
  }
  if (origin) {
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
  }
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (request.method === "OPTIONS") {
    response.writeHead(204);
    response.end();
    return;
  }
  if (url.pathname.startsWith("/api/")) {
    handleApi(request, response, url).catch(function (error) {
      if (!response.headersSent) sendJson(response, 400, { error: error.message });
      else response.destroy(error);
    });
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405);
    response.end();
    return;
  }
  let filename;
  try { filename = STATIC_FILES[decodeURIComponent(url.pathname)]; }
  catch (error) { filename = null; }
  if (!filename) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }
  const absolutePath = path.join(ROOT, filename);
  response.writeHead(200, {
    "Content-Type": MIME_TYPES[path.extname(filename)] || "application/octet-stream"
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  fs.createReadStream(absolutePath).pipe(response);
});

function start() {
  server.listen(PORT, "127.0.0.1", function () {
    const address = server.address();
    console.log("PÜNCT server listening at http://127.0.0.1:" + address.port);
    if (address.port === 4173) console.log("SQLite database: " + DB_PATH);
  });
}

if (require.main === module) start();

module.exports = { server: server, start: start };
