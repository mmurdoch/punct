"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const test = require("node:test");
const Game = require("../game.js");
const Neural = require("../computer-players/neural.js");
const BestAi = require("../computer-players/ai.js");
const { hash } = require("../feedback-store.js");
const Training = require("../train-preferences.js");

const FIRST = { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 };
const SECOND_FIRST = { type: "place", pieceId: "W-line-middle-0", anchor: { q: 0, r: 5 }, orientation: 0 };
const THIRD_FIRST = { type: "place", pieceId: "W-line-middle-0", anchor: { q: 4, r: 2 }, orientation: 0 };
const PLAYED = { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 };
const ALTERNATIVE = { type: "place", pieceId: "B-triangle-0", anchor: { q: 4, r: -6 }, orientation: 0 };

function input(id, before, preferred, dispreferred) {
  return {
    id: id, game: { key: "game:" + id }, before: before,
    preferred: preferred, dispreferred: dispreferred, kind: "preferred-alternative", tactic: "unknown"
  };
}

test("deduplicates equivalent positions and excludes conflicts and proven losses", function () {
  const first = input("a", [FIRST], ALTERNATIVE, PLAYED);
  const duplicate = input("b", [FIRST], ALTERNATIVE, PLAYED);
  const second = input("c", [SECOND_FIRST], ALTERNATIVE, PLAYED);
  const lost = Object.assign(input("d", [SECOND_FIRST], ALTERNATIVE, PLAYED), { tactic: "forced-loss" });
  const unavailable = Object.assign(input("e", [SECOND_FIRST], ALTERNATIVE, PLAYED),
    { unavailable: "analysis uses an earlier Best AI" });
  const prepared = Training.prepareExamples([first, duplicate, second, lost, unavailable]);
  assert.deepEqual(prepared.examples.map(function (entry) { return entry.id; }), ["a", "c"]);
  assert.deepEqual(prepared.exclusions.map(function (entry) { return entry.id; }), ["d", "e", "b"]);
  assert.match(prepared.exclusions[0].reason, /proven to lose/);
  assert.match(prepared.exclusions[2].reason, /duplicate/);

  const conflict = input("f", [FIRST], PLAYED, ALTERNATIVE);
  const conflicting = Training.prepareExamples([first, conflict, second]);
  assert.deepEqual(conflicting.examples.map(function (entry) { return entry.id; }), ["c"]);
  assert.equal(conflicting.exclusions.length, 2);
  assert.ok(conflicting.exclusions.every(function (entry) { return /different preference pairs/.test(entry.reason); }));
});

test("splits entire games deterministically without leaking positions", function () {
  const entries = ["a", "a", "b", "c", "d"].map(function (game, index) {
    return { id: String(index), game: { key: game }, positionKey: String(index) };
  });
  const split = Training.splitExamples(entries, 1);
  assert.deepEqual(split, Training.splitExamples(entries, 1));
  assert.equal(new Set(split.filter(function (item) { return item.game.key === "a"; })
    .map(function (item) { return item.split; })).size, 1);
  assert.ok(split.some(function (item) { return item.split === "training"; }));
  assert.ok(split.some(function (item) { return item.split === "held-out"; }));
  assert.throws(function () { Training.splitExamples(entries.slice(0, 2), 1); }, /two distinct/);
});

test("training changes only the candidate and never learns from held-out examples", function () {
  const names = Neural.getInputNames();
  function features(value) {
    return Object.fromEntries(names.map(function (name, index) { return [name, index === 0 ? value : 0]; }));
  }
  const model = {
    hiddenWeights: [names.map(function (_, index) { return index === 0 ? 1 : 0; })],
    hiddenBiases: [0], outputWeights: [-0.1], outputBias: 0
  };
  const settings = { epochs: 100, learningRate: 1, temperature: 1 };
  const examples = [
    { split: "training", preferredFeatures: features(1), dispreferredFeatures: features(0) },
    { split: "held-out", preferredFeatures: features(1), dispreferredFeatures: features(0) }
  ];
  const result = Training.train(examples, model, settings);
  assert.equal(model.outputWeights[0], -0.1);
  assert.equal(result.baseline.training.correct, 0);
  assert.equal(result.candidateMetrics.training.correct, 1);
  assert.equal(result.candidateMetrics.heldOut.correct, 1);
  const changedHeldOut = [examples[0], Object.assign({}, examples[1], {
    preferredFeatures: features(0), dispreferredFeatures: features(1)
  })];
  assert.deepEqual(Training.train(changedHeldOut, model, settings).candidate, result.candidate);
});

