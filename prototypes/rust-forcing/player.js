"use strict";

// Prototype only: the production player continues to use the JavaScript engine.
const fs = require("node:fs");
const path = require("node:path");
const Game = require("../../game.js");
const Shared = require("../../computer-players/shared.js");
const AI = require("../../computer-players/ai.js");
const Neural = require("../../computer-players/neural.js");
const Forcing = require("./index.js");

const wasmPath = path.join(__dirname, "target", "wasm32-unknown-unknown", "release",
  "punct_player.wasm");
let wasm;
let active = false;
const boardIndices = new Map(Game.BOARD.map(function (cell, index) { return [cell.key, index]; }));
const featureNames = Shared.getFeatureKeys();
const footprints = new Map();

function footprint(action, definition) {
  const type = definition.shape + ":" + definition.punctIndex;
  if (!footprints.has(type)) footprints.set(type, new Map());
  const cache = footprints.get(type);
  const key = Game.keyOf(action.anchor.q, action.anchor.r) + ":" + action.orientation;
  if (!cache.has(key)) {
    cache.set(key, Game.translateCells(action.anchor, definition, action.orientation).map(function (cell) {
      const index = boardIndices.get(cell);
      if (index === undefined) throw new Error("Generated action leaves the board.");
      return index;
    }));
  }
  return cache.get(key);
}

function engine() {
  if (!wasm) {
    if (featureNames.length !== 14) throw new Error("The Rust prototype requires 14 neural features.");
    const module = new WebAssembly.Module(fs.readFileSync(wasmPath));
    wasm = new WebAssembly.Instance(module).exports;
  }
  return wasm;
}

function rankActions(state, actor, perspective, weights, random, includeFeatures) {
  random = random || Math.random;
  const candidates = Shared.generateCandidates(state, actor, random);
  if (state.turn !== actor || !candidates.length) return [];

  const pieceIds = new Map();
  function idOf(pieceId) {
    if (!pieceIds.has(pieceId)) pieceIds.set(pieceId, pieceIds.size + 1);
    return pieceIds.get(pieceId);
  }
  const pieces = Object.keys(state.pieces).map(function (pieceId) {
    const piece = state.pieces[pieceId];
    return [idOf(pieceId), piece.owner === "white" ? 1 : 2, piece.level]
      .concat(piece.cells.map(function (cell) { return boardIndices.get(cell); }));
  });
  const surfaceIndices = new Map();
  const surfaces = [];
  const rows = candidates.map(function (action) {
    const lifted = action.type === "move" ? action.pieceId : "";
    if (!surfaceIndices.has(lifted)) {
      surfaceIndices.set(lifted, surfaces.length);
      const owners = [], levels = [], ids = [];
      Game.BOARD.forEach(function (cell) {
        const top = Game.getTop(state, cell.key, lifted || undefined);
        owners.push(top ? (top.owner === "white" ? 1 : 2) : 0);
        levels.push(top ? top.level : -1);
        ids.push(top ? idOf(top.id) : 0);
      });
      surfaces.push(owners.concat(levels, ids));
    }
    const definition = Game.getDefinition(action.pieceId);
    const cells = footprint(action, definition);
    return [surfaceIndices.get(lifted), idOf(action.pieceId)]
      .concat(cells, [definition.punctIndex, action.type === "place" ? 1 : 0]);
  });
  const header = [1, actor === "white" ? 1 : 2, perspective === "white" ? 1 : 2,
    state.inventory.white.length, state.inventory.black.length, pieces.length, surfaces.length, rows.length];
  const inputWords = header.length + pieces.length * 6 + surfaces.length * Game.BOARD.length * 3 +
    rows.length * 7;
  const outputWords = rows.length * 12;
  const instance = engine();
  const pointer = instance.allocate(inputWords + outputWords);
  try {
    const input = new Int32Array(instance.memory.buffer, pointer, inputWords);
    let offset = 0;
    [header, ...pieces, ...surfaces, ...rows].forEach(function (row) {
      input.set(row, offset);
      offset += row.length;
    });
    if (instance.rank(pointer, inputWords, outputWords) !== 0) {
      throw new Error("Rust candidate scorer rejected its input.");
    }
    const output = new Int32Array(instance.memory.buffer, pointer + inputWords * 4, outputWords);
    return candidates.map(function (action, index) {
      const base = index * 12;
      let trial = null;
      let features = null;
      if (output[base]) {
        const remaining = {
          white: state.inventory.white.length, black: state.inventory.black.length
        };
        if (action.type === "place") remaining[actor] -= 1;
        const other = perspective === "white" ? "black" : "white";
        const central = output[base + 7] / 19;
        features = {
          opponentConnection: (output[base + 4] + output[base + 5] + output[base + 6]) / 40,
          ownConnection: (output[base + 1] + output[base + 2] + output[base + 3]) / 40,
          centralSpace: central,
          mobility: output[base + 8] / 18,
          stacking: output[base + 9] / 324,
          opponentBestRoute: output[base + 4] / 40,
          opponentSecondBestRoute: output[base + 5] / 40,
          ownBestRoute: output[base + 1] / 40,
          ownSecondBestRoute: output[base + 2] / 40,
          elevatedSpaces: output[base + 10] / Game.BOARD.length,
          movableElevatedPieces: output[base + 11] / 18,
          remainingPieces: (remaining[perspective] - remaining[other]) / 18,
          centralSpaceOwnReserve: central * remaining[perspective] / 18,
          centralSpaceOpponentReserve: central * remaining[other] / 18
        };
      }
      function applyTo() {
        const next = Game.cloneState(state);
        const applied = Game.applyAction(next, action, actor);
        if (!applied.valid) throw new Error("Generated invalid action: " + applied.reason);
        return next;
      }
      const rankedAction = { action: action, score: 0, unfinished: !!features };
      if (!features) {
        trial = applyTo();
        rankedAction.unfinished = !trial.result;
        if (!trial.winner) features = Shared.extractPositionFeatures(trial, perspective);
      }
      rankedAction.score = features
        ? Shared.evaluateFeatures(features, weights) + random() * 0.4
        : trial.winner === perspective ? 100000 : -100000;
      if (includeFeatures) rankedAction.features = features;
      Object.defineProperty(rankedAction, "state", {
        enumerable: true,
        get: function () {
          if (!trial) trial = applyTo();
          return trial;
        }
      });
      return rankedAction;
    }).sort(function (left, right) { return right.score - left.score; });
  } finally {
    instance.release(pointer, inputWords + outputWords);
  }
}

