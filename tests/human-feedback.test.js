"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { Worker } = require("node:worker_threads");
const test = require("node:test");
const Game = require("../game.js");
const Feedback = require("../feedback.js");
const Shared = require("../computer-players/shared.js");
const LosingGame = require("./fixtures/losing-game.js");
const ForcingGames = require("./fixtures/forcing-games.js");
const { hash } = require("../feedback-store.js");
const BestAi = require("../computer-players/ai.js");

const PLACEMENTS = [
  { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
  { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
  { type: "place", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 },
  { type: "place", pieceId: "B-line-middle-1", anchor: { q: -5, r: 2 }, orientation: 0 }
];
const LEGAL_ALTERNATIVE = { type: "place", pieceId: "B-triangle-0", anchor: { q: 4, r: -6 }, orientation: 0 };

function gameRecord(id, extra, placements) {
  return Object.assign({
    schemaVersion: 1, id: id, ruleset: "standard", mode: "human-ai", status: "in-progress",
    startedAt: "2026-01-02T00:00:00.000Z",
    actions: (placements || PLACEMENTS).map(function (action, index) {
      return {
        ply: index + 1, player: index % 2 ? "black" : "white", controller: index % 2 ? "computer" : "human",
        type: action.type, pieceId: action.pieceId,
        to: { anchor: action.anchor, orientation: action.orientation }
      };
    })
  }, extra);
}

async function createServer(context, prepare) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "punct-feedback-test-"));
  const databasePath = path.join(directory, "test.sqlite");
  let child = null;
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
  if (prepare) {
    const database = new DatabaseSync(databasePath);
    prepare(database);
    database.close();
  }
  const server = {
    databasePath: databasePath,
    start: async function () {
      await stop();
      child = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], {
        env: Object.assign({}, process.env, { PORT: "0", PUNCT_DB_PATH: databasePath }),
        stdio: ["ignore", "pipe", "pipe"]
      });
      const started = child;
      server.url = await new Promise(function (resolve, reject) {
        let output = "";
        function read(chunk) {
          output += chunk.toString();
          const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
          if (match) resolve(match[0]);
        }
        started.stdout.on("data", read);
        started.stderr.on("data", read);
        started.once("exit", function (code) { reject(new Error("Server exited: " + code + " " + output)); });
      });
    },
    request: async function (method, route, body) {
      const response = await fetch(server.url + "/api" + route, {
        method: method, headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: response.status, body: await response.json() };
    },
    items: async function () { return (await server.request("GET", "/feedback")).body; }
  };
  await server.start();
  return server;
}

