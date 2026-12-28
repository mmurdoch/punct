"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const Analysis = require("../decision-analysis.js");
const Feedback = require("../feedback.js");
const Game = require("../game.js");
const Search = require("../computer-players/neural-search.js");
const Shared = require("../computer-players/shared.js");
const Tournament = require("../tournament.js");
const Rust = require("../prototypes/rust-forcing/player.js");
const LosingGame = require("./fixtures/losing-game.js");

const MODEL = require("../computer-players/ai.js").getModel();
const BEFORE = [
  { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
  { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 }
];
const SETTINGS = { rootWidth: 2, searchWidth: 1, searchDepth: 2, nodeLimit: 10 };

function recordDecision(settings) {
  const position = Game.loadGameState(Game.createGameState(BEFORE));
  const random = Tournament.createRandom(42);
  let summary = null;
  let trace = null;
  const action = Search.chooseAction(position, "white", Object.assign({}, settings, {
    model: MODEL, random: random, onDecision: function (value) { summary = value; },
    onTrace: function (value) { trace = value; }
  }));
  return {
    position: position, played: Feedback.toAction(action), trace: trace,
    decision: JSON.parse(JSON.stringify({
      playerId: Search.id, model: MODEL, searchParameters: settings, summary: summary,
      random: { algorithm: "mulberry32", before: 42, after: random.getState() }
    }))
  };
}

test("tracing a decision leaves its choice, random state and summary unchanged", function () {
  const traced = recordDecision(SETTINGS);
  const random = Tournament.createRandom(42);
  let summary = null;
  const action = Search.chooseAction(traced.position, "white", Object.assign({}, SETTINGS, {
    model: MODEL, random: random, onDecision: function (value) { summary = value; }
  }));
  assert.deepEqual(Feedback.toAction(action), traced.played);
  assert.equal(random.getState(), traced.decision.random.after);
  assert.deepEqual(summary, traced.decision.summary);
});

test("a replay finds where the preferred move dropped out", function () {
  const recorded = recordDecision(SETTINGS);
  const result = function (action) {
    return Feedback.describePosition(Feedback.resultOf(recorded.position, action));
  };
  const sampled = new Set(recorded.trace.rootMoves.map(function (move) { return result(move.action); }));
  const played = result(recorded.played);
  const unsampled = Shared.generateCandidates(recorded.position, "white", null, true).find(function (action) {
    return !sampled.has(result(action));
  });
  const replay = function (alternative) {
    return Analysis.replayDecision({
      before: BEFORE, played: recorded.played, alternative: Feedback.toAction(alternative), decision: recorded.decision
    });
  };
  const searched = recorded.trace.rootMoves.slice(0, 2).map(function (move) { return move.action; })
    .find(function (action) { return result(action) !== played; });
  assert.equal(replay(searched).cause, "search-rejected");

  const low = recorded.trace.rootMoves[300];
  const ranked = replay(low.action);
  assert.equal(ranked.cause, "ranked-low");
  assert.ok(ranked.rank > 2 && ranked.rank <= 301);
  const otherPiece = Object.assign({}, low.action, { pieceId: low.action.pieceId.replace(/0$/, "1") });
  assert.equal(replay(otherPiece).rank, ranked.rank, "an interchangeable piece makes the same move");

  const missed = replay(unsampled);
  assert.equal(missed.cause, "not-sampled");
  assert.equal(missed.rank, null);
  assert.ok(missed.rankIfSampled >= 1 && missed.legal > missed.sampleSize);
});

test("a decision that can't be repeated exactly gives no cause", function () {
  const recorded = recordDecision(SETTINGS);
  const input = { before: BEFORE, played: recorded.played, alternative: BEFORE[0], decision: recorded.decision };
  const changed = structuredClone(recorded.decision);
  changed.random.after += 1;
  assert.deepEqual(Object.keys(Analysis.replayDecision(Object.assign({}, input, { decision: changed }))),
    ["status", "reason"]);
  assert.equal(Analysis.replayDecision(Object.assign({}, input, { decision: changed })).status, "not-reproduced");
  assert.equal(Analysis.replayDecision(Object.assign({}, input, { decision: null })).status, "unavailable");
});

test("replays both sampled version 6 and promoted full-ranking version 7 decisions", { timeout: 60000 }, function () {
  const BestAi = require("../computer-players/ai.js");
  const position = Game.loadGameState(Game.createGameState(BEFORE));
  for (const [version, options] of [
    ["best-ai-implementation-6", { experimentalRootAll: false, experimentalRootWidth: 4 }],
    [BestAi.codeVersion, {}]
  ]) {
    const random = Tournament.createRandom(42);
    let summary;
    const action = Rust.chooseAction(position, position.turn, Object.assign({}, options, {
      model: MODEL, random: random, onDecision: function (value) { summary = value; }
    }));
    const settings = BestAi.getSearchParameters(options);
    if (version === "best-ai-implementation-6") delete settings.rootAll;
    const replay = Analysis.replayDecision({
      before: BEFORE, played: Feedback.toAction(action),
      decision: {
        playerId: BestAi.id, aiCodeVersion: version, model: MODEL, searchParameters: settings,
        summary: summary, random: { before: 42, after: random.getState() }
      }
    });
    assert.equal(replay.status, "reproduced");
    assert.equal(replay.rootWidth, version === "best-ai-implementation-6" ? 4 : 8);
    assert.equal(replay.sampleSize === replay.legal, version !== "best-ai-implementation-6");
  }
});

test("current AI analysis uses the promoted Rust player", function (context) {
  let calls = 0;
  context.mock.method(Rust, "chooseAction", function (position, player, options) {
    calls += 1;
    options.onTrace({ rootMoves: [] });
    return Shared.generateCandidates(position, player, null, true)[0];
  });
  const played = Shared.generateCandidates(
    Game.loadGameState(Game.createGameState(BEFORE)), "white", null, true
  )[0];
  const result = Analysis.askCurrentAi({ before: BEFORE, played: played, model: MODEL });
  assert.equal(calls, 3);
  assert.equal(result.runs.length, 3);
});

test("a losing move is reported with the reply that wins", function () {
  const position = Game.loadGameState(Game.createGameState(LosingGame.ACTIONS.slice(0, 19)));
  [LosingGame.ACTIONS[19], LosingGame.PREFERRED].forEach(function (action) {
    const tactics = Analysis.checkTactics(position, action);
    assert.equal(tactics.result, "loses");
    assert.equal(Feedback.resultOf(Feedback.resultOf(position, action), tactics.reply).winner, "white");
  });
});

test("verdicts prefer proof, then the widest search, then scores that agree", function () {
  function move(result, scores) { return { tactics: { result: result }, scores: scores || [0, 0, 0] }; }
  function judge(played, alternative) {
    const verdict = Analysis.judge(played, alternative);
    return verdict.favors + "/" + verdict.basis;
  }
  assert.equal(judge(move("unknown", [500, 500, 500]), move("forced-win", [-500, -500, -500])), "preferred/proven");
  assert.equal(judge(move("unknown"), move("loses")), "played/proven");
  assert.equal(judge(move("loses"), move("loses")), "neither/proven");
  assert.equal(judge(move("unknown", [50, 50, -99996]), move("unknown", [-50, -50, -50])), "preferred/search");
  assert.equal(judge(move("unknown", [50, -99996, 50]), move("unknown", [0, 0, 0])), "neither/evaluation");
  assert.equal(judge(move("unknown", [0, 0, 0]), move("unknown", [20, 30, 40])), "preferred/evaluation");
  assert.equal(judge(move("unknown", [0, 0, 0]), move("unknown", [90, 90, -1])), "neither/evaluation");
  assert.equal(judge(move("unknown", [0, 0, 0]), move("unknown", [-5, -5, -5])), "neither/evaluation");
});
