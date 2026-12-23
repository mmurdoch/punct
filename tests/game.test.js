"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const Game = require("../game.js");
const ComputerPlayers = require("../computer-players/index.js");
const ComputerPlayerShared = require("../computer-players/shared.js");
const Tournament = require("../tournament.js");

const oneSpaceFromConnectionPath = [
  "-8,7", "-7,7", "-6,7", "-5,6", "-4,5", "-3,4", "-2,3", "-1,2",
  "0,1", "1,0", "2,-1", "3,-2", "4,-3", "5,-4", "6,-5", "7,-6", "8,-7"
];

function place(state, player, pieceId, q, r, orientation) {
  const result = Game.applyAction(state, {
    type: "place",
    pieceId: pieceId,
    anchor: { q: q, r: r },
    orientation: orientation || 0
  }, player);
  assert.equal(result.valid, true, result.reason);
}

function createBlackConnectionThreatState(playerToMove) {
  const state = Game.createInitialState();
  state.turn = playerToMove;
  oneSpaceFromConnectionPath.slice(1).forEach(function (cellKey, index) {
    state.stacks[cellKey].push({ id: "black-path-" + index, owner: "black", level: 0 });
  });
  return state;
}

test("board and reserves match Standard equipment", function () {
  const state = Game.createInitialState();
  assert.equal(Game.BOARD.length, 211);
  assert.equal(Object.keys(Game.CENTER).length, 19);
  assert.equal(state.inventory.white.length, 18);
  assert.equal(state.inventory.black.length, 18);
  assert.equal(state.turn, "white");
});

test("piece location descriptions distinguish angular ends, rotations, and punct positions", function () {
  const anchor = { q: 5, r: -7 };
  assert.equal(Game.describePieceLocation(Game.getDefinition("B-angle-end-a-0"), anchor, 0),
    "PÜNCT end A (5, -7); bend (6, -7); other end (6, -6); orientation 1/6");
  assert.equal(Game.describePieceLocation(Game.getDefinition("B-angle-end-b-0"), anchor, 0),
    "PÜNCT end B (5, -7); bend (5, -8); other end (4, -8); orientation 1/6");
  assert.equal(Game.describePieceLocation(Game.getDefinition("B-angle-middle-0"), anchor, 1),
    "PÜNCT at bend (5, -7); other dots (5, -8) and (4, -6); orientation 2/6");
  assert.equal(Game.describePieceLocation(Game.getDefinition("W-line-middle-0"), anchor, 0),
    "PÜNCT (5, -7); other dots (4, -7) and (6, -7); orientation 1/6");
});

test("shareable game states replay legal moves and reject invalid input", function () {
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-1", anchor: { q: -5, r: 2 }, orientation: 0 },
    { type: "move", pieceId: "W-line-middle-1", anchor: { q: 3, r: 2 }, orientation: 0 }
  ];
  const state = Game.createInitialState();
  actions.forEach(function (action) {
    assert.equal(Game.applyAction(state, action, state.turn).valid, true);
  });
  const snapshot = Game.createGameState(actions, 12345);
  assert.deepEqual(Game.loadGameState(JSON.parse(JSON.stringify(snapshot))), state);
  assert.equal(state.pieces["W-line-middle-1"].level, 1);
  assert.deepEqual(snapshot.random, { algorithm: "mulberry32", state: 12345 });
  assert.throws(function () {
    Game.loadGameState(Object.assign({}, snapshot, { version: 2 }));
  }, /format or version/);
  assert.throws(function () {
    Game.loadGameState(Object.assign({}, snapshot, { random: { algorithm: "other", state: 0 } }));
  }, /random-generator/);
  const illegal = structuredClone(snapshot);
  illegal.actions[1].pieceId = "W-line-middle-1";
  assert.throws(function () { Game.loadGameState(illegal); }, /Invalid move 2/);
});

test("placement is forbidden in the central hexagon and overlapping spaces", function () {
  const state = Game.createInitialState();
  const pieceId = state.inventory.white[0];
  const central = Game.validateAction(state, {
    type: "place", pieceId: pieceId, anchor: { q: 0, r: 0 }, orientation: 0
  }, "white");
  assert.equal(central.valid, false);
  assert.match(central.reason, /central hexagon/);

  place(state, "white", pieceId, 5, -3, 0);
  const nextId = state.inventory.black[0];
  const overlap = Game.validateAction(state, {
    type: "place", pieceId: nextId, anchor: { q: 5, r: -3 }, orientation: 0
  }, "black");
  assert.equal(overlap.valid, false);
  assert.match(overlap.reason, /empty spaces/);
});

test("central placements stay forbidden while a piece may move through the center", function () {
  const state = Game.createInitialState();
  place(state, "white", "W-line-middle-0", 5, 0, 0);

  const centralPlacement = Game.validateAction(state, {
    type: "place",
    pieceId: "B-line-middle-0",
    anchor: { q: 0, r: 0 },
    orientation: 0
  }, "black");
  assert.equal(centralPlacement.valid, false);
  assert.match(centralPlacement.reason, /central hexagon/);

  const move = Game.validateAction(state, {
    type: "move",
    pieceId: "W-line-middle-0",
    anchor: { q: 0, r: 0 },
    orientation: 0
  }, "white");
  assert.equal(move.valid, true, move.reason);
});

