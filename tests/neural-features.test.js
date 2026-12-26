"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const Game = require("../game.js");
const NeuralPlayer = require("../computer-players/neural.js");
const Shared = require("../computer-players/shared.js");
const Tuner = require("../tune-weights.js");

test("neural features exclude legal-action and immediate-win counts", function () {
  const features = Shared.extractPositionFeatures(Game.createInitialState(), "white");
  assert.deepEqual(Object.keys(features), NeuralPlayer.getInputNames());
  assert.equal(NeuralPlayer.getInputNames().length, 14);
  assert.equal(Object.values(features).every(Number.isFinite), true);
});

test("reserve interactions and elevated control are perspective-normalized", function () {
  const state = Game.createInitialState();
  const centerCell = Object.keys(Game.CENTER)[0];
  state.stacks[centerCell].push({
    id: "test-elevated-piece",
    owner: "white",
    level: 2
  });
  state.inventory.white.splice(0, 2);
  state.inventory.black.splice(0, 1);

  const features = Shared.extractPositionFeatures(state, "white");
  assert.equal(features.centralSpace, 1 / 19);
  assert.equal(features.elevatedSpaces, 1 / Game.BOARD.length);
  assert.equal(features.stacking, 2 / 324);
  assert.equal(features.remainingPieces, -1 / 18);
  assert.equal(features.centralSpaceOwnReserve, (1 / 19) * (16 / 18));
  assert.equal(features.centralSpaceOpponentReserve, (1 / 19) * (17 / 18));
});

test("elevated movable pieces contribute to stack control and mobility", function () {
  const state = Game.createInitialState();
  const lowerId = "W-line-middle-0";
  const upperId = "W-line-middle-1";
  const definition = Game.getDefinition(lowerId);
  const anchor = { q: 5, r: -4 };
  const cells = Game.translateCells(anchor, definition, 0);
  const lowerPiece = {
    id: lowerId,
    owner: "white",
    shape: definition.shape,
    punctIndex: definition.punctIndex,
    bridgeIndex: definition.bridgeIndex,
    anchor: anchor,
    orientation: 0,
    cells: cells,
    level: 0
  };
  state.inventory.white.splice(state.inventory.white.indexOf(lowerId), 1);
  state.pieces[lowerId] = lowerPiece;
  cells.forEach(function (cellKey) {
    state.stacks[cellKey].push({ id: lowerId, owner: "white", level: 0 });
  });
  const upperPiece = Object.assign({}, lowerPiece, { id: upperId, level: 1 });
  state.inventory.white.splice(state.inventory.white.indexOf(upperId), 1);
  state.pieces[upperId] = upperPiece;
  cells.forEach(function (cellKey) {
    state.stacks[cellKey].push({ id: upperId, owner: "white", level: 1 });
  });

  const features = Shared.extractPositionFeatures(state, "white");
  assert.equal(features.elevatedSpaces, 3 / Game.BOARD.length);
  assert.equal(features.movableElevatedPieces, 1 / 18);
  assert.equal(features.mobility, 1 / 18);
});

function placePiece(state, pieceId, anchor, orientation, level) {
  const owner = pieceId[0] === "W" ? "white" : "black";
  const definition = Game.getDefinition(pieceId);
  const cells = Game.translateCells(anchor, definition, orientation);
  state.inventory[owner].splice(state.inventory[owner].indexOf(pieceId), 1);
  state.pieces[pieceId] = {
    id: pieceId, owner: owner, shape: definition.shape, punctIndex: definition.punctIndex,
    bridgeIndex: definition.bridgeIndex, anchor: anchor, orientation: orientation,
    cells: cells, level: level
  };
  cells.forEach(function (cellKey) {
    state.stacks[cellKey].push({ id: pieceId, owner: owner, level: level });
  });
}

test("ranked moves match positions built by the rules engine", function () {
  const Tournament = require("../tournament.js");
  const random = Tournament.createRandom(41);
  let state = Game.createInitialState();
  let stacked = 0;
  let finished = 0;

  function checkRanking() {
    ["white", "black"].forEach(function (perspective) {
      Shared.rankActions(state, state.turn, perspective, null, random, true).forEach(function (move, index) {
        if (index % 19) return;
        const expected = Game.cloneState(state);
        const applied = Game.applyAction(expected, move.action, state.turn);
        assert.equal(applied.valid, true, applied.reason);
        if (applied.piece.level > 0) stacked += 1;
        if (expected.result) finished += 1;
        assert.equal(move.unfinished, !expected.result);
        assert.deepEqual(move.features,
          expected.winner ? null : Shared.extractPositionFeatures(expected, perspective));
        assert.deepEqual(move.state, expected);
      });
    });
  }

  while (state.moveCount < 32) {
    if (state.moveCount % 10 === 1) checkRanking();
    const moves = Shared.generateCandidates(state, state.turn, random);
    const boardMoves = moves.filter(function (action) { return action.type === "move"; });
    const choices = boardMoves.length && state.moveCount % 3 === 0 ? boardMoves : moves;
    let trial;
    do {
      trial = Game.cloneState(state);
      Game.applyAction(trial, choices[Math.floor(random() * choices.length)], state.turn);
    } while (trial.result);
    state = trial;
  }
  state.inventory[state.turn].length = 1;
  checkRanking();
  assert.ok(stacked > 0);
  assert.ok(finished > 0);
});