test("reviews update every copy of a mark, survive restarts, and resist stale game saves", {
  timeout: 60000
}, async function (context) {
  const server = await createServer(context);
  const original = gameRecord("original");
  original.actions[0].annotation = { questionable: true, note: "" };
  original.actions[3].annotation = { questionable: true, note: "Does not hinder opponent" };
  const copy = gameRecord("copy", { originId: "original" });
  copy.actions[3].annotation = original.actions[3].annotation;
  for (const record of [original, copy]) {
    assert.equal((await server.request("POST", "/records", { record: record })).status, 201);
  }

  let feedback = await server.items();
  assert.equal(feedback.items.length, 1, "a copied game must not count the decision twice");
  assert.equal(feedback.ignored.humanMoves, 1);
  const id = feedback.items[0].id;
  assert.equal(feedback.items[0].status, "needs-review");
  assert.equal(feedback.items[0].phase, "opening");

  const route = "/feedback/" + id;
  const played = PLACEMENTS[3];
  const sameResult = Object.assign({}, played, { orientation: 3 });
  const occupied = Object.assign({}, LEGAL_ALTERNATIVE, { anchor: { q: 3, r: 2 } });
  for (const [assessment, alternative, message] of [
    ["questionable", sameResult, /same position/],
    ["questionable", occupied, /empty spaces/],
    ["good", LEGAL_ALTERNATIVE, /Only a questionable move/],
    ["excellent", null, /Choose Good move/]
  ]) {
    const rejected = await server.request("PUT", route, { assessment: assessment, alternative: alternative });
    assert.equal(rejected.status, 400);
    assert.match(rejected.body.error, message);
  }
  assert.equal((await server.items()).items[0].status, "needs-review");

  const saved = await server.request("PUT", route, {
    assessment: "questionable", reason: "Does not move towards a win",
    explanation: "Blocks the gap.", alternative: LEGAL_ALTERNATIVE
  });
  assert.equal(saved.status, 200);
  await server.start();
  const reopened = (await server.request("GET", route)).body;
  assert.deepEqual(reopened.alternative, LEGAL_ALTERNATIVE);
  assert.equal(reopened.explanation, "Blocks the gap.");
  assert.equal(reopened.item.status, "reviewed");
  for (const recordId of ["original", "copy"]) {
    const stored = (await server.request("GET", "/records/" + recordId)).body;
    assert.deepEqual(stored.actions[3].annotation, { questionable: true, note: "Does not move towards a win" });
    assert.deepEqual(Game.createGameState(stored.actions).actions, PLACEMENTS);
  }

  assert.equal((await server.request("PUT", route, { assessment: "good" })).status, 200);
  original.actions.push({
    ply: 5, player: "white", controller: "human", type: "move", pieceId: "W-line-middle-1",
    to: { anchor: { q: 3, r: 2 }, orientation: 0 }
  });
  await server.request("POST", "/records", { record: original });
  let stored = (await server.request("GET", "/records/original")).body;
  assert.equal(stored.actions.length, 5);
  assert.deepEqual(stored.actions[3].annotation, { assessment: "good", note: "" });
  assert.equal((await server.items()).items[0].hasAlternative, false);

  stored.actions[3].annotation = { questionable: true, note: "" };
  stored.actions[3].annotatedAt = new Date(Date.now() + 1000).toISOString();
  await server.request("POST", "/records", { record: stored });
  feedback = await server.items();
  assert.equal(feedback.items[0].assessment, "questionable");
  assert.equal(feedback.items[0].status, "needs-review", "a new judgement on the board needs another review");

  assert.equal((await server.request("DELETE", route)).status, 200);
  await server.request("POST", "/records", { record: original });
  await server.start();
  assert.deepEqual((await server.items()).items, []);
  assert.equal((await server.request("GET", route)).status, 404);
});