test("placement rotations skip orientations that enter the central hexagon", function () {
  const state = Game.createInitialState();
  const action = {
    type: "place",
    pieceId: "W-line-middle-0",
    anchor: { q: 3, r: 0 },
    orientation: 0
  };
  assert.match(Game.validateAction(state, action, "white").reason, /central hexagon/);
  action.orientation = 1;
  assert.equal(Game.validateAction(state, action, "white").valid, true);
  action.orientation = 3;
  assert.match(Game.validateAction(state, action, "white").reason, /central hexagon/);
  action.orientation = 4;
  assert.equal(Game.validateAction(state, action, "white").valid, true);
});

test("placements and rotations that put a dot off the board are rejected", function () {
  const state = Game.createInitialState();
  const placement = {
    type: "place",
    pieceId: "W-line-middle-0",
    anchor: { q: 8, r: -4 },
    orientation: 0
  };
  const offBoardPlacement = Game.validateAction(state, placement, "white");
  assert.equal(offBoardPlacement.valid, false);
  assert.match(offBoardPlacement.reason, /on the board/);

  placement.orientation = 1;
  assert.equal(Game.validateAction(state, placement, "white").valid, true);
  assert.equal(Game.applyAction(state, placement, "white").valid, true);

  const offBoardRotation = Game.validateAction(state, {
    type: "move",
    pieceId: "W-line-middle-0",
    anchor: { q: 8, r: -4 },
    orientation: 0
  }, "white");
  assert.equal(offBoardRotation.valid, false);
  assert.match(offBoardRotation.reason, /on the board/);
});

test("actions cannot be applied out of turn", function () {
  const state = Game.createInitialState();
  const result = Game.applyAction(state, {
    type: "place",
    pieceId: "B-line-middle-0",
    anchor: { q: -5, r: 3 },
    orientation: 0
  }, "black");
  assert.equal(result.valid, false);
  assert.match(result.reason, /your turn/);
});

test("the computer's opening placement avoids every central-hex space", function () {
  const state = Game.createInitialState();
  const action = Game.chooseComputerAction(state, "white");
  assert.ok(action);
  assert.equal(action.type, "place");
  const validation = Game.validateAction(state, action, "white");
  assert.equal(validation.valid, true, validation.reason);
  assert.equal(validation.cells.some(function (cellKey) { return Game.CENTER[cellKey]; }), false);
});

test("the neural computer player returns reproducible legal moves", function () {
  const state = Game.createInitialState();
  const player = ComputerPlayers.PLAYERS["connection-neural-1"];
  const first = player.chooseAction(state, "white", {
    random: Tournament.createRandom(12345)
  });

  const second = player.chooseAction(state, "white", {
    random: Tournament.createRandom(12345)
  });
  assert.deepEqual(first, second);
  assert.equal(Game.validateAction(state, first, "white").valid, true);
});

test("best neural player dispatches the saved player and search options", function (context) {
  const greedy = ComputerPlayers.PLAYERS["connection-neural-1"];
  const search = ComputerPlayers.PLAYERS["connection-neural-search-1"];
  const best = ComputerPlayers.PLAYERS["connection-neural-best"];
  const greedyCall = context.mock.method(greedy, "chooseAction", function () { return "greedy"; });
  const searchCall = context.mock.method(search, "chooseAction", function () { return "search"; });
  const state = Game.createInitialState();
  assert.equal(best.chooseAction(state, "white", {}), "greedy");
  const options = { activePlayerId: search.id, rootWidth: 6, searchDepth: 5, nodeLimit: 500 };
  assert.equal(best.chooseAction(state, "white", options), "search");
  assert.equal(greedyCall.mock.calls.length, 1);
  assert.equal(searchCall.mock.calls[0].arguments[2], options);
  assert.throws(function () {
    best.chooseAction(state, "white", { activePlayerId: "unknown" });
  }, /Invalid active neural player/);
});

test("the normalized finalist uses its default model and full search budget", function (context) {
  const search = ComputerPlayers.PLAYERS["connection-neural-search-1"];
  const saved = ComputerPlayers.PLAYERS["connection-neural-normalized-search-4-6-1000"];
  const searchCall = context.mock.method(search, "chooseAction", function () { return "search"; });
  const state = Game.createInitialState();
  const random = function () { return 0.5; };
  assert.equal(Game.chooseComputerAction(state, "white", {
    playerId: saved.id, rootWidth: 1, searchDepth: 1, nodeLimit: 1,
    nodeBudgetOnly: false, random: random
  }), "search");
  const [actualState, player, options] = searchCall.mock.calls[0].arguments;
  assert.equal(actualState, state);
  assert.equal(player, "white");
  assert.deepEqual(
    { rootWidth: options.rootWidth, searchDepth: options.searchDepth, nodeLimit: options.nodeLimit,
      nodeBudgetOnly: options.nodeBudgetOnly, checkImmediateWins: options.checkImmediateWins,
      checkImmediateDefenses: options.checkImmediateDefenses,
      checkForcingThreats: options.checkForcingThreats,
      random: options.random },
    { rootWidth: 4, searchDepth: 6, nodeLimit: 1000, nodeBudgetOnly: true,
      checkImmediateWins: true, checkImmediateDefenses: true,
      checkForcingThreats: true, random: random }
  );
  assert.equal(crypto.createHash("sha256").update(JSON.stringify(options.model)).digest("hex"),
    "11aad5785c39e4feb6cdf9b4597051699626ffe5cfdfbe47f7a815dec760dc30");
});

