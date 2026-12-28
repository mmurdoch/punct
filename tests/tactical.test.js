"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const Game = require("../game.js");
const ComputerPlayers = require("../computer-players/index.js");
const Shared = require("../computer-players/shared.js");
const Neural = require("../computer-players/neural.js");
const Search = require("../computer-players/neural-search.js");
const Tournament = require("../tournament.js");
const ForcingGames = require("./fixtures/forcing-games.js");
const Rust = require("../prototypes/rust-forcing/player.js");

const exhaustiveOnly = process.env.PUNCT_EXHAUSTIVE_TACTICS === "1"
  ? false
  : "Set PUNCT_EXHAUSTIVE_TACTICS=1 to run the slow check";

const gameActions = [
  ["W-line-end-0", 3, 0, 0], ["B-angle-end-a-0", 6, -1, 1],
  ["W-line-end-1", 5, -1, 5], ["B-angle-end-a-1", 8, -4, 1],
  ["W-triangle-0", 7, -4, 4], ["B-line-middle-0", 3, 1, 0],
  ["W-angle-end-a-0", 1, 2, 2], ["B-line-end-0", -6, 2, 0],
  ["W-angle-middle-0", 2, 2, 5], ["B-line-end-1", -2, 3, 3],
  ["W-line-end-2", -2, 4, 3], ["B-line-end-2", -7, 0, 1],
  ["W-angle-middle-1", 0, 4, 0], ["B-angle-middle-0", -5, 5, 1],
  ["W-line-end-3", -1, 6, 2], ["B-angle-end-b-0", -7, 7, 0],
  ["W-line-middle-0", 7, -7, 1], ["B-angle-end-a-0", 7, -2, 2, "move"],
  ["W-triangle-1", 4, -1, 4], ["B-angle-end-a-0", 8, -3, 3, "move"],
  ["W-triangle-2", 6, -4, 1], ["B-angle-end-a-0", 8, -4, 3, "move"],
  ["W-triangle-3", 6, -6, 1], ["B-angle-end-b-1", 5, 1, 1]
].map(function ([pieceId, q, r, orientation, type]) {
  return {
    type: type || "place", pieceId: pieceId,
    anchor: { q: q, r: r }, orientation: orientation
  };
});

function positionAfter(ply) {
  return Game.loadGameState(Game.createGameState(gameActions.slice(0, ply)));
}

function apply(state, action) {
  const result = Game.applyAction(state, action, state.turn);
  assert.equal(result.valid, true, result.reason);
}

test("one defense stops multiple apparent winning moves", function () {
  const position = positionAfter(21);
  assert.equal(Shared.hasUnavoidableImmediateWin(position, "white"), false);
  const whiteWithoutDefense = Game.cloneState(position);
  whiteWithoutDefense.turn = "white";
  const threats = [
    { type: "place", pieceId: "W-line-middle-1", anchor: { q: 4, r: 2 }, orientation: 2 },
    { type: "move", pieceId: "W-angle-end-a-0", anchor: { q: 3, r: 0 }, orientation: 1 }
  ];
  threats.forEach(function (action) {
    const trial = Game.cloneState(whiteWithoutDefense);
    apply(trial, action);
    assert.equal(trial.winner, "white");
  });

  apply(position, gameActions[21]);
  assert.equal(position.winner, null);
  assert.equal(Shared.findImmediateWinningAction(position, "white"), null);
  const replies = Shared.generateCandidates(position, "white", Tournament.createRandom(1), true);
  assert.ok(replies.length > 0);
  replies.forEach(function (action) {
    const trial = Game.cloneState(position);
    apply(trial, action);
    assert.notEqual(trial.winner, "white", JSON.stringify(action));
  });
});