test("suggestions require explicit acceptance and never overwrite existing feedback", {
  timeout: 60000
}, async function (context) {
  const server = await createServer(context);
  const original = gameRecord("suggestion-original");
  const copy = gameRecord("suggestion-copy", { originId: original.id });
  for (const record of [original, copy]) await server.request("POST", "/records", { record: record });
  const model = (await server.request("GET", "/best-ai-model")).body.model;
  const aiKey = hash([model, BestAi.codeVersion]).slice(0, 16);
  const source = { recordId: original.id, originId: original.id, actions: PLACEMENTS };
  const game = { key: "game:" + original.id, type: "game", recordId: original.id,
    startedAt: original.startedAt, description: "Human vs AI" };
  const comparison = { verdict: { favors: "preferred", basis: "proven" },
    played: { tactics: { result: "loses" }, scores: [], line: [] },
    alternative: { tactics: { result: "forced-win" }, scores: [], line: [] } };
  const db = new DatabaseSync(server.databasePath);
  const insertBatch = db.prepare(`INSERT INTO suggestion_batches
    (id, ai_key, model_json, source, status, games, duplicates, unreadable, created_at)
    VALUES (?, ?, ?, 'games', 'complete', 1, 0, 0, ?)`);
  const insertTask = db.prepare(`INSERT INTO suggestion_tasks
    (id, batch_id, source_json, game_json, status, result_json) VALUES (?, ?, ?, ?, 'ready', ?)`);
  insertBatch.run("current", aiKey, JSON.stringify(model), original.startedAt);
  insertBatch.run("old", "old-model", JSON.stringify(model), original.startedAt);
  for (const [id, batch] of [["first", "current"], ["duplicate", "current"], ["stale", "old"]]) {
    insertTask.run(id, batch, JSON.stringify(source), JSON.stringify(game),
      JSON.stringify({ alternative: LEGAL_ALTERNATIVE, comparison: comparison }));
  }
  db.close();
  assert.equal((await server.items()).items.length, 0);
  assert.equal((await server.request("GET", "/suggestions")).body.items.length, 3);
  assert.equal((await server.request("GET", "/suggestions/stale")).body.outdated, true);
  assert.equal((await server.request("POST", "/suggestions/stale/decision",
    { decision: "accept", alternative: LEGAL_ALTERNATIVE })).status, 400);
  assert.equal((await server.request("POST", "/suggestions/first/decision", { decision: "accept" })).status, 400);
  assert.equal((await server.request("POST", "/suggestions/first/decision", {
    decision: "accept", alternative: PLACEMENTS[3]
  })).status, 400);
  assert.equal((await server.items()).items.length, 0, "failed acceptance cannot create a mark");
  const accepted = await server.request("POST", "/suggestions/first/decision",
    { decision: "accept", alternative: LEGAL_ALTERNATIVE });
  assert.equal(accepted.status, 200);
  const detail = (await server.request("GET", "/feedback/" + accepted.body.reviewId)).body;
  assert.deepEqual(detail.alternative, LEGAL_ALTERNATIVE);
  assert.equal(detail.item.status, "reviewed");
  assert.equal((await server.request("POST", "/suggestions/duplicate/decision",
    { decision: "accept", alternative: LEGAL_ALTERNATIVE })).status, 400);
  for (const recordId of [original.id, copy.id]) {
    const record = (await server.request("GET", "/records/" + recordId)).body;
    assert.deepEqual(record.actions[3].annotation, { questionable: true, note: "" });
    assert.deepEqual(Game.createGameState(record.actions).actions, PLACEMENTS);
  }
  assert.equal((await server.request("POST", "/suggestions/duplicate/decision", { decision: "reject" })).status, 200);
  assert.equal((await server.request("POST", "/suggestions/stale/decision", { decision: "reject" })).status, 200);
  await server.start();
  assert.equal((await server.request("GET", "/suggestions")).body.items.length, 0);
  assert.deepEqual((await server.request("GET", "/feedback/" + accepted.body.reviewId)).body.alternative,
    LEGAL_ALTERNATIVE);
});