test("Best AI and its tuning players use supplied models", function (context) {
  const search = ComputerPlayers.PLAYERS["connection-neural-search-1"];
  const best = ComputerPlayers.PLAYERS["connection-neural-normalized-search-4-6-1000"];
  const call = context.mock.method(search, "chooseAction", function () { return "search"; });
  const model = best.getModel();
  model.hiddenWeights[0][0] += 1;
  for (const role of ["baseline", "candidate"]) {
    const tuningPlayer = ComputerPlayers.PLAYERS[best.id + "-tuning-" + role];
    assert.equal(tuningPlayer.hidden, true);
    tuningPlayer.chooseAction({}, "white", {
      model: model, rootWidth: 1, searchDepth: 1, nodeLimit: 1
    });
    const options = call.mock.calls.at(-1).arguments[2];
    assert.equal(options.model, model);
    assert.equal(options.rootWidth, 4);
    assert.equal(options.searchDepth, 6);
    assert.equal(options.nodeLimit, 1000);
    assert.equal(options.checkImmediateWins, true);
    assert.equal(options.checkImmediateDefenses, true);
    assert.equal(options.checkForcingThreats, true);
  }
  best.chooseAction({}, "white", { model: model });
  assert.equal(call.mock.calls.at(-1).arguments[2].model, model);
  assert.notDeepEqual(best.getModel(), model);
});

test("the normalized finalist finds an immediate win omitted by sampled candidates", function () {
  const state = Game.createInitialState();
  const moves = [
    ["W-line-end-0", 3, 0, 0], ["B-angle-middle-0", 6, 0, 1],
    ["W-line-end-1", 5, -1, 5], ["B-angle-end-b-0", 7, -2, 1],
    ["W-triangle-0", 7, -4, 4], ["B-line-end-0", 2, 1, 0],
    ["W-line-middle-0", -1, 3, 0], ["B-line-middle-0", 0, 4, 2],
    ["W-line-end-2", -3, 3, 2], ["B-angle-middle-1", -6, 6, 5],
    ["W-line-end-3", 1, 2, 0], ["B-angle-end-a-0", -2, 5, 2],
    ["W-line-middle-1", -7, 5, 0], ["B-angle-end-b-0", 4, 1, 5, "move"],
    ["W-triangle-1", 1, -3, 5], ["B-angle-end-b-1", 6, -5, 1]
  ];
  moves.forEach(function ([pieceId, q, r, orientation, type]) {
    const result = Game.applyAction(state, {
      type: type || "place", pieceId: pieceId, anchor: { q: q, r: r }, orientation: orientation
    }, state.turn);
    assert.equal(result.valid, true, result.reason);
  });
  const sampled = ComputerPlayerShared.generateCandidates(state, "white", Tournament.createRandom(1));
  assert.equal(sampled.some(function (action) {
    const trial = Game.cloneState(state);
    Game.applyAction(trial, action, "white");
    return trial.winner === "white";
  }), false);
  const before = Game.cloneState(state);
  const action = ComputerPlayers.PLAYERS["connection-neural-normalized-search-4-6-1000"]
    .chooseAction(state, "white", { random: Tournament.createRandom(1) });
  assert.deepEqual(state, before);
  assert.equal(Game.applyAction(state, action, "white").valid, true);
  assert.equal(state.winner, "white");
});

test("the normalized finalist finds a defense outside its losing shortlist", function () {
  const state = Game.createInitialState();
  const moves = [
    ["W-angle-middle-0", 4, 0, 0], ["B-angle-end-b-0", 4, 2, 2],
    ["W-line-end-0", 3, 2, 1], ["B-line-end-0", 3, 5, 3],
    ["W-triangle-0", 4, 3, 0], ["B-line-middle-0", -1, 6, 5],
    ["W-line-end-1", 3, -1, 4], ["B-line-end-1", -8, 7, 0],
    ["W-line-end-2", -3, 2, 3], ["B-angle-end-a-0", -5, 7, 0],
    ["W-line-end-3", 5, 0, 0], ["B-line-middle-1", -7, 3, 1],
    ["W-angle-end-a-0", -6, -2, 0], ["B-line-end-2", -6, 4, 2],
    ["W-angle-end-a-1", -5, 0, 0], ["B-angle-end-b-1", -6, 1, 0],
    ["W-line-end-2", -1, 0, 3, "move"]
  ];
  moves.forEach(function ([pieceId, q, r, orientation, type]) {
    const result = Game.applyAction(state, {
      type: type || "place", pieceId: pieceId, anchor: { q: q, r: r }, orientation: orientation
    }, state.turn);
    assert.equal(result.valid, true, result.reason);
  });
  const before = Game.cloneState(state);
  for (const seed of [1, 2, 3]) {
    const action = ComputerPlayers.PLAYERS["connection-neural-normalized-search-4-6-1000"]
      .chooseAction(state, "black", { random: Tournament.createRandom(seed) });
    assert.deepEqual(state, before);
    const trial = Game.cloneState(state);
    const result = Game.applyAction(trial, action, "black");
    assert.equal(result.valid, true, result.reason);
    assert.equal(ComputerPlayerShared.findImmediateWinningAction(trial, "white"), null);
  }
});

