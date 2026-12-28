"use strict";

const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const Game = require("../../game.js");
const Shared = require("../../computer-players/shared.js");
const AI = require("../../computer-players/ai.js");
const Neural = require("../../computer-players/neural.js");
const Search = require("../../computer-players/neural-search.js");
const Tournament = require("../../tournament.js");
const Fixtures = require("../../tests/fixtures/forcing-games.js");
const Native = require("./index.js");
const Rust = require("./player.js");

function position(actions) {
  return Game.loadGameState(Game.createGameState(actions));
}

function compareRankings(state, perspective, seed) {
  const first = Tournament.createRandom(seed);
  const second = Tournament.createRandom(seed);
  const reference = Shared.rankActions(state, state.turn, perspective, null, first, true);
  const actual = Rust.rankActions(state, state.turn, perspective, null, second, true);
  assert.equal(actual.length, reference.length);
  for (let index = 0; index < reference.length; index += 1) {
    for (const field of ["action", "score", "features", "unfinished"]) {
      assert.deepEqual(actual[index][field], reference[index][field], field + " at " + index);
    }
    if (index % 97 === 0) assert.deepEqual(actual[index].state, reference[index].state);
  }
  assert.equal(second.getState(), first.getState());
}

function compareDecision(state, referenceRandom, rustRandom, options, captureTrace, rustFirst) {
  let referenceSummary, rustSummary, referenceTrace, rustTrace;
  const original = JSON.stringify(state);
  const referenceOptions = Object.assign({}, options, {
    random: referenceRandom, onDecision: function (summary) { referenceSummary = summary; }
  });
  if (captureTrace) referenceOptions.onTrace = function (trace) { referenceTrace = trace; };
  const rustOptions = Object.assign({}, options, {
    random: rustRandom, experimentalFastForcingThreats: false,
    onDecision: function (summary) { rustSummary = summary; }
  });
  if (captureTrace) rustOptions.onTrace = function (trace) { rustTrace = trace; };
  let reference, actual, referenceMs, rustMs;
  function runReference() {
    const start = performance.now();
    reference = AI.chooseAction(state, state.turn, referenceOptions);
    referenceMs = performance.now() - start;
    assert.equal(JSON.stringify(state), original, "reference mutated the position");
  }
  function runRust() {
    const start = performance.now();
    actual = Rust.chooseAction(state, state.turn, rustOptions);
    rustMs = performance.now() - start;
    assert.equal(JSON.stringify(state), original, "prototype mutated the position");
  }
  if (rustFirst) { runRust(); runReference(); }
  else { runReference(); runRust(); }
  assert.deepEqual(actual, reference, "selected action");
  assert.deepEqual(rustSummary, referenceSummary, "decision summary");
  assert.deepEqual(rustTrace, referenceTrace, "search trace");
  assert.equal(rustRandom.getState(), referenceRandom.getState(), "random state");
  if (actual) assert.equal(Game.validateAction(state, actual, state.turn).valid, true);
  return { action: actual, referenceMs: referenceMs, rustMs: rustMs, reason: rustSummary.reason };
}

function benchmark() {
  const positions = [
    ["opening", position([])],
    ["middle", position(Fixtures.RACE.slice(0, 10))]
  ];
  positions.forEach(function ([name, state]) {
    const referenceTimes = [], rustTimes = [];
    for (let run = 0; run < 6; run += 1) {
      const result = compareDecision(state, Tournament.createRandom(123), Tournament.createRandom(123),
        {}, false, run % 2 !== 0);
      if (run) {
        referenceTimes.push(result.referenceMs);
        rustTimes.push(result.rustMs);
      }
    }
    referenceTimes.sort(function (a, b) { return a - b; });
    rustTimes.sort(function (a, b) { return a - b; });
    console.log(name + " median of five: reference " + Math.round(referenceTimes[2]) +
      " ms; prototype " + Math.round(rustTimes[2]) + " ms; speedup " +
      (referenceTimes[2] / rustTimes[2]).toFixed(2) + "x");
  });
}