test("preferring the original saves and can undo the displayed comparison without changing feedback", {
  timeout: 60000
}, async function (context) {
  const server = await createServer(context);
  const original = gameRecord("prefer-original");
  await server.request("POST", "/records", { record: original });
  const source = { recordId: original.id, originId: original.id, actions: PLACEMENTS };
  const game = { key: "game:" + original.id, type: "game", recordId: original.id,
    startedAt: original.startedAt, description: "Human vs AI" };
  const comparison = { verdict: { favors: "preferred", basis: "proven" },
    played: { tactics: { result: "loses" }, scores: [], line: [] },
    alternative: { tactics: { result: "forced-win" }, scores: [], line: [] } };
  const db = new DatabaseSync(server.databasePath);
  db.prepare(`INSERT INTO suggestion_batches
    (id, ai_key, model_json, source, status, games, duplicates, unreadable, created_at, code_version)
    VALUES ('old', 'old-model', '{}', 'games', 'complete', 1, 0, 0, ?, 'old-code')`).run(original.startedAt);
  db.prepare(`INSERT INTO suggestion_tasks
    (id, batch_id, source_json, game_json, status, result_json) VALUES ('pair', 'old', ?, ?, 'ready', ?)`)
    .run(JSON.stringify(source), JSON.stringify(game), JSON.stringify({ alternative: LEGAL_ALTERNATIVE, comparison }));
  db.close();
  const route = "/suggestions/pair/decision";
  for (const alternative of [null, PLACEMENTS[3], Object.assign({}, LEGAL_ALTERNATIVE, { anchor: { q: 3, r: 2 } })]) {
    assert.equal((await server.request("POST", route, { decision: "prefer-original", alternative })).status, 400);
  }
  assert.equal((await server.request("GET", "/suggestions")).body.preferences.length, 0);
  const displayed = Object.assign({}, LEGAL_ALTERNATIVE, { anchor: { q: 3, r: -5 } });
  assert.equal((await server.request("POST", route, { decision: "prefer-original", alternative: displayed })).status, 200);
  assert.equal((await server.request("POST", route, { decision: "prefer-original", alternative: displayed })).status, 404);
  assert.equal((await server.items()).items.length, 0);
  assert.deepEqual((await server.request("GET", "/records/" + original.id)).body, original);
  await server.start();
  let suggestions = (await server.request("GET", "/suggestions")).body;
  assert.equal(suggestions.items.length, 0);
  assert.equal(suggestions.preferences.length, 1);
  const pair = suggestions.preferences[0];
  assert.deepEqual(pair.before, PLACEMENTS.slice(0, -1));
  assert.deepEqual(pair.preferred, PLACEMENTS[3]);
  assert.deepEqual(pair.dispreferred, displayed);
  assert.deepEqual(pair.source, source);
  assert.equal(pair.modelKey, "old-model");
  assert.equal(pair.analysisVersion, "old-code");
  assert.ok(Number.isFinite(Date.parse(pair.createdAt)));
  assert.equal((await server.request("POST", "/suggestions/pair/reopen-preference")).status, 200);
  assert.equal((await server.request("POST", "/suggestions/pair/reopen-preference")).status, 404);
  suggestions = (await server.request("GET", "/suggestions")).body;
  assert.equal(suggestions.preferences.length, 0);
  assert.equal(suggestions.items.length, 1);
  assert.deepEqual((await server.request("GET", "/suggestions/pair")).body.alternative, LEGAL_ALTERNATIVE);
});

test("suggestion batches report empty and interrupted work without creating feedback", {
  timeout: 60000
}, async function (context) {
  const server = await createServer(context);
  assert.equal((await server.request("POST", "/suggestions", { source: "invalid" })).status, 400);
  const empty = await server.request("POST", "/suggestions", { source: "games" });
  assert.equal(empty.body.status, "complete");
  assert.equal(empty.body.total, 0);
  await server.request("POST", "/records", { record: gameRecord("batch-source") });
  const started = await server.request("POST", "/suggestions", { source: "games" });
  assert.equal(started.status, 202);
  assert.equal(started.body.total, 2);
  assert.equal((await server.items()).items.length, 0);
  await server.start();
  const interrupted = (await server.request("GET", "/suggestions")).body.batch;
  assert.equal(interrupted.status, "interrupted");
  assert.equal((await server.request("POST", "/suggestions", { source: "games" })).status, 400);
  assert.equal((await server.request("POST", "/suggestions/resume", {})).status, 202);
});

test("later suggestion batches skip previously analyzed positions and find other moves", {
  timeout: 60000
}, async function (context) {
  const server = await createServer(context);
  const record = gameRecord("second-batch");
  await server.request("POST", "/records", { record: record });
  const model = (await server.request("GET", "/best-ai-model")).body.model;
  const aiKey = hash([model, BestAi.codeVersion]).slice(0, 16);
  const position = Game.loadGameState(Game.createGameState(PLACEMENTS.slice(0, 1)));
  const positionKey = hash([position.turn, Feedback.describePosition(position)]);
  const taskId = hash([positionKey, aiKey]);
  const db = new DatabaseSync(server.databasePath);
  db.prepare(`INSERT INTO suggestion_batches
    (id, ai_key, model_json, source, status, games, duplicates, unreadable, created_at)
    VALUES ('prior', ?, ?, 'games', 'complete', 1, 0, 0, ?)`)
    .run(aiKey, JSON.stringify(model), record.startedAt);
  db.prepare(`INSERT INTO suggestion_tasks (id, batch_id, source_json, game_json, status)
    VALUES (?, 'prior', '{}', '{}', 'no-change')`).run(taskId);
  db.close();
  const next = await server.request("POST", "/suggestions", { source: "games" });
  assert.equal(next.body.total, 1);
  assert.equal(next.body.duplicates, 1);
  assert.equal((await server.items()).items.length, 0);
});

