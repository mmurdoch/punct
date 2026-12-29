"use strict";

const path = require("node:path");
const { Worker } = require("node:worker_threads");
const Game = require("./game.js");
const Feedback = require("./feedback.js");
const { hash } = require("./feedback-store.js");

const MAX_POSITIONS = 120;
const POSITIONS_PER_GAME = 3;

function createFeedbackSuggestions(dependencies) {
  const database = dependencies.database;
  const store = dependencies.store;
  const getCurrentModel = dependencies.getCurrentModel;
  const codeVersion = dependencies.codeVersion;
  let active = null;

  database.exec(`
    CREATE TABLE IF NOT EXISTS suggestion_batches (
      id TEXT PRIMARY KEY, ai_key TEXT NOT NULL, model_json TEXT NOT NULL,
      source TEXT NOT NULL, status TEXT NOT NULL, games INTEGER NOT NULL,
      duplicates INTEGER NOT NULL, unreadable INTEGER NOT NULL, created_at TEXT NOT NULL,
      code_version TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS suggestion_tasks (
      id TEXT PRIMARY KEY, batch_id TEXT NOT NULL REFERENCES suggestion_batches(id),
      source_json TEXT NOT NULL, game_json TEXT NOT NULL, status TEXT NOT NULL,
      result_json TEXT, error TEXT, review_id TEXT
    );
    UPDATE suggestion_batches SET status = 'interrupted' WHERE status = 'running';
    UPDATE suggestion_tasks SET status = 'queued' WHERE status = 'running';
  `);
  if (!database.prepare("PRAGMA table_info(suggestion_batches)").all().some(function (column) {
    return column.name === "code_version";
  })) database.exec("ALTER TABLE suggestion_batches ADD COLUMN code_version TEXT NOT NULL DEFAULT ''");
  if (!database.prepare("PRAGMA table_info(suggestion_tasks)").all().some(function (column) {
    return column.name === "preference_json";
  })) database.exec("ALTER TABLE suggestion_tasks ADD COLUMN preference_json TEXT");

  function aiKey() { return hash([getCurrentModel(), codeVersion]).slice(0, 16); }

  function sourceGames(source) {
    const games = [];
    if (source !== "tuning") {
      database.prepare("SELECT record_json FROM game_records ORDER BY started_at DESC").all().forEach(function (row) {
        const record = JSON.parse(row.record_json);
        if (record.tuning) return;
        games.push({
          source: { recordId: record.id, originId: record.originId || record.id },
          game: { key: "game:" + (record.originId || record.id), type: "game", recordId: record.id, startedAt: record.startedAt,
            description: { "human-ai": "Human vs AI", "ai-ai": "AI vs AI" }[record.mode] || "Saved game" },
          actions: record.actions, tuning: false
        });
      });
    }
    if (source !== "games") {
      database.prepare(`
        SELECT c.job_id, c.candidate_index, c.result_json, j.started_at
        FROM tuning_candidates c JOIN tuning_jobs j ON j.id = c.job_id
        ORDER BY j.started_at DESC, c.candidate_index
      `).all().forEach(function (row) {
        const candidate = JSON.parse(row.result_json);
        (candidate.gameMoves || []).forEach(function (game) {
          if (game.status !== "finished" || !game.gameState || !Array.isArray(game.gameState.actions)) return;
          const tuning = { id: row.job_id, candidate: row.candidate_index,
            pair: game.pairIndex, game: game.gameIndex };
          games.push({
            source: { tuning: tuning },
            game: { key: ["tuning", tuning.id, tuning.candidate, tuning.pair, tuning.game].join(":"),
              type: "tuning", tuningId: tuning.id, startedAt: row.started_at, candidate: tuning.candidate,
              pair: tuning.pair, game: tuning.game },
            actions: game.gameState.actions, tuning: true
          });
        });
      });
    }
    return games;
  }

  function batch() {
    const row = database.prepare("SELECT * FROM suggestion_batches ORDER BY rowid DESC LIMIT 1").get();
    if (!row) return null;
    const counts = database.prepare(`
      SELECT status, COUNT(*) AS count FROM suggestion_tasks WHERE batch_id = ? GROUP BY status
    `).all(row.id);
    const byStatus = Object.fromEntries(counts.map(function (entry) { return [entry.status, entry.count]; }));
    const total = counts.reduce(function (sum, entry) { return sum + entry.count; }, 0);
    const errors = database.prepare(`
      SELECT error FROM suggestion_tasks WHERE batch_id = ? AND status = 'failed' ORDER BY rowid LIMIT 3
    `).all(row.id).map(function (entry) { return entry.error; });
    return { id: row.id, status: row.status, source: row.source, games: row.games,
      duplicates: row.duplicates, unreadable: row.unreadable, total: total,
      completed: total - (byStatus.queued || 0) - (byStatus.running || 0),
      failed: byStatus.failed || 0, errors: errors, outdated: row.ai_key !== aiKey() };
  }

  function list() {
    const current = aiKey();
    const items = database.prepare(`
      SELECT t.*, b.ai_key, b.code_version FROM suggestion_tasks t JOIN suggestion_batches b ON b.id = t.batch_id
      WHERE t.status = 'ready' ORDER BY t.rowid
    `).all().map(function (row) {
      const source = JSON.parse(row.source_json);
      const result = JSON.parse(row.result_json);
      const game = JSON.parse(row.game_json);
      return { id: row.id, game: game, ply: source.actions.length,
        player: source.actions.length % 2 ? "white" : "black",
        verdict: result.comparison.verdict, tactics: result.comparison.alternative.tactics,
        outdated: row.ai_key !== current };
    });
    items.sort(function (a, b) {
      return Number(b.verdict.basis === "proven") - Number(a.verdict.basis === "proven");
    });
    const preferences = database.prepare(`
      SELECT t.id, t.source_json, t.game_json, t.preference_json, b.ai_key, b.code_version
      FROM suggestion_tasks t JOIN suggestion_batches b ON b.id = t.batch_id
      WHERE t.status = 'preferred-original' ORDER BY t.rowid
    `).all().map(function (row) {
      const source = JSON.parse(row.source_json);
      const preference = JSON.parse(row.preference_json);
      return { id: row.id, game: JSON.parse(row.game_json), source: source,
        before: source.actions.slice(0, -1), preferred: source.actions[source.actions.length - 1],
        dispreferred: preference.alternative, createdAt: preference.createdAt,
        modelKey: row.ai_key, analysisVersion: row.code_version };
    });
    return { batch: batch(), items: items, preferences: preferences };
  }

  function detail(id) {
    const row = database.prepare(`
      SELECT t.*, b.ai_key, b.code_version FROM suggestion_tasks t JOIN suggestion_batches b ON b.id = t.batch_id
      WHERE t.id = ? AND t.status = 'ready'
    `).get(id);
    if (!row) {
      const error = new Error("This suggestion is no longer waiting for review.");
      error.status = 404;
      throw error;
    }
    const source = JSON.parse(row.source_json);
    const result = JSON.parse(row.result_json);
    return { id: id, game: JSON.parse(row.game_json), before: source.actions.slice(0, -1),
      played: source.actions[source.actions.length - 1], alternative: result.alternative,
      comparison: result.comparison, analysisVersion: row.code_version, modelKey: row.ai_key,
      outdated: row.ai_key !== aiKey() };
  }

  function finish(job, result, error) {
    if (active !== job) return;
    active = null;
    const status = error ? "failed" : result ? "ready" : "no-change";
    database.prepare("UPDATE suggestion_tasks SET status = ?, result_json = ?, error = ? WHERE id = ?")
      .run(status, result ? JSON.stringify(result) : null, error || null, job.id);
    run();
  }

  function run() {
    if (active) return;
    const row = database.prepare("SELECT * FROM suggestion_batches WHERE status = 'running' ORDER BY rowid DESC LIMIT 1").get();
    if (!row) return;
    if (row.ai_key !== aiKey()) {
      database.prepare("UPDATE suggestion_batches SET status = 'interrupted' WHERE id = ?").run(row.id);
      return;
    }
    const task = database.prepare("SELECT * FROM suggestion_tasks WHERE batch_id = ? AND status = 'queued' ORDER BY rowid LIMIT 1").get(row.id);
    if (!task) {
      database.prepare("UPDATE suggestion_batches SET status = 'complete' WHERE id = ?").run(row.id);
      return;
    }
    database.prepare("UPDATE suggestion_tasks SET status = 'running' WHERE id = ?").run(task.id);
    const job = { id: task.id };
    active = job;
    const source = JSON.parse(task.source_json);
    const worker = new Worker(path.join(__dirname, "feedback-suggestion-worker.js"), { workerData: {
      before: source.actions.slice(0, -1), played: source.actions[source.actions.length - 1],
      model: JSON.parse(row.model_json)
    } });
    worker.on("message", function (message) { finish(job, message.result || null, message.error || null); });
    worker.on("error", function (error) { finish(job, null, error.message); });
    worker.on("exit", function (code) { finish(job, null, "Suggestion analysis stopped unexpectedly (code " + code + ")."); });
  }

  function start(source) {
    if (!["all", "games", "tuning"].includes(source)) throw new Error("Choose a valid game source.");
    if (active || database.prepare("SELECT 1 FROM suggestion_batches WHERE status = 'running'").get()) {
      throw new Error("A suggestion batch is already running.");
    }
    const model = getCurrentModel();
    const key = hash([model, codeVersion]).slice(0, 16);
    const previous = database.prepare("SELECT status, ai_key FROM suggestion_batches ORDER BY rowid DESC LIMIT 1").get();
    if (previous && previous.status === "interrupted" && previous.ai_key === key) {
      throw new Error("Resume the interrupted batch before starting another.");
    }
    const id = require("node:crypto").randomUUID();
    const seenGames = new Set();
    const seenPositions = new Set();
    const marked = new Set(store.list().items.map(function (item) { return item.game.key + ":" + item.ply; }));
    let duplicates = 0;
    let unreadable = 0;
    let gamesExamined = 0;
    const sources = sourceGames(source).filter(function (game) {
      if (seenGames.has(game.game.key)) return false;
      seenGames.add(game.game.key);
      return true;
    });
    const tasks = [];
    sources.forEach(function (game) {
      if (tasks.length >= MAX_POSITIONS) return;
      gamesExamined += 1;
      const eligible = game.actions.map(function (action, index) {
        return (game.tuning || action.controller === "computer") &&
          !Feedback.getAssessment(action.annotation) && !marked.has(game.game.key + ":" + (index + 1)) ? index : -1;
      }).filter(function (index) { return index >= 0; });
      const choices = [];
      for (let i = 0; i < Math.min(POSITIONS_PER_GAME, eligible.length); i += 1) {
        choices.push(eligible[Math.floor((i + 0.5) * eligible.length / Math.min(POSITIONS_PER_GAME, eligible.length))]);
      }
      eligible.forEach(function (index) { if (!choices.includes(index)) choices.push(index); });
      let selected = 0;
      choices.forEach(function (index) {
        if (tasks.length >= MAX_POSITIONS || selected >= POSITIONS_PER_GAME) return;
        try {
          const actions = Game.createGameState(game.actions.slice(0, index + 1)).actions;
          const position = Game.loadGameState(Game.createGameState(actions.slice(0, -1)));
          const positionKey = hash([position.turn, Feedback.describePosition(position)]);
          const taskId = hash([positionKey, key]);
          if (seenPositions.has(positionKey) || database.prepare(`
            SELECT 1 FROM suggestion_tasks t JOIN suggestion_batches b ON b.id = t.batch_id
            WHERE t.id = ? AND t.status != 'failed' AND NOT (t.status = 'queued' AND b.status = 'interrupted')
          `).get(taskId)) {
            duplicates += 1;
            return;
          }
          seenPositions.add(positionKey);
          tasks.push({ id: taskId, source: Object.assign({}, game.source, { actions: actions }), game: game.game });
          selected += 1;
        } catch (error) {
          unreadable += 1;
          console.error("Suggestion position could not be read: " + error.message);
        }
      });
    });
    database.exec("BEGIN");
    try {
      database.prepare(`INSERT INTO suggestion_batches
        (id, ai_key, model_json, source, status, games, duplicates, unreadable, created_at, code_version)
        VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?)`)
        .run(id, key, JSON.stringify(model), source, gamesExamined, duplicates, unreadable, new Date().toISOString(),
          codeVersion);
      const insert = database.prepare(`
        INSERT INTO suggestion_tasks (id, batch_id, source_json, game_json, status)
        VALUES (?, ?, ?, ?, 'queued')
        ON CONFLICT(id) DO UPDATE SET batch_id = excluded.batch_id, source_json = excluded.source_json,
          game_json = excluded.game_json, status = 'queued', error = NULL, result_json = NULL
      `);
      tasks.forEach(function (task) {
        insert.run(task.id, id, JSON.stringify(task.source), JSON.stringify(task.game));
      });
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    run();
    return batch();
  }

  function resume() {
    const row = database.prepare("SELECT * FROM suggestion_batches ORDER BY rowid DESC LIMIT 1").get();
    if (!row || row.status !== "interrupted") throw new Error("There is no interrupted batch to resume.");
    if (row.ai_key !== aiKey()) throw new Error("Best AI has changed. Start a new batch instead.");
    database.prepare("UPDATE suggestion_batches SET status = 'running' WHERE id = ?").run(row.id);
    run();
    return batch();
  }

  function decide(id, decision, alternative) {
    const item = detail(id);
    if (decision === "reject") {
      database.prepare("UPDATE suggestion_tasks SET status = 'rejected' WHERE id = ?").run(id);
      return { rejected: true };
    }
    if (decision === "prefer-original") {
      if (!alternative) throw new Error("Choose a move to compare with the original.");
      const position = Game.loadGameState(Game.createGameState(item.before));
      const compared = Feedback.validateAlternative(position, item.played, alternative);
      database.prepare("UPDATE suggestion_tasks SET status = 'preferred-original', preference_json = ? WHERE id = ?")
        .run(JSON.stringify({ alternative: compared, createdAt: new Date().toISOString() }), id);
      return { saved: true };
    }
    if (decision !== "accept") throw new Error("Choose whether to accept, reject, or prefer the original.");
    if (item.outdated) throw new Error("Best AI has changed. Find new suggestions before accepting this one.");
    if (!alternative) throw new Error("Choose an alternative before accepting.");
    const row = database.prepare("SELECT source_json FROM suggestion_tasks WHERE id = ?").get(id);
    const saved = store.acceptSuggestion(JSON.parse(row.source_json), alternative, function (reviewId) {
      database.prepare("UPDATE suggestion_tasks SET status = 'accepted', review_id = ? WHERE id = ?").run(reviewId, id);
    });
    dependencies.startAnalysis();
    return { saved: true, reviewId: saved.item.id };
  }

  function reopenPreference(id) {
    const result = database.prepare(`
      UPDATE suggestion_tasks SET status = 'ready', preference_json = NULL
      WHERE id = ? AND status = 'preferred-original'
    `).run(id);
    if (!result.changes) {
      const error = new Error("This preference no longer exists.");
      error.status = 404;
      throw error;
    }
    return { reopened: true };
  }

  return { list: list, detail: detail, start: start, resume: resume, decide: decide,
    reopenPreference: reopenPreference };
}

module.exports = { createFeedbackSuggestions: createFeedbackSuggestions };