test("search avoids a proven fork when another immediately safe move is available", function (context) {
  const position = Game.createInitialState();
  const unsafe = {
    type: "place", pieceId: "W-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0
  };
  const safe = {
    type: "place", pieceId: "W-line-middle-0", anchor: { q: 5, r: -3 }, orientation: 0
  };
  const unsafeState = Game.cloneState(position);
  const safeState = Game.cloneState(position);
  apply(unsafeState, unsafe);
  apply(safeState, safe);
  const features = Shared.extractPositionFeatures(unsafeState, "white");
  context.mock.method(Shared, "rankActions", function (state) {
    return state === position ? [
      { action: unsafe, state: unsafeState, features: features },
      { action: safe, state: safeState, features: features }
    ] : [];
  });
  let allLose = false;
  let alternativeLosesImmediately = false;
  context.mock.method(Shared, "findImmediateWinningAction", function (state) {
    return state.lastAction && state.lastAction.anchor.r !== 0 && alternativeLosesImmediately
      ? { type: "win" } : null;
  });
  context.mock.method(Shared, "analyzeForcingWinningAction", function (state) {
    return state.lastAction.anchor.r === 0 || allLose
      ? { status: "confirmed", attack: { type: "fork" }, checked: 1, total: 1 }
      : { status: "unknown", attack: null, checked: 1, total: 2 };
  });
  const player = ComputerPlayers.PLAYERS["connection-neural-search-1"];
  let diagnostics;
  function choose(checkForcingThreats) {
    return player.chooseAction(position, "white", {
      random: Tournament.createRandom(1), rootWidth: 2, searchDepth: 2, nodeLimit: 1,
      checkImmediateDefenses: true, checkForcingThreats: checkForcingThreats,
      onDecision: function (summary) { diagnostics = summary; }
    });
  }
  assert.deepEqual(choose(false), unsafe);
  assert.deepEqual(diagnostics.selection, {
    neuralRank: 1, inOriginalShortlist: true, tacticalOverride: null
  });
  assert.deepEqual(choose(true), safe);
  allLose = true;
  assert.deepEqual(choose(true), unsafe);
  allLose = false;
  alternativeLosesImmediately = true;
  assert.deepEqual(choose(true), unsafe);
});

test("heuristic weights re-rank leading moves without changing the unweighted choice", function (context) {
  const position = Game.createInitialState();
  const moves = [5, 4, 3].map(function (q) {
    const action = {
      type: "place", pieceId: "W-line-middle-0", anchor: { q: q, r: -4 }, orientation: 1
    };
    const state = Game.cloneState(position);
    apply(state, action);
    return { action: action, state: state, features: Shared.extractPositionFeatures(position, "white") };
  });
  context.mock.method(Shared, "rankActions", function (state) { return state === position ? moves : []; });
  context.mock.method(Shared, "evaluateHeuristics", function (state) {
    return state.lastAction.anchor.q === 5 ? 0 : 500 - state.lastAction.anchor.q * 100;
  });
  function choose(options) {
    return ComputerPlayers.PLAYERS["connection-neural-search-1"].chooseAction(position, "white",
      Object.assign({ random: Tournament.createRandom(1), rootWidth: 1, searchDepth: 2 }, options));
  }
  assert.deepEqual(choose({}), moves[0].action);
  assert.deepEqual(choose({ heuristicWeights: { lateCenter: 1 } }), moves[2].action);
  assert.deepEqual(choose({ heuristicWeights: { lateCenter: 1 }, heuristicWidth: 2 }), moves[1].action);
});

const reportedActions = [
  ["W-line-end-0", 3, -3, 5], ["B-angle-middle-0", 6, -6, 0],
  ["W-angle-end-a-0", 4, -5, 4], ["B-line-end-0", 5, -4, 2],
  ["W-line-end-1", 6, -7, 0], ["B-line-end-1", -2, 3, 2],
  ["W-line-end-2", 2, -3, 3], ["B-line-end-2", -5, 6, 3],
  ["W-line-end-3", -3, 0, 1], ["B-angle-middle-1", -8, 5, 3],
  ["W-line-middle-0", -7, 1, 0], ["B-line-end-3", -3, 5, 1],
  ["W-line-middle-1", -2, -2, 2], ["B-line-end-2", 6, -5, 4, "move"],
  ["W-triangle-0", 4, -8, 0], ["B-angle-end-a-0", -6, 5, 5],
  ["W-angle-end-a-1", 6, -4, 5], ["B-triangle-0", -4, 0, 2],
  ["W-line-end-3", -3, -1, 2, "move"], ["B-angle-end-a-0", 5, -6, 3, "move"],
  ["W-triangle-1", 5, -3, 0], ["B-line-end-2", 4, -3, 3, "move"],
  ["W-angle-end-b-0", 1, -4, 2], ["B-line-end-2", 2, -1, 2, "move"],
  ["W-triangle-1", 5, -5, 0, "move"]
].map(function ([pieceId, q, r, orientation, type]) {
  return {
    type: type || "place", pieceId: pieceId,
    anchor: { q: q, r: r }, orientation: orientation
  };
});