function rankThreats(state, player) {
  if ((player !== "white" && player !== "black") || state.turn !== player || state.result) {
    throw new Error("A forcing attack requires an unfinished position with the attacker to move.");
  }
  const actions = Shared.generateCandidates(state, player, null, true);
  if (!actions.length) return [];
  const surfaceIndices = new Map();
  const surfaces = [];
  const rows = actions.map(function (action) {
    const lifted = action.type === "move" ? action.pieceId : "";
    if (!surfaceIndices.has(lifted)) {
      surfaceIndices.set(lifted, surfaces.length);
      surfaces.push(Game.BOARD.map(function (cell) {
        const top = Game.getTop(state, cell.key, lifted || undefined);
        return top ? (top.owner === "white" ? 1 : 2) : 0;
      }));
    }
    return [surfaceIndices.get(lifted)]
      .concat(footprint(action, Game.getDefinition(action.pieceId)), action.type === "place" ? 1 : 0);
  });
  const header = [1, player === "white" ? 1 : 2, state.inventory.white.length,
    state.inventory.black.length, surfaces.length, actions.length];
  const inputWords = header.length + surfaces.length * Game.BOARD.length + rows.length * 5;
  const outputWords = rows.length * 3;
  const instance = engine();
  const pointer = instance.allocate(inputWords + outputWords);
  try {
    const input = new Int32Array(instance.memory.buffer, pointer, inputWords);
    let offset = 0;
    [header, ...surfaces, ...rows].forEach(function (row) {
      input.set(row, offset);
      offset += row.length;
    });
    if (instance.rank_threats(pointer, inputWords, outputWords) !== 0) {
      throw new Error("Rust threat scorer rejected its input.");
    }
    const output = new Int32Array(instance.memory.buffer, pointer + inputWords * 4, outputWords);
    const ranked = [];
    actions.forEach(function (action, index) {
      const base = index * 3;
      if (output[base]) {
        ranked.push({ action: action, bestRoute: output[base + 1], connection: output[base + 2] });
      }
    });
    return ranked.sort(function (a, b) {
      return a.bestRoute - b.bestRoute || a.connection - b.connection;
    });
  } finally {
    instance.release(pointer, inputWords + outputWords);
  }
}

function createPredictor(model) {
  model = Neural.validateModel(model);
  const layers = [{ weights: model.hiddenWeights, biases: model.hiddenBiases }]
    .concat(model.extraHiddenLayers || []);
  const encoded = [layers.length];
  layers.forEach(function (layer) {
    encoded.push(layer.weights.length);
    layer.biases.forEach(function (bias) { encoded.push(bias); });
    layer.weights.forEach(function (weights) {
      weights.forEach(function (weight) { encoded.push(weight); });
    });
  });
  encoded.push(model.outputBias);
  model.outputWeights.forEach(function (weight) { encoded.push(weight); });
  const words = 14 + encoded.length;
  const instance = engine();
  const pointer = instance.allocate_f64(words);
  new Float64Array(instance.memory.buffer, pointer, words).set(encoded, 14);
  let released = false;
  return {
    predict: function (features) {
      if (released) throw new Error("The Rust predictor has been released.");
      const input = new Float64Array(instance.memory.buffer, pointer, 14);
      featureNames.forEach(function (name, index) { input[index] = features[name]; });
      return instance.predict(pointer, words);
    },
    release: function () {
      if (released) throw new Error("The Rust predictor has already been released.");
      instance.release_f64(pointer, words);
      released = true;
    }
  };
}

function chooseAction(state, player, options) {
  if (active) throw new Error("The Rust prototype does not support reentrant decisions.");
  active = true;
  const originalRank = Shared.rankActions;
  const originalForcing = Shared.analyzeForcingWinningAction;
  const originalPredict = Neural.predict;
  const predictors = new Map();
  try {
    Shared.rankActions = rankActions;
    Shared.analyzeForcingWinningAction = function (position, actor, limit) {
      return Forcing.analyzeWithRanking(position, actor, limit, rankThreats);
    };
    Neural.predict = function (features, model) {
      if (!model || typeof model !== "object") return originalPredict(features, model);
      if (!predictors.has(model)) predictors.set(model, createPredictor(model));
      return predictors.get(model).predict(features);
    };
    return AI.chooseAction(state, player, options);
  } finally {
    Shared.rankActions = originalRank;
    Shared.analyzeForcingWinningAction = originalForcing;
    Neural.predict = originalPredict;
    predictors.forEach(function (predictor) { predictor.release(); });
    active = false;
  }
}

module.exports = {
  rankActions: rankActions, rankThreats: rankThreats,
  createPredictor: createPredictor, chooseAction: chooseAction
};