test("defense fallback considers moves outside the sampled candidates", function (context) {
  const state = Game.createInitialState();
  const unsafe = {
    type: "place", pieceId: "W-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0
  };
  const safe = {
    type: "place", pieceId: "W-line-middle-0", anchor: { q: 5, r: -3 }, orientation: 0
  };
  const unsafeState = Game.cloneState(state);
  assert.equal(Game.applyAction(unsafeState, unsafe, "white").valid, true);
  const features = ComputerPlayerShared.extractPositionFeatures(unsafeState, "white");
  context.mock.method(ComputerPlayerShared, "rankActions", function (position) {
    return position === state ? [{ action: unsafe, state: unsafeState, features: features }] : [];
  });
  let candidates = [unsafe, safe];
  const generate = context.mock.method(ComputerPlayerShared, "generateCandidates", function () {
    return candidates;
  });
  context.mock.method(ComputerPlayerShared, "findImmediateWinningAction", function (position) {
    return position.lastAction && position.lastAction.anchor.r === 0 ? { type: "win" } : null;
  });
  const action = ComputerPlayers.PLAYERS["connection-neural-search-1"].chooseAction(state, "white", {
    random: Tournament.createRandom(1), rootWidth: 1, searchDepth: 2, nodeLimit: 1,
    checkImmediateWins: true, checkImmediateDefenses: true
  });
  assert.deepEqual(action, safe);
  assert.equal(generate.mock.calls[0].arguments[3], true);
  candidates = [unsafe];
  assert.deepEqual(ComputerPlayers.PLAYERS["connection-neural-search-1"].chooseAction(state, "white", {
    random: Tournament.createRandom(1), rootWidth: 1, searchDepth: 2, nodeLimit: 1,
    checkImmediateWins: true, checkImmediateDefenses: true
  }), unsafe);
});

test("complete candidate generation includes legal moves omitted by sampling", function () {
  const state = Game.createInitialState();
  const sampled = ComputerPlayerShared.generateCandidates(state, "white", Tournament.createRandom(1));
  const all = ComputerPlayerShared.generateCandidates(state, "white", Tournament.createRandom(1), true);
  const sampledKeys = new Set(sampled.map(JSON.stringify));
  assert.ok(all.length > 700);
  const extra = all.find(function (action) { return !sampledKeys.has(JSON.stringify(action)); });
  assert.ok(extra);
  assert.equal(Game.validateAction(state, extra, "white").valid, true);
});

test("the immediate-win check finds placements and does not invent an opening win", function () {
  const initial = Game.createInitialState();
  assert.equal(ComputerPlayerShared.findImmediateWinningAction(initial, "white"), null);
  const state = createBlackConnectionThreatState("black");
  const action = ComputerPlayerShared.findImmediateWinningAction(state, "black");
  assert.equal(action.type, "place");
  assert.equal(Game.applyAction(state, action, "black").valid, true);
  assert.equal(state.winner, "black");
});

test("the immediate-win check finds a connection by stacking over an opponent", function () {
  const state = Game.createInitialState();
  state.turn = "black";
  place(state, "black", "B-triangle-0", 1, -4, 0);
  state.turn = "black";
  state.inventory.black = [];
  oneSpaceFromConnectionPath.forEach(function (cellKey, index) {
    state.stacks[cellKey].push({
      id: "path-" + index, owner: cellKey === "0,1" ? "white" : "black", level: 0
    });
  });
  state.stacks["0,0"].push({ id: "support", owner: "white", level: 0 });
  const action = ComputerPlayerShared.findImmediateWinningAction(state, "black");
  const result = Game.applyAction(state, action, "black");
  assert.equal(result.valid, true, result.reason);
  assert.equal(result.piece.level, 1);
  assert.equal(state.winner, "black");
});

test("the immediate-win check handles the final placement's space-control tiebreaker", function () {
  const state = Game.createInitialState();
  state.inventory.white = ["W-triangle-0"];
  state.inventory.black = ["B-triangle-0"];
  state.stacks["0,0"].push({ id: "control", owner: "white", level: 0 });
  const action = ComputerPlayerShared.findImmediateWinningAction(state, "white");
  const result = Game.applyAction(state, action, "white");
  assert.equal(result.valid, true, result.reason);
  assert.equal(result.outcome.winner, "white");
  assert.deepEqual(result.outcome.score, { white: 1, black: 0 });
});

test("neural search recognizes an opponent's immediate win beyond its sampled replies", function (context) {
  const search = ComputerPlayers.PLAYERS["connection-neural-search-1"];
  const state = Game.createInitialState();
  const unsafe = Game.cloneState(state);
  const safe = Game.cloneState(state);
  unsafe.turn = "black";
  safe.turn = "black";
  const features = ComputerPlayerShared.extractPositionFeatures(state, "white");
  const unsafeAction = { type: "unsafe" };
  const safeAction = { type: "safe" };
  context.mock.method(ComputerPlayerShared, "rankActions", function (position) {
    return position === state ? [
      { action: unsafeAction, state: unsafe, features: features },
      { action: safeAction, state: safe, features: features }
    ] : [];
  });
  const check = context.mock.method(ComputerPlayerShared, "findImmediateWinningAction",
    function (position) { return position === unsafe ? { type: "winning-reply" } : null; });
  const action = search.chooseAction(state, "white", {
    random: Tournament.createRandom(1), rootWidth: 2, searchDepth: 2,
    nodeLimit: 4, checkImmediateWins: true
  });
  assert.equal(action, safeAction);
  assert.ok(check.mock.calls.some(function (call) {
    return call.arguments[0] === unsafe && call.arguments[1] === "black";
  }));
});