function reportedPosition(ply) {
  return Game.loadGameState(Game.createGameState(reportedActions.slice(0, ply)));
}

test("prioritized forcing checks find a fork missed by the old sample", function () {
  const position = reportedPosition(22);
  const firstFour = Shared.generateCandidates(position, "white", Tournament.createRandom(1)).slice(0, 4);
  assert.equal(firstFour.some(function (action) {
    return JSON.stringify(action) === JSON.stringify(reportedActions[22]);
  }), false);
  assert.equal(Shared.analyzeForcingWinningAction(position, "white", 1).status, "unknown");
  const result = Shared.analyzeForcingWinningAction(position, "white", 16);
  assert.equal(result.status, "confirmed");
  assert.ok(result.checked <= 16);
  apply(position, result.attack);
  assert.equal(Shared.hasUnavoidableImmediateWin(position, "white"), true);
});

test("default Rust defense detects a forced win missed by the old check", function (context) {
  const position = Game.loadGameState(Game.createGameState(ForcingGames.FORCED_WIN.slice(0, 29)));
  const before = JSON.stringify(position);
  let threat;
  context.mock.method(Search, "chooseAction", function () {
    threat = Shared.analyzeForcingWinningAction(position, position.turn, 16);
    return threat.attack;
  });

  Rust.chooseAction(position, position.turn, { experimentalFastForcingThreats: false });
  assert.equal(threat.status, "unknown");
  assert.equal(threat.checked, 16);

  ComputerPlayers.chooseAction(position, position.turn);
  assert.equal(threat.status, "confirmed");
  assert.ok(threat.checked <= 64);
  assert.equal(threat.total, null);
  const attacked = Game.cloneState(position);
  apply(attacked, threat.attack);
  assert.equal(Rust.hasUnavoidableImmediateWin(attacked, position.turn), true);
  assert.equal(JSON.stringify(position), before);

  Rust.chooseAction(position, position.turn, { experimentalFastForcingThreats: true });
  assert.equal(threat.status, "confirmed");
});

test("experimental Rust defense reports inconclusive and immediate-win results", function (context) {
  let position = Game.createInitialState();
  let threat;
  context.mock.method(Search, "chooseAction", function () {
    threat = Shared.analyzeForcingWinningAction(position, position.turn, 16);
    return threat.attack;
  });
  Rust.chooseAction(position, position.turn, { experimentalFastForcingThreats: true });
  assert.deepEqual(threat, { status: "unknown", attack: null, checked: 0, total: null });

  position = Game.loadGameState(Game.createGameState(ForcingGames.RACE));
  Rust.chooseAction(position, position.turn, { experimentalFastForcingThreats: true });
  assert.equal(threat.status, "confirmed");
  apply(position, threat.attack);
  assert.equal(position.winner, "white");
  assert.throws(function () {
    Rust.chooseAction(position, "white", { experimentalFastForcingThreats: "yes" });
  }, /experimentalFastForcingThreats must be a boolean/);
});

test("experimental Rust defense checks the selected move in a full search", function () {
  const position = Game.loadGameState(Game.createGameState(ForcingGames.FORCED_WIN.slice(0, 28)));
  const summaries = [];
  for (const enabled of [false, true]) {
    Rust.chooseAction(position, position.turn, {
      experimentalFastForcingThreats: enabled,
      random: Tournament.createRandom(1),
      onDecision: function (summary) { summaries.push(summary); }
    });
  }
  assert.equal(summaries[0].forcingThreat.status, "unknown");
  assert.equal(summaries[1].forcingThreat.status, "confirmed");
  assert.equal(summaries[1].reason, "confirmed-fork-no-alternative");
});