function compareSearchBudgets(state) {
  const actions = Shared.generateCandidates(state, state.turn, null, true);
  const selected = [actions[0], actions[Math.floor(actions.length / 2)]];
  for (const limit of [1, 8, 24]) {
    const parameters = Object.assign({}, AI.getSearchParameters({}), { nodeLimit: limit });
    const first = Tournament.createRandom(124);
    const second = Tournament.createRandom(124);
    const model = AI.getModel();
    const options = Object.assign({}, parameters, { model: model });
    const reference = Search.compareActions(state, state.turn, selected,
      Object.assign({}, options, { random: first }));
    const backendOptions = { model: model, random: second };
    const backend = Rust.createSearchBackend(state, state.turn, backendOptions, parameters);
    let actual;
    try {
      actual = Search.compareActions(state, state.turn, selected,
        Object.assign({}, options, backendOptions, { prototypeSearchBackend: backend }));
    } finally {
      backend.release();
    }
    assert.deepEqual(actual, reference, "search results at node limit " + limit);
    assert.equal(second.getState(), first.getState(), "search random state at node limit " + limit);

    const rootParameters = Object.assign({}, parameters, {
      checkImmediateWins: false, checkImmediateDefenses: false, checkForcingThreats: false
    });
    delete rootParameters.forcedWinLimit;
    const referenceRandom = Tournament.createRandom(427);
    const rustRandom = Tournament.createRandom(427);
    let referenceSummary, rustSummary, referenceTrace, rustTrace;
    const referenceAction = Search.chooseAction(state, state.turn, Object.assign({}, rootParameters, {
      model: model, random: referenceRandom, onDecision: function (value) { referenceSummary = value; },
      onTrace: function (value) { referenceTrace = value; }
    }));
    const rootOptions = { model: model, random: rustRandom };
    const rootBackend = Rust.createSearchBackend(state, state.turn, rootOptions, rootParameters);
    let rustAction;
    try {
      rustAction = Search.chooseAction(state, state.turn, Object.assign({}, rootParameters, rootOptions, {
        prototypeSearchBackend: rootBackend, onDecision: function (value) { rustSummary = value; },
        onTrace: function (value) { rustTrace = value; }
      }));
    } finally {
      rootBackend.release();
    }
    assert.deepEqual(rustAction, referenceAction, "iterative choice at node limit " + limit);
    assert.deepEqual(rustSummary, referenceSummary, "iterative summary at node limit " + limit);
    assert.deepEqual(rustTrace, referenceTrace, "iterative trace at node limit " + limit);
    assert.equal(rustRandom.getState(), referenceRandom.getState(), "iterative random state");
  }
  const draw = Game.createInitialState();
  draw.inventory.white = [draw.inventory.white[0]];
  const action = Shared.generateCandidates(draw, "white", null, true)[0];
  const model = AI.getModel();
  const parameters = AI.getSearchParameters({});
  const first = Tournament.createRandom(19);
  const second = Tournament.createRandom(19);
  const expected = Search.compareActions(draw, "white", [action],
    Object.assign({}, parameters, { model: model, random: first }));
  const backendOptions = { model: model, random: second };
  const backend = Rust.createSearchBackend(draw, "white", backendOptions, parameters);
  try {
    assert.deepEqual(Search.compareActions(draw, "white", [action],
      Object.assign({}, parameters, backendOptions, { prototypeSearchBackend: backend })),
    expected, "terminal draw search");
    assert.equal(second.getState(), first.getState(), "terminal draw random state");
  } finally {
    backend.release();
  }
  console.log("Matched search lines and node budgets");
}

