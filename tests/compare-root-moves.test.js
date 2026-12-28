"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const Game = require("../game.js");
const AI = require("../computer-players/ai.js");
const Rust = require("../prototypes/rust-forcing/player.js");
const Tournament = require("../tournament.js");
const Tuner = require("../tune-weights.js");
const Experiment = require("../prototypes/rust-forcing/compare-root-moves.js");

test("promoted player ranks all legal root candidates and matches the tested width-8 candidate", function () {
  const position = Game.createInitialState();
  const all = Rust.generateCandidates(position, position.turn, Tournament.createRandom(1), true);
  function decide(extra) {
    let trace;
    let summary;
    const action = Rust.chooseAction(position, position.turn, Object.assign({
      model: AI.getModel(), random: Tournament.createRandom(1), experimentalNodeLimit: 1,
      onTrace: function (value) { trace = value; },
      onDecision: function (value) { summary = value; }
    }, extra));
    assert.ok(Game.validateAction(position, action, position.turn).valid);
    return { trace: trace, summary: summary };
  }
  const baseline = decide({ experimentalRootAll: false, experimentalRootWidth: 4 });
  const promoted = decide({});
  const experimental = decide({ experimentalRootAll: true, experimentalRootWidth: 8 });
  assert.ok(baseline.trace.rootMoves.length <= 700);
  assert.ok(all.length > 700);
  assert.equal(experimental.trace.rootMoves.length, all.length);
  assert.deepEqual(new Set(experimental.trace.rootMoves.map(function (entry) {
    return JSON.stringify(entry.action);
  })), new Set(all.map(JSON.stringify)));
  assert.equal(experimental.trace.shortlist.length, 8);
  assert.deepEqual(promoted, experimental);
  assert.ok(experimental.summary.search.nodes <= 1);
  assert.equal(AI.getSearchParameters().rootWidth, 8);
  assert.equal(AI.getSearchParameters().rootAll, true);
  assert.equal(AI.getSearchParameters().nodeLimit, 1000);
  assert.throws(function () { AI.getSearchParameters({ experimentalRootWidth: 0 }); }, /experimentalRootWidth/);
  assert.throws(function () { Rust.chooseAction(position, position.turn, { experimentalRootAll: "yes" }); },
    /experimentalRootAll/);
});

test("review diagnostics rank a real midgame alternative using full root generation", { timeout: 60000 }, function () {
  const position = Game.loadGameState(Game.createGameState([
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 }
  ]));
  const all = Rust.generateCandidates(position, position.turn, Tournament.createRandom(1), true);
  const alternative = all[all.length - 1];
  const run = Experiment.reviewRun(position, alternative, AI.getModel(), 1, 4);
  assert.equal(run.rankedMoves, all.length);
  assert.ok(run.preferredRank >= 1 && run.preferredRank <= all.length);
  assert.equal(typeof run.preferredInShortlist, "boolean");
  assert.ok(Game.validateAction(position, run.action, position.turn).valid);
  const promoted = Experiment.reviewRun(position, alternative, AI.getModel(), 1, 8);
  let summary;
  const random = Tournament.createRandom(1);
  const action = Rust.chooseAction(position, position.turn, {
    model: AI.getModel(), random: random, onDecision: function (value) { summary = value; }
  });
  assert.deepEqual(action, promoted.action);
  assert.equal(summary.search.completedDepth, promoted.completedDepth);
  assert.equal(summary.search.nodes, promoted.nodes);
});

test("promoted JavaScript reference and Rust player agree on a full-ranking decision", { timeout: 60000 }, function () {
  const state = Game.createInitialState();
  const randomReference = Tournament.createRandom(42);
  const randomRust = Tournament.createRandom(42);
  let referenceSummary, rustSummary;
  const reference = AI.chooseAction(state, state.turn, {
    random: randomReference, experimentalNodeLimit: 1,
    onDecision: function (summary) { referenceSummary = summary; }
  });
  const actual = Rust.chooseAction(state, state.turn, {
    random: randomRust, experimentalNodeLimit: 1, experimentalFastForcingThreats: false,
    onDecision: function (summary) { rustSummary = summary; }
  });
  assert.deepEqual(actual, reference);
  assert.deepEqual(rustSummary, referenceSummary);
  assert.equal(randomRust.getState(), randomReference.getState());
});

