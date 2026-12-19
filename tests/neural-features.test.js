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