function compareUnseeded(state) {
  const original = Math.random;
  const first = Tournament.createRandom(93);
  const second = Tournament.createRandom(93);
  let reference, actual, referenceSummary, rustSummary, referenceTrace, rustTrace;
  try {
    Math.random = first;
    reference = AI.chooseAction(state, state.turn, {
      searchWidth: 1, onDecision: function (value) { referenceSummary = value; },
      onTrace: function (value) { referenceTrace = value; }
    });
    Math.random = second;
    actual = Rust.chooseAction(state, state.turn, {
      searchWidth: 1, experimentalFastForcingThreats: false,
      onDecision: function (value) { rustSummary = value; },
      onTrace: function (value) { rustTrace = value; }
    });
  } finally {
    Math.random = original;
  }
  assert.deepEqual(actual, reference, "unseeded action");
  assert.deepEqual(rustSummary, referenceSummary, "unseeded summary");
  assert.deepEqual(rustTrace, referenceTrace, "unseeded trace");
  assert.equal(second.getState(), first.getState(), "unseeded random state");
  console.log("Matched unseeded node-budget-only decision");
}

function checkPositions() {
  const finalDraw = Game.createInitialState();
  finalDraw.inventory.white = [finalDraw.inventory.white[0]];
  const finalLoss = position(Fixtures.RACE);
  finalLoss.inventory.white = [finalLoss.inventory.white[0]];
  const finalWin = position(Fixtures.RACE);
  finalWin.turn = "black";
  finalWin.inventory.black = [finalWin.inventory.black[0]];
  const positions = [
    ["opening", position([])],
    ["early", position(Fixtures.RACE.slice(0, 1))],
    ["middle", position(Fixtures.RACE.slice(0, 10))],
    ["stacked", position(Fixtures.RACE.slice(0, 20))],
    ["immediate win", position(Fixtures.RACE)],
    ["forced win", position(Fixtures.FORCED_WIN)],
    ["last-reserve draw", finalDraw],
    ["last-reserve loss", finalLoss],
    ["last-reserve win", finalWin]
  ];
  let generated = Game.createInitialState();
  const gameRandom = Tournament.createRandom(92);
  while (generated.moveCount < 18) {
    const actions = Shared.generateCandidates(generated, generated.turn, gameRandom);
    const moves = actions.filter(function (action) { return action.type === "move"; });
    const choices = moves.length && generated.moveCount % 3 === 0 ? moves : actions;
    let trial;
    do {
      trial = Game.cloneState(generated);
      const applied = Game.applyAction(trial, choices[Math.floor(gameRandom() * choices.length)], trial.turn);
      assert.equal(applied.valid, true);
    } while (trial.result);
    generated = trial;
    if ([6, 12, 18].includes(generated.moveCount)) {
      positions.push(["generated ply " + generated.moveCount, Game.cloneState(generated)]);
    }
  }
  positions.forEach(function ([name, state], index) {
    ["white", "black"].forEach(function (perspective) {
      compareRankings(state, perspective, 100 + index);
      for (const [includeAll, seed] of [[false, 0], [false, 123 + index], [false, 4294967295], [true, 123]]) {
        const referenceRandom = Tournament.createRandom(seed);
        const rustRandom = Tournament.createRandom(seed);
        assert.deepEqual(
          Rust.generateCandidates(state, perspective, rustRandom, includeAll),
          Shared.generateCandidates(state, perspective, referenceRandom, includeAll),
          name + " candidate generation"
        );
        assert.equal(rustRandom.getState(), referenceRandom.getState(), name + " candidate random state");
      }
      assert.deepEqual(
        Rust.findImmediateWinningAction(state, perspective),
        Shared.findImmediateWinningAction(state, perspective),
        name + " immediate win"
      );
    });
    const attacker = state.turn === "white" ? "black" : "white";
    assert.equal(
      Rust.hasUnavoidableImmediateWin(state, attacker),
      Shared.hasUnavoidableImmediateWin(state, attacker),
      name + " forced-threat proof"
    );
    assert.deepEqual(Rust.rankThreats(state, state.turn), Native.rankAttacks(state, state.turn),
      name + " threat ordering");
    for (const limit of [1, 16]) {
      assert.deepEqual(
        Native.analyzeWithRanking(state, state.turn, limit, Rust.rankThreats),
        Shared.analyzeForcingWinningAction(state, state.turn, limit),
        name + " forcing check"
      );
    }
    console.log("Matched candidate and threat rankings: " + name);
  });
  for (const [name, state] of [positions[0], positions[2], positions[5]]) {
    assert.deepEqual(
      Rust.findForcedWin(state, state.turn, 64),
      Shared.findForcedWin(state, state.turn, 64),
      name + " forced-win search"
    );
  }
  const forced = position(Fixtures.FORCED_WIN);
  const attacker = forced.turn;
  const attack = Shared.findForcedWin(forced, attacker, 64).action;
  assert.ok(attack);
  assert.equal(Game.applyAction(forced, attack, attacker).valid, true);
  assert.equal(Shared.hasUnavoidableImmediateWin(forced, attacker), true);
  assert.equal(Rust.hasUnavoidableImmediateWin(forced, attacker), true);
  const defenses = Shared.generateCandidates(forced, forced.turn, null, true);
  const stride = Math.max(1, Math.floor(defenses.length / 100));
  for (let index = 0; index < defenses.length; index += stride) {
    const reply = Game.cloneState(forced);
    assert.equal(Game.applyAction(reply, defenses[index], reply.turn).valid, true);
    if (!reply.result) {
      const expected = Shared.findImmediateWinningAction(reply, attacker);
      assert.ok(expected, "a forced win must survive every tested defense");
      assert.deepEqual(Rust.findImmediateWinningAction(reply, attacker), expected, "winning reply");
    } else {
      assert.equal(reply.winner, attacker);
    }
  }
  console.log("Matched forced-win search and proven unavoidable win");

  const alternateModel = AI.getModel();
  alternateModel.hiddenWeights[0][0] *= 0.9;
  const deepModel = Neural.createModel([8, 4], Tournament.createRandom(70), "he");
  const legacyModel = AI.getModel();
  legacyModel.hiddenWeights = legacyModel.hiddenWeights.map(function (weights) { return weights.slice(0, 5); });
  const actionInputModel = AI.getModel();
  actionInputModel.hiddenWeights = actionInputModel.hiddenWeights.map(function (weights) {
    return weights.slice(0, 9).concat([1, 2, 3, 4], weights.slice(9));
  });
  const featureRandom = Tournament.createRandom(818);
  for (const model of [alternateModel, legacyModel, actionInputModel, deepModel]) {
    const predictor = Rust.createPredictor(model);
    for (let index = 0; index < 250; index += 1) {
      const features = Object.fromEntries(Neural.getInputNames().map(function (name) {
        return [name, (featureRandom() - 0.5) * 8];
      }));
      assert.equal(predictor.predict(features), Neural.predict(features, model), "neural prediction");
    }
    predictor.release();
    assert.throws(function () { predictor.predict({}); }, /released/);
  }
  assert.throws(function () { Rust.createPredictor({}); }, /Neural model/);
  console.log("Matched neural predictions: baseline, legacy and multilayer models");
  const decisions = [
    ["opening", positions[0][1], {}],
    ["middle", positions[2][1], {}],
    ["narrow search and alternate model", positions[2][1], { searchWidth: 1, model: alternateModel }],
    ["deep neural model", positions[2][1], { searchWidth: 1, model: deepModel }],
    ["legacy neural model", positions[2][1], { searchWidth: 1, model: legacyModel }],
    ["action-input neural model", positions[2][1], { searchWidth: 1, model: actionInputModel }],
    ["stacked search", positions[3][1], { searchWidth: 1 }],
    ["immediate win", positions[4][1], {}],
    ["forced-win position", positions[5][1], {}]
  ];
  decisions.forEach(function ([name, state, options], index) {
    const result = compareDecision(state, Tournament.createRandom(123 + index),
      Tournament.createRandom(123 + index), options, true);
    console.log("Matched full decision " + name + ": reference " + Math.round(result.referenceMs) +
      " ms; prototype " + Math.round(result.rustMs) + " ms; " + result.reason);
  });
  compareSearchBudgets(positions[2][1]);
  compareUnseeded(positions[0][1]);

  const originalRank = Shared.rankActions;
  const originalThreat = Shared.analyzeForcingWinningAction;
  const originalGenerate = Shared.generateCandidates;
  const originalImmediate = Shared.findImmediateWinningAction;
  const originalUnavoidable = Shared.hasUnavoidableImmediateWin;
  const originalForced = Shared.findForcedWin;
  const originalPredict = Neural.predict;
  assert.throws(function () {
    Rust.chooseAction(positions[4][1], positions[4][1].turn, {
      random: Tournament.createRandom(1),
      onDecision: function () { throw new Error("callback failure"); }
    });
  }, /callback failure/);
  assert.equal(Shared.rankActions, originalRank);
  assert.equal(Shared.analyzeForcingWinningAction, originalThreat);
  assert.equal(Shared.generateCandidates, originalGenerate);
  assert.equal(Shared.findImmediateWinningAction, originalImmediate);
  assert.equal(Shared.hasUnavoidableImmediateWin, originalUnavoidable);
  assert.equal(Shared.findForcedWin, originalForced);
  assert.equal(Neural.predict, originalPredict);
}