test("only elevated spaces the opponent can legally cover count as coverable", function () {
  const state = Game.createInitialState();
  placePiece(state, "W-line-end-0", { q: 3, r: 0 }, 0, 0);
  placePiece(state, "W-line-end-1", { q: 3, r: 0 }, 0, 1);
  placePiece(state, "B-line-end-0", { q: 6, r: 0 }, 1, 0);
  placePiece(state, "B-line-end-1", { q: 6, r: 0 }, 1, 1);
  assert.equal(Shared.extractHeuristicFeatures(state, "white").coverableElevation, 0);

  placePiece(state, "B-line-middle-0", { q: 6, r: -4 }, 0, 0);
  const covering = {
    type: "move", pieceId: "B-line-middle-0", anchor: { q: 6, r: 0 }, orientation: 0
  };
  assert.equal(Game.validateAction(state, covering, "black").valid, false);
  placePiece(state, "B-triangle-0", { q: 6, r: -3 }, 5, 0);
  placePiece(state, "B-line-end-2", { q: 6, r: -6 }, 0, 0);

  function legallyCoverable(color) {
    const position = Game.cloneState(state);
    position.turn = color;
    const spaces = new Set();
    Shared.generateCandidates(position, color, null, true).forEach(function (action) {
      const placement = Game.validateAction(position, action, color);
      placement.cells.forEach(function (cellKey) {
        const top = Game.getTop(position, cellKey);
        if (top && top.owner !== color && top.level > 0) spaces.add(cellKey);
      });
    });
    return spaces.size;
  }
  const expected = legallyCoverable("black") - legallyCoverable("white");
  assert.notEqual(expected, 0);
  assert.equal(Shared.extractHeuristicFeatures(state, "white").coverableElevation, expected);
  assert.equal(Shared.extractHeuristicFeatures(state, "black").coverableElevation, -expected);
});

test("early elevation fades out and late center control fades in as reserves shrink", function () {
  const state = Game.createInitialState();
  const centerCell = Object.keys(Game.CENTER)[0];
  state.stacks[centerCell].push({ id: "test-elevated-piece", owner: "white", level: 1 });
  let features = Shared.extractHeuristicFeatures(state, "white");
  assert.ok(Math.abs(features.earlyElevation - 0.4) < 1e-12);
  assert.equal(features.lateCenter, 0);
  assert.ok(Shared.extractHeuristicFeatures(state, "black").earlyElevation < 0);

  state.inventory.white.length = 2;
  state.inventory.black.length = 10;
  features = Shared.extractHeuristicFeatures(state, "white");
  assert.equal(features.earlyElevation, 0);
  assert.equal(features.lateCenter, 0.75);
  assert.equal(Shared.extractHeuristicFeatures(state, "black").lateCenter, -0.75);
});

test("legacy five-input neural models expand without changing old weights", function () {
  const current = NeuralPlayer.createInitialModel();
  const legacy = {
    hiddenWeights: current.hiddenWeights.map(function (weights) {
      return weights.slice(0, 5);
    }),
    hiddenBiases: current.hiddenBiases.slice(),
    outputWeights: current.outputWeights.slice(),
    outputBias: current.outputBias
  };

  const migrated = NeuralPlayer.validateModel(legacy);
  migrated.hiddenWeights.forEach(function (weights, index) {
    assert.equal(weights.length, 14);
    assert.deepEqual(weights.slice(0, 5), legacy.hiddenWeights[index]);
    assert.equal(weights.slice(5).every(function (weight) { return weight === 0; }), true);
  });
  const candidates = Tuner.createNeuralCandidates(30, 5678, legacy);
  assert.ok(candidates.some(function (candidate) {
    return candidate.changedParameters.some(function (change) {
      return change.name.includes("centralSpaceOwnReserve");
    });
  }));
  candidates.forEach(function (candidate) {
    assert.equal(candidate.model.hiddenWeights[0].length, 14);
  });
});