test("the final choice retains an available immediate defense", function (context) {
  const position = Game.createInitialState();
  const unsafe = {
    type: "place", pieceId: "W-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0
  };
  const safe = {
    type: "place", pieceId: "W-line-middle-0", anchor: { q: 5, r: -3 }, orientation: 0
  };
  const unsafeState = Game.cloneState(position);
  const safeState = Game.cloneState(position);
  apply(unsafeState, unsafe);
  apply(safeState, safe);
  context.mock.method(Shared, "rankActions", function (state) {
    return state === position ? [
      { action: unsafe, state: unsafeState, features: { testScore: 10 } },
      { action: safe, state: safeState, features: { testScore: 0 } }
    ] : [];
  });
  context.mock.method(Shared, "extractPositionFeatures", function (state) {
    return { testScore: state === unsafeState ? 10 : 0 };
  });
  context.mock.method(Neural, "predict", function (features) { return features.testScore; });
  const checks = new Map();
  context.mock.method(Shared, "findImmediateWinningAction", function (state) {
    checks.set(state, (checks.get(state) || 0) + 1);
    return state === unsafeState ? { type: "win" } : null;
  });
  let diagnostics;
  const action = ComputerPlayers.PLAYERS["connection-neural-search-1"].chooseAction(position, "white", {
    random: Tournament.createRandom(1), rootWidth: 2, searchDepth: 2, nodeLimit: 10,
    checkImmediateDefenses: true,
    onDecision: function (summary) { diagnostics = summary; }
  });
  assert.deepEqual(action, safe);
  assert.equal(diagnostics.reason, "immediate-defense");
  assert.equal(diagnostics.immediateSafety, "safe");
  assert.deepEqual(diagnostics.selection, {
    neuralRank: 2, inOriginalShortlist: true, tacticalOverride: "immediate-defense"
  });
  assert.equal(checks.get(unsafeState), 1);
  assert.equal(checks.get(safeState), 1);
  const outsideShortlist = ComputerPlayers.PLAYERS["connection-neural-search-1"].chooseAction(position, "white", {
    random: Tournament.createRandom(1), rootWidth: 1, searchDepth: 2, nodeLimit: 10,
    checkImmediateDefenses: true,
    onDecision: function (summary) { diagnostics = summary; }
  });
  assert.deepEqual(outsideShortlist, safe);
  assert.deepEqual(diagnostics.selection, {
    neuralRank: 2, inOriginalShortlist: false, tacticalOverride: "immediate-defense"
  });
});

test("search avoids the reported fork when an alternative is available", function (context) {
  const position = reportedPosition(21);
  const unsafe = reportedActions[21];
  const safe = {
    type: "move", pieceId: "B-line-end-2", anchor: { q: 4, r: -3 }, orientation: 4
  };
  const unsafeState = Game.cloneState(position);
  const safeState = Game.cloneState(position);
  apply(unsafeState, unsafe);
  apply(safeState, safe);
  const features = Shared.extractPositionFeatures(unsafeState, "black");
  context.mock.method(Shared, "rankActions", function (state) {
    return state === position ? [
      { action: unsafe, state: unsafeState, features: features },
      { action: safe, state: safeState, features: features }
    ] : [];
  });
  let diagnostics;
  const action = ComputerPlayers.PLAYERS["connection-neural-search-1"].chooseAction(position, "black", {
    random: Tournament.createRandom(1), rootWidth: 2, searchDepth: 2, nodeLimit: 1,
    checkImmediateDefenses: true, checkForcingThreats: true,
    onDecision: function (summary) { diagnostics = summary; }
  });
  assert.deepEqual(action, safe);
  assert.equal(diagnostics.reason, "avoided-confirmed-fork");
  assert.deepEqual(diagnostics.selection, {
    neuralRank: 2, inOriginalShortlist: true, tacticalOverride: "avoided-confirmed-fork"
  });
  assert.notEqual(diagnostics.forcingThreat.status, "confirmed");
  apply(position, action);
  apply(position, reportedActions[22]);
  assert.equal(Shared.hasUnavoidableImmediateWin(position, "white"), false);
});

