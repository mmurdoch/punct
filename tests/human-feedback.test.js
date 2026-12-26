"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");
const Game = require("../game.js");
const Feedback = require("../feedback.js");
const Shared = require("../computer-players/shared.js");
const LosingGame = require("./fixtures/losing-game.js");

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