test("suggestion worker finds a forced win and excludes a proven losing alternative", {
  timeout: 240000
}, async function () {
  async function suggest(before, played) {
    const worker = new Worker(path.join(__dirname, "..", "feedback-suggestion-worker.js"), {
      workerData: { before: before, played: played, model: BestAi.getModel() }
    });
    const [message] = await once(worker, "message");
    assert.equal(message.error, undefined);
    return message.result;
  }
  const position = Game.loadGameState(Game.createGameState(ForcingGames.FORCED_WIN));
  const played = Shared.generateCandidates(position, position.turn, null, true).find(function (action) {
    try {
      Feedback.validateAlternative(position, action, ForcingGames.WINNING_MOVE);
      return true;
    } catch (error) {
      return false;
    }
  });
  assert.ok(played);
  const winning = await suggest(ForcingGames.FORCED_WIN, Feedback.toAction(played));
  assert.ok(winning);
  assert.equal(winning.comparison.alternative.tactics.result, "forced-win");
  assert.equal(winning.comparison.verdict.favors, "preferred");
  const losing = await suggest(LosingGame.ACTIONS.slice(0, -1), LosingGame.ACTIONS.at(-1));
  assert.equal(losing, null);
});

test("reviewed moves are analyzed in the background, and results follow the preferred move", {
  timeout: 240000
}, async function (context) {
  const server = await createServer(context);
  const record = gameRecord("game", null, LosingGame.ACTIONS);
  record.actions[19].annotation = { questionable: true, note: "" };
  await server.request("POST", "/records", { record: record });
  const id = (await server.items()).items[0].id;
  const route = "/feedback/" + id;
  assert.equal((await server.items()).items[0].analysis, null, "unreviewed moves must not reveal an analysis");

  async function waitForAnalysis() {
    const deadline = Date.now() + 100000;
    while (Date.now() < deadline) {
      const detail = (await server.request("GET", route)).body;
      assert.notEqual(detail.item.analysis.status, "failed", detail.analysisError);
      if (detail.item.analysis.status === "done") return detail;
      await new Promise(function (resolve) { setTimeout(resolve, 200); });
    }
    throw new Error("The analysis did not finish");
  }

  await server.request("PUT", route, { assessment: "questionable", alternative: LosingGame.PREFERRED });
  await server.start();
  const first = await waitForAnalysis();
  assert.equal(first.analysis.decision.status, "unavailable", "this game has no recorded decision");
  assert.equal(first.analysis.current.runs.length, 3);
  assert.deepEqual(first.analysis.comparison.verdict, { favors: "neither", basis: "proven" });

  const input = (await server.request("GET", route + "/replay")).body;
  const replay = { status: "reproduced", cause: "ranked-low", rank: 9, rankIfSampled: 9, rootWidth: 4 };
  assert.equal((await server.request("PUT", route + "/replay", { key: "stale", decision: replay })).status, 400);
  assert.equal((await server.request("PUT", route + "/replay", { key: input.key, decision: replay })).status, 200);
  assert.equal((await server.items()).items[0].analysis.cause, "ranked-low");

  const position = Game.loadGameState(Game.createGameState(LosingGame.ACTIONS.slice(0, 19)));
  const other = Shared.generateCandidates(position, "black", null, true).find(function (action) {
    return action.pieceId !== LosingGame.PREFERRED.pieceId && action.pieceId !== LosingGame.ACTIONS[19].pieceId;
  });
  assert.equal((await server.request("PUT", route, { assessment: "questionable", alternative: other })).status, 200);
  const changed = (await server.request("GET", route)).body;
  assert.ok(["waiting", "running"].includes(changed.item.analysis.status), "the old result no longer applies");
  assert.equal(changed.analysis, null);

  await server.request("POST", route + "/reopen");
  assert.equal((await server.items()).items[0].analysis, null);
  assert.equal((await server.request("DELETE", route)).status, 200);
});