test("defense survives an incomplete search iteration", function (context) {
  const search = ComputerPlayers.PLAYERS["connection-neural-search-1"];
  const state = Game.createInitialState();
  const unsafe = Game.cloneState(state);
  const safe = Game.cloneState(state);
  unsafe.turn = "black";
  safe.turn = "black";
  const features = ComputerPlayerShared.extractPositionFeatures(state, "white");
  const unsafeAction = { type: "unsafe" };
  const safeAction = { type: "safe" };
  context.mock.method(ComputerPlayerShared, "rankActions", function (position) {
    return position === state ? [
      { action: unsafeAction, state: unsafe, features: features },
      { action: safeAction, state: safe, features: features }
    ] : [];
  });
  context.mock.method(ComputerPlayerShared, "findImmediateWinningAction",
    function (position) { return position === unsafe ? { type: "win" } : null; });
  assert.equal(search.chooseAction(state, "white", {
    random: Tournament.createRandom(1), rootWidth: 2, searchDepth: 2, nodeLimit: 1,
    checkImmediateWins: true, checkImmediateDefenses: true
  }), safeAction);
});

test("neural-guided search makes deterministic legal moves and takes immediate wins", function () {
  const player = ComputerPlayers.PLAYERS["connection-neural-search-1"];
  function choose(state) {
    return player.chooseAction(state, state.turn, {
      random: Tournament.createRandom(123),
      rootWidth: 2,
      searchDepth: 2,
      nodeLimit: 4
    });
  }
  const initial = Game.createInitialState();
  const first = choose(initial);
  assert.deepEqual(first, choose(initial));
  assert.equal(Game.validateAction(initial, first, "white").valid, true);
  const winningState = createBlackConnectionThreatState("black");
  assert.equal(Game.applyAction(winningState, choose(winningState), "black").valid, true);
  assert.equal(winningState.winner, "black");
  assert.throws(function () {
    player.chooseAction(initial, "white", { nodeLimit: 0 });
  }, /nodeLimit/);
});

test("neural-guided search participates in seeded color-swapped tournaments", async function () {
  const result = await Tournament.run({
    championId: "connection-neural-search-1",
    challengerId: "connection-heuristic-1",
    championOptions: { rootWidth: 1, nodeLimit: 1 },
    pairs: 1,
    maxPlies: 1,
    seed: 33
  });
  assert.equal(result.matches.length, 2);
  assert.deepEqual(result.matches.map(function (match) { return match.championColor; }),
    ["white", "black"]);
  assert.ok(result.matches.every(function (match) { return match.actions.length === 1; }));
});

test("the initial neural model uses the supplied optimized parameters", function () {
  const player = ComputerPlayers.PLAYERS["connection-neural-1"];
  const model = player.createInitialModel();
  assert.equal(model.hiddenWeights[0][2], -0.06710278391838075);
  assert.equal(model.hiddenWeights[1][0], -0.851369401672855);
  assert.equal(model.hiddenWeights[2][1], 1.2358717805473134);
  assert.equal(model.hiddenWeights[2][3], -0.20426242244429887);
  assert.equal(model.hiddenWeights[7][1], -0.04729002313688398);
  assert.equal(model.hiddenWeights[11][0], 0.1568849451839924);
  assert.equal(model.hiddenWeights[0][3], -0.08946945792995394);
  assert.equal(model.hiddenBiases[6], 0.007220263872295622);
  assert.equal(model.hiddenBiases[8], 0.3487731427885592);
  assert.equal(model.outputWeights[2], -423.635277503826);
  assert.equal(model.outputWeights[1], -396.9056746456772);
  assert.equal(model.outputWeights[5], -0.5147894921655762);
  assert.equal(model.outputWeights[8], -0.012022699834778905);
});

test("the neural player honors model overrides and rejects malformed models", function () {
  const player = ComputerPlayers.PLAYERS["connection-neural-1"];
  const model = player.createInitialModel();
  model.hiddenWeights[0][0] = NaN;
  assert.throws(function () {
    player.chooseAction(Game.createInitialState(), "white", { model: model });
  }, /finite/);
});

test("seeded computer choices are repeatable", function () {
  const first = Game.chooseComputerAction(Game.createInitialState(), "white", {
    strategy: "connection-heuristic-2-defense",
    random: Tournament.createRandom(12345)
  });
  const second = Game.chooseComputerAction(Game.createInitialState(), "white", {
    strategy: "connection-heuristic-2-defense",
    random: Tournament.createRandom(12345)
  });
  assert.deepEqual(first, second);
});

test("the two-ply challenger returns repeatable legal moves", function () {
  const player = ComputerPlayers.PLAYERS["connection-search-1"];
  const first = player.chooseAction(Game.createInitialState(), "white", {
    random: Tournament.createRandom(54321)
  });
  const second = player.chooseAction(Game.createInitialState(), "white", {
    random: Tournament.createRandom(54321)
  });
  assert.deepEqual(first, second);
  assert.equal(Game.validateAction(Game.createInitialState(), first, "white").valid, true);
});

test("the three-ply challenger returns repeatable legal moves", function () {
  const player = ComputerPlayers.PLAYERS["connection-search-2"];
  const first = player.chooseAction(Game.createInitialState(), "white", {
    random: Tournament.createRandom(67890)
  });
  const second = player.chooseAction(Game.createInitialState(), "white", {
    random: Tournament.createRandom(67890)
  });
  assert.deepEqual(first, second);
  assert.equal(Game.validateAction(Game.createInitialState(), first, "white").valid, true);
});