test("matches use one model, report both players' timings, depth and paired scores", async function (context) {
  const model = AI.getModel();
  const championId = "connection-neural-normalized-search-4-6-1000-tuning-baseline";
  const challengerId = "connection-neural-normalized-search-4-6-1000-tuning-candidate";
  context.mock.method(globalThis, "fetch", async function () {
    return { ok: true, json: async function () { return { model: model }; } };
  });
  context.mock.method(console, "error", function () {});
  context.mock.method(Tournament, "run", async function (options) {
    assert.deepEqual(options.championOptions, {
      model: model, experimentalRootAll: false, experimentalRootWidth: 4
    });
    assert.deepEqual(options.challengerOptions, {
      model: model, experimentalRootAll: true, experimentalRootWidth: 8, experimentalNodeLimit: 500
    });
    const decisions = [championId, challengerId].map(function (id, index) {
      return { decision: { playerId: id, thinkingTimeMs: 100 + index * 100,
        summary: { search: { completedDepth: index + 2 } } } };
    });
    return {
      championId: championId, challengerId: challengerId, summary: { interrupted: 0 },
      matches: [
        { status: "completed", championColor: "white", winnerId: challengerId, actions: decisions },
        { status: "completed", championColor: "black", winnerId: null, actions: decisions }
      ]
    };
  });
  const result = await Experiment.matches(["8", "1", "42", "500", "http://127.0.0.1:1234"]);
  assert.equal(result.comparison.challengerScore, 0.75);
  assert.equal(result.sequentialComparison.completedPairs, 1);
  assert.equal(result.baseline.meanThinkingMs, 100);
  assert.equal(result.candidate.meanThinkingMs, 200);
  assert.deepEqual(result.candidate.completedDepthCounts, { 3: 2 });
  assert.equal(result.candidateNodes, 500);
  await assert.rejects(Experiment.matches(["0"]), /Width must be/);
  await assert.rejects(Experiment.matches(["4", "0"]), /Pairs must be/);
});

test("the match runner plays both real variants and excludes unfinished pairs", { timeout: 60000 }, async function (context) {
  const runTournament = Tournament.run;
  context.mock.method(globalThis, "fetch", async function () {
    return { ok: true, json: async function () { return { model: AI.getModel() }; } };
  });
  context.mock.method(console, "error", function () {});
  context.mock.method(Tournament, "run", function (options) {
    return runTournament(Object.assign({}, options, { maxPlies: 1 }));
  });
  const report = await Experiment.matches(["8", "1", "3", "1"]);
  assert.equal(report.games.length, 2);
  assert.equal(report.summary.interrupted, 2);
  assert.equal(report.sequentialComparison.excludedPairs, 1);
  assert.equal(report.baseline.decisions, 1);
  assert.equal(report.candidate.decisions, 1);
  assert.equal(report.baseline.timedDecisions, 1);
  assert.equal(report.candidate.timedDecisions, 1);
});

test("parallel games preserve seed order, colours and seeded actions", { timeout: 120000 }, async function () {
  const base = "connection-neural-normalized-search-4-6-1000-tuning-";
  const model = AI.getModel();
  const options = {
    championId: base + "baseline", challengerId: base + "candidate",
    championOptions: { model: model, experimentalRootAll: false, experimentalRootWidth: 4 },
    challengerOptions: { model: model, experimentalRootAll: true,
      experimentalRootWidth: 8, experimentalNodeLimit: 1 },
    pairs: 2, seed: 3, maxPlies: 1, onMatch: function () {}
  };
  const serial = await Experiment.runTournament(options, 1);
  const parallel = await Experiment.runTournament(options, 2);
  function moves(result) {
    return result.matches.map(function (match) {
      return {
        seed: match.seed, championColor: match.championColor, status: match.status,
        actions: match.actions.map(function (action) {
          return { type: action.type, pieceId: action.pieceId, anchor: action.anchor,
            orientation: action.orientation };
        })
      };
    });
  }
  assert.deepEqual(moves(parallel), moves(serial));
  assert.deepEqual(parallel.matches.map(function (match) { return match.seed; }), [3, 3, 4, 4]);
  assert.equal(parallel.summary.interrupted, 4);
});

