"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const AI = require("../computer-players/ai.js");
const Game = require("../game.js");
const { hash } = require("../feedback-store.js");
const Training = require("../train-preferences.js");
const Validation = require("../validate-preferences.js");
const Rust = require("../prototypes/rust-forcing/player.js");
const Tournament = require("../tournament.js");
const Tuner = require("../tune-weights.js");
const TacticalGame = require("./fixtures/tactical-game.js");
const ForcingGames = require("./fixtures/forcing-games.js");

const BASELINE = AI.id + "-tuning-baseline";
const CANDIDATE = AI.id + "-tuning-candidate";
const FIRST = { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 };
const SECOND = { type: "place", pieceId: "W-line-middle-0", anchor: { q: 0, r: 5 }, orientation: 0 };
const PLAYED = { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 };
const PREFERRED = { type: "place", pieceId: "B-triangle-0", anchor: { q: 4, r: -6 }, orientation: 0 };

function fixture(directory) {
  const model = AI.getModel();
  const inputs = [FIRST, SECOND].map(function (first, index) {
    return { id: String(index), game: { key: "game:" + index }, before: [first],
      preferred: PREFERRED, dispreferred: PLAYED, tactic: "unknown", kind: "preferred-alternative" };
  });
  const examples = Training.prepareExamples(inputs).examples.map(function (entry, index) {
    return Object.assign({}, entry, { split: index ? "held-out" : "training" });
  });
  const report = { snapshot: { schemaVersion: 1, aiCodeVersion: AI.codeVersion,
    aiKey: hash([model, AI.codeVersion]).slice(0, 16), baselineModel: model, examples: examples },
  candidateModel: JSON.parse(JSON.stringify(model)) };
  report.candidateModel.outputWeights[0] += 0.1;
  const filename = path.join(directory, "experiment.json");
  fs.writeFileSync(filename, JSON.stringify(report));
  return { filename: filename, report: report };
}

function game(seed, color, status, winner) {
  return { seed: seed, championColor: color, status: status, interruptedReason: status === "completed" ? null : "ply-limit",
    winnerId: winner, winnerColor: null, plies: 2, durationMs: 200,
    times: { baseline: [10], candidate: [20] } };
}

test("validates snapshot identities and prevents duplicated or cross-split positions", function (context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "punct-validation-input-"));
  context.after(function () { fs.rmSync(directory, { recursive: true, force: true }); });
  const data = fixture(directory);
  const loaded = Validation.loadExperiment(data.filename);
  assert.equal(loaded.snapshot.examples.length, 2);
  data.report.snapshot.examples[1].game.key = data.report.snapshot.examples[0].game.key;
  fs.writeFileSync(data.filename, JSON.stringify(data.report));
  assert.throws(function () { Validation.loadExperiment(data.filename); }, /both splits/);
  data.report.snapshot.examples[1].game.key = "another";
  data.report.snapshot.examples[1].positionKey = data.report.snapshot.examples[0].positionKey;
  fs.writeFileSync(data.filename, JSON.stringify(data.report));
  assert.throws(function () { Validation.loadExperiment(data.filename); }, /inconsistent or duplicate/);
  data.report.snapshot.aiKey = "wrong";
  fs.writeFileSync(data.filename, JSON.stringify(data.report));
  assert.throws(function () { Validation.loadExperiment(data.filename); }, /AI key/);
});

test("held-out comparison recognizes equivalent interchangeable moves", function (context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "punct-validation-review-"));
  context.after(function () { fs.rmSync(directory, { recursive: true, force: true }); });
  const example = fixture(directory).report.snapshot.examples[1];
  context.mock.method(Rust, "chooseAction", function (position, player, options) {
    assert.equal(player, position.turn);
    assert.ok(options.model);
    return Object.assign({}, PREFERRED, { pieceId: "B-triangle-1" });
  });
  const result = Validation.reviewResult(example, AI.getModel(), 2);
  assert.equal(result.choice, "preferred");
  assert.ok(result.thinkingMs >= 0);
});

test("tactical checks assess the selected move, not just the available threat", function (context) {
  let action = TacticalGame.ACTIONS[21];
  let threatened = false;
  context.mock.method(Rust, "chooseAction", function () { return action; });
  context.mock.method(Rust, "findImmediateWinningAction", function (position, player) {
    assert.equal(player, position.turn);
    return threatened ? { type: "win" } : null;
  });
  context.mock.method(Rust, "hasUnavoidableImmediateWin", function (position, player) {
    assert.notEqual(player, position.turn);
    return !threatened;
  });
  const defense = { id: "immediate-defense", before: TacticalGame.ACTIONS.slice(0, 21) };
  assert.equal(Validation.tacticalResult(defense, AI.getModel(), 1).passed, true);
  threatened = true;
  assert.equal(Validation.tacticalResult(defense, AI.getModel(), 1).passed, false);
  action = ForcingGames.WINNING_MOVE;
  const forced = { id: "forced-win", before: ForcingGames.FORCED_WIN };
  assert.equal(Validation.tacticalResult(forced, AI.getModel(), 1).passed, false);
  threatened = false;
  assert.equal(Validation.tacticalResult(forced, AI.getModel(), 1).passed, true);
});