test("tuning marks saved before reviews existed keep their decision and can be reviewed", {
  timeout: 60000
}, async function (context) {
  const decision = {
    schemaVersion: 1, model: { hiddenWeights: [[1]] }, thinkingTimeMs: 1500,
    summary: { selection: { neuralRank: 2, inOriginalShortlist: true, tacticalOverride: null } }
  };
  const candidate = { index: 0, gameMoves: [{
    pairIndex: 0, gameIndex: 0, moves: 4, status: "finished",
    gameState: Game.createGameState(PLACEMENTS), decisions: [null, null, null, decision]
  }] };
  const server = await createServer(context, function (database) {
    database.exec(`
      CREATE TABLE tuning_jobs (id TEXT PRIMARY KEY, started_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        status TEXT NOT NULL, options_json TEXT NOT NULL, progress_json TEXT NOT NULL, result_json TEXT, error TEXT);
      CREATE TABLE tuning_candidates (job_id TEXT NOT NULL REFERENCES tuning_jobs(id),
        candidate_index INTEGER NOT NULL, result_json TEXT NOT NULL, PRIMARY KEY (job_id, candidate_index));
      CREATE TABLE tuning_move_annotations (job_id TEXT NOT NULL REFERENCES tuning_jobs(id),
        candidate_index INTEGER NOT NULL, pair_index INTEGER NOT NULL, game_index INTEGER NOT NULL,
        ply INTEGER NOT NULL, actions_json TEXT NOT NULL, note TEXT NOT NULL,
        PRIMARY KEY (job_id, candidate_index, pair_index, game_index, ply));
    `);
    database.prepare("INSERT INTO tuning_jobs VALUES ('run', ?, ?, 'completed', '{}', '{}', NULL, NULL)")
      .run("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z");
    database.prepare("INSERT INTO tuning_candidates VALUES ('run', 0, ?)").run(JSON.stringify(candidate));
    database.prepare("INSERT INTO tuning_move_annotations VALUES ('run', 0, 0, 0, 4, ?, 'Older note')")
      .run(JSON.stringify(PLACEMENTS));
  });
  const exported = gameRecord("exported", {
    mode: "ai-ai", tuning: { id: "run", candidate: 0, pair: 0, game: 0 }
  });
  exported.actions[3].annotation = { questionable: true, note: "Older note" };
  await server.request("POST", "/records", { record: exported });

  const items = (await server.items()).items;
  assert.equal(items.length, 1, "an exported tuning game must not count the decision twice");
  assert.equal(items[0].role, "candidate");
  assert.equal(items[0].reason, "Older note");
  assert.notEqual(items[0].model.key, "unknown");
  const detail = (await server.request("GET", "/feedback/" + items[0].id)).body;
  assert.equal(detail.decision.summary.selection.neuralRank, 2);
  assert.deepEqual(detail.before, PLACEMENTS.slice(0, 3));

  await server.request("PUT", "/feedback/" + items[0].id, { assessment: "unsure" });
  const marks = (await server.request("GET", "/tuning/run/annotations?candidate=0&pair=0&game=0")).body.annotations;
  assert.deepEqual(marks[0].annotation, { assessment: "unsure", note: "" });
  const stored = (await server.request("GET", "/tuning/run/candidates")).body.candidates[0];
  assert.deepEqual(stored, candidate);
  assert.equal((await server.request("POST", "/feedback/" + items[0].id + "/reopen")).body.item.status, "needs-review");
});