test("the four-ply challenger returns repeatable legal moves", function () {
  const player = ComputerPlayers.PLAYERS["connection-search-3"];
  const first = player.chooseAction(Game.createInitialState(), "white", {
    random: Tournament.createRandom(67891)
  });
  const second = player.chooseAction(Game.createInitialState(), "white", {
    random: Tournament.createRandom(67891)
  });
  assert.deepEqual(first, second);
  assert.equal(Game.validateAction(Game.createInitialState(), first, "white").valid, true);
});

test("the two-ply challenger takes an immediate connection win", function () {
  const state = createBlackConnectionThreatState("black");
  const action = ComputerPlayers.PLAYERS["connection-search-1"].chooseAction(state, "black", {
    random: Tournament.createRandom(123)
  });
  const result = Game.applyAction(state, action, "black");
  assert.equal(result.valid, true, result.reason);
  assert.equal(state.winner, "black");
});

test("the three-ply challenger takes and blocks immediate connection wins", function () {
  const player = ComputerPlayers.PLAYERS["connection-search-2"];
  const winningState = createBlackConnectionThreatState("black");
  const winningAction = player.chooseAction(winningState, "black", {
    random: Tournament.createRandom(123)
  });
  assert.equal(Game.applyAction(winningState, winningAction, "black").valid, true);
  assert.equal(winningState.winner, "black");

  const blockingState = createBlackConnectionThreatState("white");
  const blockingAction = player.chooseAction(blockingState, "white", {
    random: Tournament.createRandom(1)
  });
  assert.equal(Game.applyAction(blockingState, blockingAction, "white").valid, true);
  const blackCanWin = ComputerPlayerShared.generateCandidates(
    blockingState,
    "black",
    Tournament.createRandom(789)
  ).some(function (reply) {
    const trial = Game.cloneState(blockingState);
    const result = Game.applyAction(trial, reply, "black");
    return result.valid && trial.winner === "black";
  });
  assert.equal(blackCanWin, false);
});

test("the two-ply challenger blocks an immediate connection win", function () {
  const state = createBlackConnectionThreatState("white");
  const action = ComputerPlayers.PLAYERS["connection-search-1"].chooseAction(state, "white", {
    random: Tournament.createRandom(1)
  });
  const result = Game.applyAction(state, action, "white");
  assert.equal(result.valid, true, result.reason);

  const blackWinningReplies = ComputerPlayerShared.generateCandidates(
    state,
    "black",
    Tournament.createRandom(789)
  ).filter(function (reply) {
    const trial = Game.cloneState(state);
    const applied = Game.applyAction(trial, reply, "black");
    return applied.valid && trial.winner === "black";
  });
  assert.equal(blackWinningReplies.length, 0);
});

test("the three-ply challenger runs in seeded tournaments under a new engine version", async function () {
  const result = await Tournament.run({
    championId: "connection-heuristic-1",
    challengerId: "connection-search-2",
    pairs: 1,
    seed: 24680,
    maxPlies: 1
  });
  assert.equal(result.engineVersion, "6");
  assert.equal(result.challengerId, "connection-search-2");
  assert.equal(result.matches.length, 2);
  assert.deepEqual(result.matches.map(function (match) {
    return match.championColor;
  }).sort(), ["black", "white"]);
});

test("tournament pairs swap colors and replay deterministically", async function () {
  const options = {
    championId: "connection-heuristic-1",
    challengerId: "connection-heuristic-2-defense",
    pairs: 1,
    seed: 9876,
    maxPlies: 4
  };
  const first = await Tournament.run(options);
  const second = await Tournament.run(options);
  assert.deepEqual(first.matches.map(function (match) {
    return {
      seed: match.seed,
      championColor: match.championColor,
      status: match.status,
      interruptedReason: match.interruptedReason,
      plies: match.plies,
      winnerId: match.winnerId,
      result: match.result
    };
  }), second.matches.map(function (match) {
    return {
      seed: match.seed,
      championColor: match.championColor,
      status: match.status,
      interruptedReason: match.interruptedReason,
      plies: match.plies,
      winnerId: match.winnerId,
      result: match.result
    };
  }));
  assert.deepEqual(first.matches.map(function (match) { return match.championColor; }), [
    "white", "black"
  ]);
  assert.equal(first.matches.every(function (match) {
    return match.status === "interrupted" && match.interruptedReason === "ply-limit";
  }), true);
  assert.equal(first.summary.interrupted, 2);
  assert.equal(first.matches.every(function (match) {
    return match.actions.length === 4 &&
      match.actions[0].controller === "computer" &&
      match.winMethod === "unfinished";
  }), true);
  assert.equal(first.matches.every(function (match) {
    return typeof match.startedAt === "string" && typeof match.endedAt === "string";
  }), true);
  assert.equal(first.matches.every(function (match) {
    return match.plyDurationsMs.length === match.plies &&
      match.plyDurationsMs.every(function (duration) {
        return Number.isFinite(duration) && duration >= 0;
      });
  }), true);
});