test("paired results exclude incomplete games and report times and wins correctly", function () {
  const pairs = [
    [game(1, "white", "completed", CANDIDATE), game(1, "black", "completed", BASELINE)],
    [game(2, "white", "completed", CANDIDATE), game(2, "black", "completed", CANDIDATE)]
  ];
  pairs.forEach(function (pair, index) { Validation.validatePair(pair, index + 1); });
  const summary = Validation.matchSummary(pairs);
  assert.equal(summary.games.challengerWins, 3);
  assert.equal(summary.games.championWins, 1);
  assert.equal(summary.sequential.completedPairs, 2);
  assert.equal(summary.sequential.challengerScore, 0.75);
  assert.equal(summary.thinkingTime.baseline.meanMs, 10);
  assert.equal(summary.thinkingTime.candidate.meanMs, 20);
  pairs.push([game(3, "white", "interrupted", null), game(3, "black", "completed", null)]);
  const incomplete = Validation.matchSummary(pairs);
  assert.equal(incomplete.sequential.excludedPairs, 1);
  assert.match(incomplete.assessment, /incomplete pairs/);
  assert.throws(function () { Validation.validatePair(pairs[0], 99); }, /inconsistent/);
});

test("uses identical search settings, random pair seeds, and extends the same sequence", async function (context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "punct-validation-pairs-"));
  context.after(function () { fs.rmSync(directory, { recursive: true, force: true }); });
  const source = fixture(directory);
  const experiment = Validation.loadExperiment(source.filename);
  const calls = [];
  context.mock.method(console, "error", function () {});
  context.mock.method(Tuner, "runParallelTournament", async function (options, workers) {
    assert.equal(workers, 1);
    assert.deepEqual(Object.keys(options.championOptions), ["model"]);
    assert.deepEqual(Object.keys(options.challengerOptions), ["model"]);
    assert.deepEqual(options.championOptions.model, experiment.baseline);
    assert.deepEqual(options.challengerOptions.model, experiment.candidate);
    calls.push(options.seed);
    function match(color) {
      return { seed: options.seed, championColor: color, status: "completed", interruptedReason: null,
        winnerId: null, winnerColor: null, plies: 2, durationMs: 100,
        actions: [BASELINE, CANDIDATE].map(function (playerId) {
          return { decision: { playerId: playerId, thinkingTimeMs: 10 } };
        }) };
    }
    return { cancelled: false, matches: [match("white"), match("black")] };
  });
  const opts = { seed: 9, pairs: 2, workers: 2, maxPlies: 200 };
  const first = await Validation.playPairs(experiment, opts, []);
  assert.deepEqual(first.map(function (pair) { return pair[0].seed; }), Tournament.createPairSeeds(9, 2));
  const extended = await Validation.playPairs(experiment, Object.assign({}, opts, { pairs: 3 }), first);
  assert.deepEqual(extended.map(function (pair) { return pair[0].seed; }), Tournament.createPairSeeds(9, 3));
  assert.equal(calls.length, 3);
});

test("resumes only a compatible saved match report", async function (context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "punct-validation-resume-"));
  context.after(function () { fs.rmSync(directory, { recursive: true, force: true }); });
  context.mock.method(console, "error", function () {});
  const source = fixture(directory);
  context.mock.method(Tuner, "runParallelTournament", async function (options) {
    function match(color) {
      return { seed: options.seed, championColor: color, status: "completed", interruptedReason: null,
        winnerId: null, winnerColor: null, plies: 2, durationMs: 100,
        actions: [BASELINE, CANDIDATE].map(function (playerId) {
          return { decision: { playerId: playerId, thinkingTimeMs: 10 } };
        }) };
    }
    return { cancelled: false, matches: [match("white"), match("black")] };
  });
  const firstPath = path.join(directory, "first.json");
  const first = await Validation.run({ mode: "matches", experiment: source.filename,
    output: firstPath, seed: 3, pairs: 1, workers: 1 });
  const extended = await Validation.run({ mode: "matches", experiment: source.filename,
    output: path.join(directory, "second.json"), previous: firstPath, pairs: 3, workers: 2 });
  assert.equal(extended.seed, 3);
  assert.deepEqual(extended.pairs[0], first.pairs[0]);
  assert.deepEqual(extended.pairs.map(function (pair) { return pair[0].seed; }),
    Tournament.createPairSeeds(3, 3));
  assert.equal(extended.summary.sequential.completedPairs, 3);
  await assert.rejects(Validation.run({ mode: "matches", experiment: source.filename,
    output: path.join(directory, "wrong.json"), previous: firstPath, seed: 4, pairs: 2 }),
  /Seed does not match/);
  source.report.candidateModel.outputWeights[0] += 1;
  fs.writeFileSync(source.filename, JSON.stringify(source.report));
  await assert.rejects(Validation.run({ mode: "matches", experiment: source.filename,
    output: path.join(directory, "wrong-model.json"), previous: firstPath, pairs: 2 }),
  /incompatible/);
});

test("real worker smoke test keeps incomplete games out of the comparison", { timeout: 120000 }, async function (context) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "punct-validation-worker-"));
  context.after(function () { fs.rmSync(directory, { recursive: true, force: true }); });
  context.mock.method(console, "error", function () {});
  const source = fixture(directory);
  const output = path.join(directory, "result.json");
  const result = await Validation.run({ mode: "matches", experiment: source.filename,
    output: output, seed: 3, pairs: 1, workers: 1, maxPlies: 1 });
  assert.equal(result.pairs.length, 1);
  assert.equal(result.summary.sequential.completedPairs, 0);
  assert.equal(result.summary.sequential.excludedPairs, 1);
  assert.match(result.summary.assessment, /incomplete pairs/);
  assert.equal(result.summary.thinkingTime.baseline.decisions, 1);
  assert.equal(result.summary.thinkingTime.candidate.decisions, 1);
  assert.ok(fs.existsSync(output));
  await assert.rejects(Validation.run({ mode: "matches", experiment: source.filename,
    output: output, seed: 3, pairs: 1, workers: 1, maxPlies: 1 }), /already exists/);
});