test("accepting a tuning suggestion saves one review and updates exported copies", {
  timeout: 60000
}, async function (context) {
  const candidate = { index: 0, gameMoves: [{ pairIndex: 0, gameIndex: 0, moves: 4, status: "finished",
    gameState: Game.createGameState(PLACEMENTS) }] };
  const server = await createServer(context);
  const tuning = { id: "suggestion-run", candidate: 0, pair: 0, game: 0 };
  const exported = gameRecord("suggestion-export", { mode: "ai-ai", tuning: tuning });
  await server.request("POST", "/records", { record: exported });
  const model = (await server.request("GET", "/best-ai-model")).body.model;
  const db = new DatabaseSync(server.databasePath);
  db.prepare("INSERT INTO tuning_jobs VALUES (?, ?, ?, 'completed', '{}', '{}', NULL, NULL)")
    .run(tuning.id, exported.startedAt, exported.startedAt);
  db.prepare("INSERT INTO tuning_candidates VALUES (?, 0, ?)").run(tuning.id, JSON.stringify(candidate));
  db.prepare(`INSERT INTO suggestion_batches
    (id, ai_key, model_json, source, status, games, duplicates, unreadable, created_at)
    VALUES ('tuning-batch', ?, ?, 'tuning', 'complete', 1, 0, 0, ?)`)
    .run(hash([model, BestAi.codeVersion]).slice(0, 16), JSON.stringify(model), exported.startedAt);
  db.prepare(`INSERT INTO suggestion_tasks
    (id, batch_id, source_json, game_json, status, result_json) VALUES ('tuning-move', 'tuning-batch', ?, ?, 'ready', ?)`)
    .run(JSON.stringify({ tuning: tuning, actions: PLACEMENTS }),
      JSON.stringify({ key: "tuning:suggestion-run:0:0:0", type: "tuning", startedAt: exported.startedAt,
        candidate: 0, pair: 0, game: 0 }),
      JSON.stringify({ alternative: LEGAL_ALTERNATIVE,
        comparison: { verdict: { favors: "preferred", basis: "proven" }, alternative: { tactics: {} } } }));
  db.close();
  const accepted = await server.request("POST", "/suggestions/tuning-move/decision",
    { decision: "accept", alternative: LEGAL_ALTERNATIVE });
  assert.equal(accepted.status, 200);
  const marks = (await server.request("GET",
    "/tuning/suggestion-run/annotations?candidate=0&pair=0&game=0")).body.annotations;
  assert.equal(marks.length, 1);
  assert.deepEqual(marks[0].annotation, { questionable: true, note: "" });
  assert.deepEqual((await server.request("GET", "/records/" + exported.id)).body.actions[3].annotation,
    { questionable: true, note: "" });
  assert.equal((await server.items()).items.length, 1);
});

test("stages change at 12 and 24 placed pieces", function () {
  assert.deepEqual([0, 11, 12, 23, 24, 36].map(Feedback.getPhase),
    ["opening", "opening", "midgame", "midgame", "endgame", "endgame"]);
});

test("filters combine and separate missing reasons from custom ones", function () {
  const items = [["Does not hinder opponent", "white"], ["", "white"], ["Older note", "black"]]
    .map(function ([reason, player]) {
      return { assessment: "questionable", reason: reason, player: player, status: "needs-review",
        phase: "opening", game: { key: "g", candidateKey: null }, model: { key: "m" } };
    });
  items.push(Object.assign({}, items[1], { assessment: "good", status: "reviewed" }));
  function count(query) {
    return Feedback.filterItems(items, Feedback.readFilters(new URLSearchParams(query))).length;
  }
  assert.equal(count(""), 4);
  assert.equal(count("reason=none"), 1);
  assert.equal(count("reason=other"), 1);
  assert.equal(count("status=needs-review&player=white"), 2);
});