test("comparison summaries show median per-ply time and ignore games with no plies", function () {
  const summary = Tournament.summarize([
    { status: "completed", durationMs: 100, plies: 2, plyDurationsMs: [10, 40] },
    { status: "completed", durationMs: 1000, plies: 2, plyDurationsMs: [20, 30] },
    { status: "interrupted", durationMs: 50, plies: 0, plyDurationsMs: [] }
  ], "champion", "challenger");
  assert.equal(summary.medianPlyDurationMs, 25);
  assert.equal(Tournament.summarize([
    { status: "interrupted", durationMs: 50, plies: 0, plyDurationsMs: [] }
  ], "champion", "challenger").medianPlyDurationMs, null);
});

test("tournament win methods distinguish connection and central control", async function () {
  assert.equal(Tournament.getWinMethod({ winner: "white", score: null }), "connection");
  assert.equal(Tournament.getWinMethod({
    winner: "black", score: { white: 4, black: 5 }
  }), "central-control");
  assert.equal(Tournament.getWinMethod({ winner: null, score: { white: 4, black: 4 } }), "draw");
  assert.equal(Tournament.getWinMethod(null), "unfinished");
  assert.equal(Tournament.MAX_PAIRS, 1000);
  await assert.rejects(Tournament.run({ pairs: 1001 }), /between 1 and 1000/);
});

test("comparison analysis uses color-swapped pairs and recommends more samples when unclear", function () {
  const challenger = "connection-heuristic-2-defense";
  const champion = "connection-heuristic-1";
  function makeMatch(pairIndex, color, winnerId) {
    return {
      pairIndex: pairIndex,
      championColor: color,
      status: "completed",
      winnerId: winnerId
    };
  }
  const fivePairs = [];
  for (let pairIndex = 0; pairIndex < 5; pairIndex += 1) {
    fivePairs.push(
      makeMatch(pairIndex, "white", challenger),
      makeMatch(pairIndex, "black", challenger)
    );
  }
  fivePairs.push(makeMatch(5, "white", challenger));

  const uncertain = Tournament.analyzeComparison(fivePairs, champion, challenger);
  assert.equal(uncertain.completedPairs, 5);
  assert.equal(uncertain.excludedPairs, 1);
  assert.equal(uncertain.challengerFavoredPairs, 5);
  assert.equal(uncertain.pValue, 0.0625);
  assert.equal(uncertain.status, "inconclusive");
  assert.ok(uncertain.recommendedTotalPairs > uncertain.completedPairs);
  assert.ok(uncertain.targetDecisivePairs > 100);

  const sixPairs = fivePairs.slice(0, 10).concat([
    makeMatch(5, "white", challenger),
    makeMatch(5, "black", challenger)
  ]);
  const conclusive = Tournament.analyzeComparison(sixPairs, champion, challenger);
  assert.equal(conclusive.status, "challenger-better");
  assert.equal(conclusive.pValue, 0.03125);

  const balanced = Tournament.analyzeComparison([
    makeMatch(0, "white", challenger),
    makeMatch(0, "black", champion)
  ], champion, challenger);
  assert.equal(balanced.tiedPairs, 1);
  assert.equal(balanced.decisivePairs, 0);
  assert.equal(balanced.pValue, null);

  const championPairs = sixPairs.map(function (match) {
    return Object.assign({}, match, { winnerId: champion });
  });
  assert.equal(
    Tournament.analyzeComparison(championPairs, champion, challenger).status,
    "champion-better"
  );
});

test("sequential analysis uses pair scores and an anytime-valid confidence sequence", function () {
  const challenger = "connection-heuristic-2-defense";
  const champion = "connection-heuristic-1";
  const firstSeedList = Tournament.createPairSeeds(12345, 50);
  assert.deepEqual(Tournament.createPairSeeds(12345, 50), firstSeedList);
  assert.equal(new Set(firstSeedList).size, firstSeedList.length);
  const pair = [
    { championColor: "white", status: "completed", winnerId: challenger },
    { championColor: "black", status: "completed", winnerId: champion }
  ];
  assert.equal(Tournament.scoreCompletedPair(pair, champion, challenger), 0.5);
  assert.equal(Tournament.scoreCompletedPair(pair.slice(0, 1), champion, challenger), null);
  const history = Tournament.buildSequentialHistory([
    { pairIndex: 0, championColor: "white", status: "completed", winnerId: challenger },
    { pairIndex: 0, championColor: "black", status: "completed", winnerId: challenger },
    { pairIndex: 1, championColor: "white", status: "interrupted", winnerId: null },
    { pairIndex: 1, championColor: "black", status: "completed", winnerId: champion },
    { pairIndex: 2, championColor: "white", status: "completed", winnerId: champion },
    { pairIndex: 2, championColor: "black", status: "completed", winnerId: champion }
  ], champion, challenger, 3);
  assert.deepEqual(history.map(function (point) { return point.examinedPairs; }), [0, 1, 2, 3]);
  assert.equal(history[1].challengerScore, 1);
  assert.equal(history[2].completedPairs, 1);
  assert.equal(history[2].upperBound, history[1].upperBound);
  assert.equal(history[3].challengerScore, 0.5);

  const balanced = Tournament.analyzeSequentialScores(new Array(20).fill(0.5));
  assert.equal(balanced.status, "monitoring");
  assert.ok(balanced.lowerBound <= 0.5);
  assert.ok(balanced.upperBound >= 0.5);
  assert.equal(balanced.challengerScore, 0.5);

  const challengerWins = Tournament.analyzeSequentialScores(new Array(100).fill(1));
  assert.equal(challengerWins.status, "challenger-better");
  assert.ok(challengerWins.lowerBound > 0.5);

  const championWins = Tournament.analyzeSequentialScores(new Array(100).fill(0));
  assert.equal(championWins.status, "champion-better");
  assert.ok(championWins.upperBound < 0.5);

  const capped = Tournament.analyzeSequentialScores(new Array(20).fill(0.5), {
    stopReason: "maximum-pairs"
  });
  assert.equal(capped.status, "inconclusive");
  assert.equal(capped.stopReason, "maximum-pairs");
  assert.throws(function () {
    Tournament.analyzeSequentialScores([1.1]);
  }, /between 0 and 1/);
});