test("reads a database without changing it and reproduces the saved experiment", function (context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "punct-preference-training-"));
  context.after(function () { fs.rmSync(directory, { recursive: true, force: true }); });
  const databasePath = path.join(directory, "feedback.sqlite");
  const database = new DatabaseSync(databasePath);
  database.exec(`
    CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE game_records (record_json TEXT);
    CREATE TABLE tuning_jobs (id TEXT, started_at TEXT);
    CREATE TABLE tuning_move_annotations (job_id TEXT);
    CREATE TABLE move_reviews (id TEXT PRIMARY KEY, assessment TEXT, status TEXT, alternative_json TEXT,
      explanation TEXT, snapshot_json TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE move_analyses (id TEXT PRIMARY KEY, input_key TEXT, ai_key TEXT, result_json TEXT,
      error TEXT, updated_at TEXT);
    CREATE TABLE suggestion_batches (id TEXT PRIMARY KEY, ai_key TEXT);
    CREATE TABLE suggestion_tasks (id TEXT PRIMARY KEY, batch_id TEXT, status TEXT, source_json TEXT,
      game_json TEXT, preference_json TEXT, result_json TEXT);
  `);
  const baseline = BestAi.getModel();
  const aiKey = hash([baseline, BestAi.codeVersion]).slice(0, 16);
  database.prepare("INSERT INTO app_settings VALUES (?, ?)").run("best_ai_model", JSON.stringify(baseline));
  function addReview(id, first, stale) {
    const actions = [first, PLAYED];
    const record = {
      id: id, startedAt: "2026-01-01", mode: "human-ai",
      actions: actions.map(function (action, index) {
        return Object.assign({}, action, { controller: index ? "computer" : "human",
          annotation: index ? { questionable: true } : null });
      })
    };
    const game = { key: "game:" + id, type: "game" };
    const reviewId = hash([["game", id], 2, actions]).slice(0, 32);
    database.prepare("INSERT INTO game_records VALUES (?)").run(JSON.stringify(record));
    database.prepare("INSERT INTO move_reviews VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(reviewId, "questionable", "reviewed", JSON.stringify(ALTERNATIVE), "",
        JSON.stringify({ actions: actions, game: game }), "2026-01-01", "2026-01-01");
    database.prepare("INSERT INTO move_analyses VALUES (?, ?, ?, ?, ?, ?)")
      .run(reviewId, hash([actions, ALTERNATIVE]).slice(0, 16), stale ? "old" : aiKey,
        JSON.stringify({ comparison: { alternative: { tactics: { result: "unknown" } } } }), null, "2026-01-01");
  }
  addReview("first", FIRST, false);
  addReview("second", SECOND_FIRST, false);
  addReview("duplicate", FIRST, false);
  addReview("stale", SECOND_FIRST, true);
  database.prepare("INSERT INTO suggestion_batches VALUES (?, ?)").run("batch", aiKey);
  function addOriginal(id, tactic) {
    const actions = [THIRD_FIRST, PLAYED];
    database.prepare("INSERT INTO suggestion_tasks VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, "batch", "preferred-original", JSON.stringify({ actions: actions }),
        JSON.stringify({ key: "game:" + id }), JSON.stringify({ alternative: ALTERNATIVE }),
        JSON.stringify({ comparison: { played: { tactics: { result: tactic } } } }));
  }
  addOriginal("original", "unknown");
  addOriginal("losing-original", "forced-loss");
  database.close();

  const reportPath = path.join(directory, "report.json");
  const report = Training.run({ database: databasePath, output: reportPath });
  assert.equal(report.snapshot.inputCount, 6);
  assert.equal(report.snapshot.examples.length, 3);
  assert.ok(report.snapshot.exclusions.some(function (entry) { return /earlier Best AI/.test(entry.reason); }));
  assert.ok(report.snapshot.exclusions.some(function (entry) { return /duplicate/.test(entry.reason); }));
  assert.ok(report.snapshot.exclusions.some(function (entry) {
    return entry.id === "losing-original" && /proven to lose/.test(entry.reason);
  }));
  assert.ok(report.snapshot.examples.some(function (entry) { return entry.kind === "preferred-original"; }));
  assert.throws(function () { Training.run({ database: databasePath, output: reportPath }); }, /EEXIST/);
  const repeated = Training.run({ snapshot: reportPath, output: path.join(directory, "repeated.json") });
  assert.deepEqual(repeated.candidateModel, report.candidateModel);
  assert.deepEqual(repeated.candidateMetrics, report.candidateMetrics);
  const reopened = new DatabaseSync(databasePath, { readOnly: true });
  assert.deepEqual(JSON.parse(reopened.prepare("SELECT value FROM app_settings WHERE key = ?")
    .get("best_ai_model").value), baseline);
  reopened.close();
});