function recentReportedPosition() {
  const actions = [
    ["W-line-end-0", 3, 0, 0], ["B-angle-end-a-0", 6, -1, 1],
    ["W-angle-end-a-0", 5, -1, 5], ["B-line-end-0", 4, 1, 3],
    ["W-line-end-1", 7, -1, 1], ["B-line-middle-0", -1, 4, 5],
    ["W-line-end-2", 3, -3, 1], ["B-angle-end-a-1", 2, -3, 4],
    ["W-line-end-3", 4, -4, 4], ["B-line-end-1", 3, -6, 4],
    ["W-line-middle-0", -2, -2, 0], ["B-angle-middle-0", -3, 6, 0],
    ["W-line-middle-1", -5, -2, 0], ["B-angle-end-a-0", 4, 1, 4, "move"],
    ["W-angle-end-a-1", 5, -4, 0], ["B-triangle-0", 5, 1, 0],
    ["W-triangle-0", 4, -3, 0], ["B-angle-end-a-0", 5, 1, 5, "move"],
    ["W-angle-end-b-0", -8, 1, 1], ["B-line-end-2", -8, 6, 0],
    ["W-angle-end-b-1", 8, -2, 0]
  ].map(function ([pieceId, q, r, orientation, type]) {
    return { type: type || "place", pieceId: pieceId, anchor: { q: q, r: r }, orientation: orientation };
  });
  return Game.loadGameState(Game.createGameState(actions));
}

const recentChosen = {
  type: "move", pieceId: "B-angle-end-a-1", anchor: { q: 2, r: -2 }, orientation: 4
};
const recentAttack = {
  type: "place", pieceId: "W-angle-middle-0", anchor: { q: 1, r: -3 }, orientation: 2
};
const recentDefense = {
  type: "move", pieceId: "B-line-middle-0", anchor: { q: -1, r: -1 }, orientation: 2
};

test("search investigates an unsampled defense in the reported game", function (context) {
  const position = recentReportedPosition();
  const chosenState = Game.cloneState(position);
  apply(chosenState, recentChosen);
  const features = Shared.extractPositionFeatures(chosenState, "black");
  context.mock.method(Shared, "rankActions", function (state) {
    return state === position ? [{ action: recentChosen, state: chosenState, features: features }] : [];
  });
  context.mock.method(Shared, "analyzeForcingWinningAction", function (state) {
    return state === chosenState
      ? { status: "confirmed", attack: recentAttack, checked: 1, total: 1 }
      : { status: "unknown", attack: null, checked: 16, total: 100 };
  });
  let diagnostics;
  const action = ComputerPlayers.PLAYERS["connection-neural-search-1"].chooseAction(position, "black", {
    random: Tournament.createRandom(1), rootWidth: 1, searchDepth: 2, nodeLimit: 1,
    checkImmediateDefenses: true, checkForcingThreats: true,
    onDecision: function (summary) { diagnostics = summary; }
  });
  assert.deepEqual(action, recentDefense);
  assert.equal(diagnostics.reason, "avoided-confirmed-fork");
  assert.deepEqual(diagnostics.selection, {
    neuralRank: null, inOriginalShortlist: false, tacticalOverride: "avoided-confirmed-fork"
  });
  assert.equal(diagnostics.forcingThreat.status, "unknown");
  apply(position, action);
  assert.equal(Shared.findImmediateWinningAction(position, "white"), null);
  assert.equal(Game.validateAction(position, recentAttack, "white").valid, false);
});

test("Best AI investigates the reported game's defense with its recorded seed", {
  skip: exhaustiveOnly
}, function () {
  const position = recentReportedPosition();
  let diagnostics;
  const action = ComputerPlayers.PLAYERS["connection-neural-normalized-search-4-6-1000"]
    .chooseAction(position, "black", {
      random: Tournament.createRandom(2989793290),
      onDecision: function (summary) { diagnostics = summary; }
    });
  assert.deepEqual(action, recentDefense);
  assert.equal(diagnostics.reason, "avoided-confirmed-fork");
  assert.equal(diagnostics.forcingThreat.status, "unknown");
  apply(position, action);
  assert.equal(Shared.findImmediateWinningAction(position, "white"), null);
  assert.equal(Game.validateAction(position, recentAttack, "white").valid, false);
});