test("only moves along a straight line are accepted", function () {
  const state = Game.createInitialState();
  const pieceId = "W-line-middle-0";
  place(state, "white", pieceId, 5, -3, 0);
  const invalid = Game.validateAction(state, {
    type: "move",
    pieceId: pieceId,
    anchor: { q: 6, r: -2 },
    orientation: 0
  }, "white");
  assert.equal(invalid.valid, false);
  assert.match(invalid.reason, /straight line/);
});

test("a piece can jump onto a friendly piece and covers the piece beneath", function () {
  const state = Game.createInitialState();
  place(state, "white", "W-line-middle-0", 3, 2, 0);
  state.turn = "white";
  place(state, "white", "W-line-middle-1", 0, 5, 0);
  state.turn = "white";

  const action = {
    type: "move",
    pieceId: "W-line-middle-1",
    anchor: { q: 3, r: 2 },
    orientation: 0
  };
  const validation = Game.validateAction(state, action, "white");
  assert.equal(validation.valid, true, validation.reason);
  const result = Game.applyAction(state, action, "white");
  assert.equal(result.valid, true);
  assert.equal(state.pieces[action.pieceId].level, 1);
  assert.equal(Game.pieceIsMovable(state, state.pieces["W-line-middle-0"]), false);
  assert.equal(Game.getTop(state, "3,2").id, action.pieceId);
});

test("a piece cannot jump onto an opponent's piece", function () {
  const state = Game.createInitialState();
  state.turn = "black";
  place(state, "black", "B-line-middle-0", 3, 2, 0);
  place(state, "white", "W-line-middle-0", 0, 5, 0);
  const invalid = Game.validateAction(state, {
    type: "move",
    pieceId: "W-line-middle-0",
    anchor: { q: 3, r: 2 },
    orientation: 0
  }, "white");
  assert.equal(invalid.valid, false);
  assert.match(invalid.reason, /own piece/);
});

test("straight pieces can bridge a gap between equal-height supports", function () {
  const state = Game.createInitialState();
  place(state, "white", "W-line-end-0", -5, 4, 0);
  state.stacks["0,4"].push({ id: "support-a", owner: "white", level: 0 });
  state.stacks["2,4"].push({ id: "support-b", owner: "black", level: 0 });
  const action = {
    type: "move",
    pieceId: "W-line-end-0",
    anchor: { q: 0, r: 4 },
    orientation: 0
  };
  const validation = Game.validateAction(state, action, "white");
  assert.equal(validation.valid, true, validation.reason);
  assert.equal(validation.level, 1);
});

test("a visible connection between opposite sides wins", function () {
  const state = Game.createInitialState();
  const starts = Game.SIDES[0][0];
  const targets = Object.create(null);
  Game.SIDES[0][1].forEach(function (key) { targets[key] = true; });
  const queue = starts.slice();
  const parents = Object.create(null);
  starts.forEach(function (key) { parents[key] = null; });
  let end = null;
  for (let index = 0; index < queue.length && !end; index += 1) {
    const key = queue[index];
    if (targets[key]) {
      end = key;
      break;
    }
    Game.BOARD_BY_KEY[key].neighbors.forEach(function (neighbor) {
      if (parents[neighbor] !== undefined) return;
      parents[neighbor] = key;
      queue.push(neighbor);
    });
  }
  assert.ok(end);
  const path = [];
  for (let key = end; key; key = parents[key]) path.push(key);
  path.forEach(function (key, index) {
    state.stacks[key].push({ id: "path-" + index, owner: "white", level: 0 });
  });
  assert.equal(Game.getOutcome(state).winner, "white");
});

test("the space-control tiebreaker starts when either player runs out of reserve pieces", function () {
  for (const player of ["white", "black"]) {
    const state = Game.createInitialState();
    assert.equal(Game.getOutcome(state).result, null);
    state.inventory[player] = [];
    state.stacks["0,0"].push({ id: "control", owner: player, level: 0 });
    const outcome = Game.getOutcome(state);
    assert.equal(outcome.winner, player);
    assert.equal(outcome.score[player], 1);
  }
});

test("the space-control tiebreaker counts only central-hexagon spaces", function () {
  const state = Game.createInitialState();
  state.inventory.white = [];
  state.inventory.black = [];
  state.stacks["0,0"].push({ id: "w", owner: "white", level: 0 });
  state.stacks["1,0"].push({ id: "b", owner: "black", level: 0 });
  state.stacks["5,-3"].push({ id: "b-outside-1", owner: "black", level: 0 });
  state.stacks["5,-2"].push({ id: "b-outside-2", owner: "black", level: 0 });
  const outcome = Game.getOutcome(state);
  assert.equal(outcome.winner, null);
  assert.match(outcome.result, /^Draw/);
  assert.deepEqual(outcome.score, { white: 1, black: 1 });
});