test("parallel match runner validates workers and rejects incomplete worker results", async function (context) {
  context.mock.method(globalThis, "fetch", async function () {
    return { ok: true, json: async function () { return { model: AI.getModel() }; } };
  });
  context.mock.method(console, "error", function () {});
  context.mock.method(Tuner, "runParallelTournament", async function (options, workers) {
    assert.equal(workers, 2);
    assert.equal(options.reportMoves, false);
    return { cancelled: false, matches: [] };
  });
  await assert.rejects(Experiment.matches(["8", "1", "3", "1000", "http://127.0.0.1:4173", "2"]),
    /did not return every game/);
  await assert.rejects(Experiment.matches(["8", "1", "3", "1000", "http://127.0.0.1:4173", "0"]),
    /Workers must be/);
});

test("parallel match reports retain paired results and worker timing", { timeout: 60000 }, async function (context) {
  const runParallel = Tuner.runParallelTournament;
  context.mock.method(globalThis, "fetch", async function () {
    return { ok: true, json: async function () { return { model: AI.getModel() }; } };
  });
  context.mock.method(console, "error", function () {});
  context.mock.method(Tuner, "runParallelTournament", function (options, workers) {
    return runParallel(Object.assign({}, options, { maxPlies: 1 }), workers);
  });
  const report = await Experiment.matches(["8", "1", "3", "1", "http://127.0.0.1:4173", "2"]);
  assert.equal(report.workers, 2);
  assert.ok(report.wallTimeMs > 0);
  assert.equal(report.games.length, 2);
  assert.equal(report.summary.interrupted, 2);
  assert.equal(report.sequentialComparison.excludedPairs, 1);
  assert.equal(report.baseline.decisions, 1);
  assert.equal(report.candidate.decisions, 1);
});

test("review report handles interchangeable pieces and tactical shortcuts", async function (context) {
  const before = [];
  const preferred = { type: "place", pieceId: "W-line-middle-1", anchor: { q: 4, r: 0 }, orientation: 0 };
  const equivalent = Object.assign({}, preferred, { pieceId: "W-line-middle-0" });
  const item = { id: "review", status: "reviewed", hasAlternative: true, game: { key: "game" }, ply: 1 };
  context.mock.method(globalThis, "fetch", async function (url) {
    const data = url.endsWith("/api/best-ai-model") ? { model: AI.getModel() } :
      url.endsWith("/api/feedback") ? { items: [item] } :
        { item: item, before: before, alternative: preferred };
    return { ok: true, json: async function () { return data; } };
  });
  context.mock.method(console, "error", function () {});
  context.mock.method(Rust, "chooseAction", function (position, player, options) {
    const shortcut = options.experimentalRootWidth === 10;
    options.onDecision({ reason: shortcut ? "forced-win" : "search",
      selection: { tacticalOverride: shortcut ? "forced-win" : null },
      search: { completedDepth: shortcut ? 0 : 2, nodes: 1 } });
    options.onTrace({ rootMoves: shortcut ? [] : [{ action: equivalent }],
      shortlist: shortcut ? [] : [equivalent] });
    return equivalent;
  });
  const report = await Experiment.reviews(["1", "http://127.0.0.1:1234"]);
  assert.equal(report.reviews.length, 1);
  assert.equal(report.summary[0].preferredInShortlist, 1);
  assert.equal(report.summary[3].rankingReached, 0);
  assert.equal(report.reviews[0].runs[3].preferredRank, null);
  assert.equal(report.reviews[0].runs[3].preferredInShortlist, null);
  assert.equal(report.summary[3].chosePreferred, 1);
});