test("18-input models discard only removed features and retain other weights", function () {
  const current = NeuralPlayer.createInitialModel();
  const legacy = {
    hiddenWeights: current.hiddenWeights.map(function (weights, unit) {
      return weights.map(function (_, index) { return unit * 100 + index; })
        .slice(0, 9)
        .concat([9001, 9002, 9003, 9004])
        .concat(Array.from({ length: 5 }, function (_, index) {
          return unit * 100 + index + 9;
        }));
    }),
    hiddenBiases: current.hiddenBiases.slice(),
    outputWeights: current.outputWeights.slice(),
    outputBias: current.outputBias
  };
  const migrated = NeuralPlayer.validateModel(legacy);
  migrated.hiddenWeights.forEach(function (weights, unit) {
    assert.deepEqual(weights, Array.from({ length: 14 }, function (_, index) {
      return unit * 100 + index;
    }));
  });
  assert.equal(legacy.hiddenWeights[0].length, 18);
  assert.deepEqual(migrated.hiddenBiases, legacy.hiddenBiases);
  assert.deepEqual(migrated.outputWeights, legacy.outputWeights);
  assert.equal(migrated.outputBias, legacy.outputBias);

  const candidates = Tuner.createNeuralCandidates(1, 5678, legacy);
  assert.equal(candidates[0].model.hiddenWeights[0].length, 14);
});

test("wide and deep neural models evaluate each layer and validate its shape", function () {
  const features = Object.fromEntries(NeuralPlayer.getInputNames().map(function (name) {
    return [name, 0];
  }));
  features.opponentConnection = 2;
  const model = {
    hiddenWeights: [
      [1].concat(new Array(13).fill(0)),
      [-1].concat(new Array(13).fill(0)),
      new Array(14).fill(0)
    ],
    hiddenBiases: [0, 0, 1],
    extraHiddenLayers: [{
      weights: [[2, 1, -1], [0, 1, 0]],
      biases: [0, 3]
    }],
    outputWeights: [4, -1],
    outputBias: 0.5
  };
  assert.equal(NeuralPlayer.predict(features, model), 9.5);
  const malformed = structuredClone(model);
  malformed.extraHiddenLayers[0].weights[0].pop();
  assert.throws(function () { NeuralPlayer.validateModel(malformed); }, /consistent finite/);
  const candidates = Tuner.createNeuralCandidates(30, 5678, model);
  assert.ok(candidates.some(function (candidate) {
    return candidate.changedParameters.some(function (change) {
      return change.name.startsWith("extraHiddenLayers[0]");
    });

  }));
  assert.equal(NeuralPlayer.predict(features, model), 9.5);
  candidates.forEach(function (candidate) {
    assert.ok(Number.isFinite(NeuralPlayer.predict(features, candidate.model)));
  });
});

test("model initialization is seeded and output normalization preserves predictions", function () {
  const Tournament = require("../tournament.js");
  const features = Shared.extractPositionFeatures(Game.createInitialState(), "white");
  const first = NeuralPlayer.createModel([32, 16], Tournament.createRandom(123), "he");
  const second = NeuralPlayer.createModel([32, 16], Tournament.createRandom(123), "he");
  assert.deepEqual(first, second);
  assert.equal(first.hiddenWeights.length, 32);
  assert.equal(first.extraHiddenLayers[0].weights.length, 16);
  assert.ok(Number.isFinite(NeuralPlayer.predict(features, first)));
  assert.throws(function () {
    NeuralPlayer.createModel([0], Tournament.createRandom(1), "he");
  }, /hidden layers/);

  const baseline = NeuralPlayer.createInitialModel();
  const normalized = NeuralPlayer.normalizeOutputWeights(baseline);
  assert.ok(normalized.outputWeights.every(function (weight) { return Math.abs(weight) <= 1; }));
  const variedFeatures = Object.fromEntries(NeuralPlayer.getInputNames().map(function (name, index) {
    return [name, (index - 7) / 10];
  }));
  [features, variedFeatures].forEach(function (input) {
    assert.ok(Math.abs(NeuralPlayer.predict(input, baseline) -
      NeuralPlayer.predict(input, normalized)) < 1e-10);
  });
  first.outputWeights[0] = -50;
  const normalizedDeep = NeuralPlayer.normalizeOutputWeights(first);
  assert.ok(Math.abs(NeuralPlayer.predict(variedFeatures, first) -
    NeuralPlayer.predict(variedFeatures, normalizedDeep)) < 1e-10);
  assert.ok(Math.abs(baseline.outputWeights[0]) > 1);
});