function compareGame(maxPlies, initialActions, requireResult, options) {
  const state = position(initialActions || []);
  const firstPly = state.moveCount;
  const referenceRandom = Tournament.createRandom(47);
  const rustRandom = Tournament.createRandom(47);
  let referenceMs = 0, rustMs = 0;
  while (!state.result && state.moveCount < maxPlies) {
    const result = compareDecision(state, referenceRandom, rustRandom, options || {});
    assert.ok(result.action, "a player must choose a move");
    const applied = Game.applyAction(state, result.action, state.turn);
    assert.equal(applied.valid, true, applied.reason);
    referenceMs += result.referenceMs;
    rustMs += result.rustMs;
    console.log("Matched game ply " + state.moveCount + ": reference " +
      Math.round(result.referenceMs) + " ms; prototype " + Math.round(result.rustMs) + " ms");
  }
  if (requireResult) assert.ok(state.result, "game did not finish");
  console.log("Game: " + (state.moveCount - firstPly) + " plies; " + (state.result || "ply limit reached") +
    "; reference " + Math.round(referenceMs) + " ms; prototype " + Math.round(rustMs) + " ms");
}

function compareModelDecisions() {
  const legacy = AI.getModel();
  legacy.hiddenWeights = legacy.hiddenWeights.map(function (weights) { return weights.slice(0, 5); });
  const actionInput = AI.getModel();
  actionInput.hiddenWeights = actionInput.hiddenWeights.map(function (weights) {
    return weights.slice(0, 9).concat([1, 2, 3, 4], weights.slice(9));
  });
  for (const [name, model] of [["legacy", legacy], ["action-input", actionInput]]) {
    const state = position(Fixtures.RACE.slice(0, 10));
    compareDecision(state, Tournament.createRandom(126), Tournament.createRandom(126),
      { searchWidth: 1, model: model }, true);
    console.log("Matched full search decision with " + name + " model");
  }
}

if (process.argv.includes("--search-decisions")) {
  for (const [ply, seed, width] of [[0, 123, 2], [10, 124, 2], [20, 125, 1]]) {
    const state = position(Fixtures.RACE.slice(0, ply));
    compareDecision(state, Tournament.createRandom(seed), Tournament.createRandom(seed),
      { searchWidth: width }, true);
    console.log("Matched full search decision at ply " + ply);
  }
  compareModelDecisions();
  compareUnseeded(position([]));
} else if (process.argv.includes("--model-decisions")) {
  compareModelDecisions();
} else if (process.argv.includes("--unseeded")) {
  compareUnseeded(position([]));
} else if (process.argv.includes("--search-budgets")) {
  compareSearchBudgets(position(Fixtures.RACE.slice(0, 10)));
} else if (process.argv.includes("--game")) {
  compareGame(200, null, false, process.argv.includes("--narrow") ? { searchWidth: 1 } : {});
}
else if (process.argv.includes("--benchmark")) benchmark();
else {
  checkPositions();
  compareGame(3);
  compareGame(35, Fixtures.FORCED_WIN, true);
}
