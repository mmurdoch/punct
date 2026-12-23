"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const Game = require("../game.js");
const ComputerPlayers = require("../computer-players/index.js");
const Shared = require("../computer-players/shared.js");
const Tournament = require("../tournament.js");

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

test("no legal defense stops the fork after ply 23", { skip: exhaustiveOnly }, function () {
  const position = positionAfter(23);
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