test("Best AI avoids the reported fork in the replayed game", { skip: exhaustiveOnly }, function () {
  const position = reportedPosition(21);
  const action = ComputerPlayers.PLAYERS["connection-neural-normalized-search-4-6-1000"]
    .chooseAction(position, "black", { random: Tournament.createRandom(1) });
  apply(position, action);
  assert.equal(Shared.findImmediateWinningAction(position, "white"), null);
  if (Game.validateAction(position, reportedActions[22], "white").valid) {
    apply(position, reportedActions[22]);
    assert.equal(Shared.hasUnavoidableImmediateWin(position, "white"), false);
  }
});

test("a final placement that draws is a defense against a forcing threat", function () {
  const position = positionAfter(23);
  position.inventory.black = ["B-triangle-0"];
  const defense = Shared.generateCandidates(position, "black", Tournament.createRandom(1), true)
    .find(function (action) { return action.type === "place"; });
  assert.ok(defense);
  assert.equal(Shared.hasUnavoidableImmediateWin(position, "white"), false);
  apply(position, defense);
  assert.ok(position.result);
  assert.equal(position.winner, null);
});

test("the AI takes a winning move after the failed defense", function () {
  const position = positionAfter(24);
  const before = Game.cloneState(position);
  const player = ComputerPlayers.PLAYERS["connection-neural-normalized-search-4-6-1000"];
  const action = player.chooseAction(position, "white", { random: Tournament.createRandom(1) });
  assert.deepEqual(position, before);
  apply(position, action);
  assert.equal(position.winner, "white");
});

test("the AI finds a defense after ply 21", { skip: exhaustiveOnly }, function () {
  const position = positionAfter(21);
  const before = Game.cloneState(position);
  const player = ComputerPlayers.PLAYERS["connection-neural-normalized-search-4-6-1000"];
  const action = player.chooseAction(position, "black", { random: Tournament.createRandom(1) });
  assert.deepEqual(position, before);
  apply(position, action);
  assert.notEqual(position.winner, "white");
  assert.equal(Shared.findImmediateWinningAction(position, "white"), null);
});

test("search avoids a forcing reply in a replayed position", { skip: exhaustiveOnly }, function (context) {
  const position = positionAfter(18);
  apply(position, {
    type: "place", pieceId: "W-triangle-1", anchor: { q: 4, r: -2 }, orientation: 2
  });
  const unsafe = {
    type: "move", pieceId: "B-angle-end-a-0", anchor: { q: 8, r: -3 }, orientation: 3
  };
  const alternative = {
    type: "move", pieceId: "B-angle-end-a-0", anchor: { q: 8, r: -3 }, orientation: 2
  };
  const fork = {
    type: "place", pieceId: "W-angle-end-a-1", anchor: { q: 4, r: 2 }, orientation: 5
  };
  const unsafeState = Game.cloneState(position);
  const alternativeState = Game.cloneState(position);
  const before = Game.cloneState(position);
  apply(unsafeState, unsafe);
  apply(alternativeState, alternative);
  [unsafeState, alternativeState].forEach(function (state) {
    assert.equal(Shared.findImmediateWinningAction(state, "white"), null);
    const threat = Game.cloneState(state);
    apply(threat, fork);
    assert.equal(Shared.hasUnavoidableImmediateWin(threat, "white"), true);
  });
  const features = Shared.extractPositionFeatures(unsafeState, "black");
  context.mock.method(Shared, "rankActions", function (state) {
    return state === position ? [
      { action: unsafe, state: unsafeState, features: features },
      { action: alternative, state: alternativeState, features: features }
    ] : [];
  });
  const player = ComputerPlayers.PLAYERS["connection-neural-search-1"];
  const result = player.chooseAction(position, "black", {
    random: Tournament.createRandom(1), rootWidth: 2, searchDepth: 2, nodeLimit: 1,
    checkImmediateDefenses: true, checkForcingThreats: true
  });
  assert.deepEqual(position, before);
  apply(position, result);
  assert.notEqual(position.winner, "white");
  if (!position.result) {
    assert.equal(Shared.findImmediateWinningAction(position, "white"), null);
    if (Game.validateAction(position, fork, "white").valid) {
      apply(position, fork);
      assert.notEqual(position.winner, "white");
      if (!position.result) {
        assert.equal(Shared.hasUnavoidableImmediateWin(position, "white"), false);
      }
    }
  }
});

test("Best AI plays a forced win that ranks too low to be searched", function () {
  const position = Game.loadGameState(Game.createGameState(ForcingGames.FORCED_WIN));
  const before = Game.cloneState(position);
  assert.equal(Shared.findImmediateWinningAction(position, "black"), null);
  let summary;
  const action = ComputerPlayers.PLAYERS["connection-neural-normalized-search-4-6-1000"]
    .chooseAction(position, "black", {
      random: Tournament.createRandom(1), onDecision: function (value) { summary = value; }
    });
  assert.deepEqual(position, before);
  assert.deepEqual(action, ForcingGames.WINNING_MOVE);
  assert.equal(summary.reason, "forced-win");
  assert.equal(summary.forcedWin.status, "found");
  assert.equal(summary.selection.tacticalOverride, "forced-win");
  apply(position, action);
  Shared.generateCandidates(position, "white", null, true).forEach(function (defense) {
    const trial = Game.cloneState(position);
    apply(trial, defense);
    if (trial.winner === "black") return;
    assert.equal(trial.result, null, JSON.stringify(defense));
    assert.ok(Shared.findImmediateWinningAction(trial, "black"), JSON.stringify(defense));
  });
});

test("searches without the forced-win limit keep their original summary", function () {
  let summary;
  ComputerPlayers.PLAYERS["connection-neural-search-1"].chooseAction(positionAfter(4), "white", {
    random: Tournament.createRandom(1), searchDepth: 1, nodeLimit: 1,
    onDecision: function (value) { summary = value; }
  });
  assert.equal("forcedWin" in summary, false);
});

test("a threat isn't a forced win when the opponent can win first", function () {
  const position = Game.loadGameState(Game.createGameState(ForcingGames.RACE));
  const defender = position.turn;
  const attacker = defender === "white" ? "black" : "white";
  const undefended = Game.cloneState(position);
  undefended.turn = attacker;
  assert.ok(Shared.findImmediateWinningAction(undefended, attacker));
  assert.ok(Shared.findImmediateWinningAction(position, defender));
  assert.equal(Shared.hasUnavoidableImmediateWin(position, attacker), false);
});

test("a forced win is found before the recorded white placement", {
  skip: exhaustiveOnly
}, function () {
  const position = positionAfter(19);
  apply(position, {
    type: "move", pieceId: "B-angle-end-a-0", anchor: { q: 7, r: -2 }, orientation: 4
  });
  const before = Game.cloneState(position);
  const attack = Shared.findForcedWin(position, "white", 64).action;
  assert.ok(attack);
  assert.deepEqual(position, before);
  apply(position, attack);
  const defenses = Shared.generateCandidates(position, "black", Tournament.createRandom(1), true);
  assert.ok(defenses.length > 0);
  defenses.forEach(function (defense) {
    const trial = Game.cloneState(position);
    apply(trial, defense);
    if (trial.winner === "white") return;
    assert.equal(trial.result, null, JSON.stringify(defense));
    const win = Shared.findImmediateWinningAction(trial, "white");
    assert.ok(win, "No winning reply after " + JSON.stringify(defense));
    apply(trial, win);
    assert.equal(trial.winner, "white");
  });
});

test("no legal defense stops the fork after ply 23", { skip: exhaustiveOnly }, function () {
  const position = positionAfter(23);
  assert.equal(Shared.hasUnavoidableImmediateWin(position, "white"), true);
  const actions = Shared.generateCandidates(position, "black", Tournament.createRandom(1), true);
  assert.ok(actions.length > 0);
  actions.forEach(function (action) {
    const trial = Game.cloneState(position);
    apply(trial, action);
    assert.notEqual(trial.winner, "black", JSON.stringify(action));
    if (trial.winner === "white") return;
    assert.equal(trial.result, null, JSON.stringify(action));
    const reply = Shared.findImmediateWinningAction(trial, "white");
    assert.ok(reply, "No winning reply after " + JSON.stringify(action));
    apply(trial, reply);
    assert.equal(trial.winner, "white");
  });
});
