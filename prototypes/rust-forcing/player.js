(function (root, factory) {
  "use strict";
  const isNode = typeof module !== "undefined" && module.exports;
  const api = factory(
    isNode ? require("../../game.js") : root.PunctGame,
    isNode ? require("../../computer-players/shared.js") : root.PunctComputerPlayerShared,
    isNode ? require("../../computer-players/ai.js")
      : root.PunctComputerPlayerModules["connection-neural-normalized-search-4-6-1000"],
    isNode ? require("../../computer-players/neural.js")
      : root.PunctComputerPlayerModules["connection-neural-1"],
    isNode ? require("./index.js") : root.PunctRustForcing,
    isNode ? require("node:fs") : null,
    isNode ? require("node:path").join(__dirname, "punct_player.wasm") : null
  );
  if (isNode) module.exports = api;
  else root.PunctRustPlayer = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Game, Shared, AI, Neural, Forcing, fs, wasmPath) {
  "use strict";

let wasm;
let wasmBytes;
let active = false;
let searchRandom = null;
const boardIndices = new Map(Game.BOARD.map(function (cell, index) { return [cell.key, index]; }));
const featureNames = Shared.getFeatureKeys();
const footprints = new Map();
const pieceKinds = {
  "straight:1": 0, "straight:0": 1, "angle:1": 2,
  "angle:0": 3, "angle:2": 4, "triangle:0": 5
};

function kindOf(pieceId) {
  const definition = Game.getDefinition(pieceId);
  const kind = pieceKinds[definition.shape + ":" + definition.punctIndex];
  if (kind === undefined) throw new Error("Unsupported piece type in Rust prototype.");
  return kind;
}

function selectAnchors(owners, random, includeAll) {
  const anchors = [];
  const selected = new Set();
  function addAnchor(cell) {
    if (!selected.has(cell.key)) {
      selected.add(cell.key);
      anchors.push(boardIndices.get(cell.key));
    }
  }
  if (includeAll) {
    Game.BOARD.forEach(addAnchor);
  } else if (!owners.some(Boolean)) {
    Game.BOARD.slice().sort(function () { return random() - 0.5; }).slice(0, 30).forEach(addAnchor);
  } else {
    Game.BOARD.forEach(function (cell) {
      const isEdge = Math.max(Math.abs(cell.q), Math.abs(cell.r), Math.abs(cell.q + cell.r)) === 8;
      const isNear = cell.neighbors.some(function (key) { return !!owners[boardIndices.get(key)]; });
      if (isEdge || isNear) addAnchor(cell);
    });
    Game.BOARD.filter(function (cell, index) {
      return !owners[index] && !selected.has(cell.key);
    }).sort(function () { return random() - 0.5; }).slice(0, 20).forEach(addAnchor);
  }
  return anchors;
}

function generateCandidates(state, player, random, includeAll) {
  random = random || Math.random;
  const owners = [], levels = [];
  Game.BOARD.forEach(function (cell) {
    const top = Game.getTop(state, cell.key);
    owners.push(top ? (top.owner === "white" ? 1 : 2) : 0);
    levels.push(top ? top.level : -1);
  });
  const anchors = selectAnchors(owners, random, includeAll);
  const kinds = new Set();
  const representatives = [];
  state.inventory[player].forEach(function (pieceId) {
    const kind = kindOf(pieceId);
    if (!kinds.has(kind)) {
      kinds.add(kind);
      representatives.push({ id: pieceId, kind: kind });
    }
  });
  const moving = [];
  Object.keys(state.pieces).forEach(function (pieceId) {
    const piece = state.pieces[pieceId];
    if (piece.owner !== player || !Game.pieceIsMovable(state, piece)) return;
    const liftedOwners = owners.slice(), liftedLevels = levels.slice();
    piece.cells.forEach(function (key) {
      const index = boardIndices.get(key);
      const top = Game.getTop(state, key, pieceId);
      liftedOwners[index] = top ? (top.owner === "white" ? 1 : 2) : 0;
      liftedLevels[index] = top ? top.level : -1;
    });
    moving.push({
      id: pieceId, kind: kindOf(pieceId),
      anchor: boardIndices.get(Game.keyOf(piece.anchor.q, piece.anchor.r)),
      owners: liftedOwners, levels: liftedLevels
    });
  });
  const header = [1, player === "white" ? 1 : 2, includeAll ? 1 : 0, anchors.length,
    representatives.length, moving.length];
  const inputWords = header.length + anchors.length + representatives.length + Game.BOARD.length * 2 +
    moving.length * (2 + Game.BOARD.length * 2);
  const maxActions = includeAll
    ? (anchors.length * representatives.length + moving.length * 97) * 6
    : 700;
  const outputWords = maxActions * 4;
  const instance = engine();
  const pointer = instance.allocate(inputWords + outputWords);
  try {
    const input = new Int32Array(instance.memory.buffer, pointer, inputWords);
    let offset = 0;
    function write(row) { input.set(row, offset); offset += row.length; }
    write(header);
    write(anchors);
    write(representatives.map(function (piece) { return piece.kind; }));
    write(owners);
    write(levels);
    moving.forEach(function (piece) {
      write([piece.anchor, piece.kind]);
      write(piece.owners);
      write(piece.levels);
    });
    const count = instance.generate_moves(pointer, inputWords, outputWords);
    if (count < 0 || count > maxActions) throw new Error("Rust move generator rejected its input.");
    const output = new Int32Array(instance.memory.buffer, pointer + inputWords * 4, count * 4);
    return Array.from({ length: count }, function (_, index) {
      const base = index * 4;
      const moved = output[base] === 1;
      const piece = (moved ? moving : representatives)[output[base + 1]];
      const cell = Game.BOARD[output[base + 2]];
      if (!piece || !cell) throw new Error("Rust move generator returned an invalid action.");
      return {
        type: moved ? "move" : "place", pieceId: piece.id,
        anchor: { q: cell.q, r: cell.r }, orientation: output[base + 3]
      };
    });
  } finally {
    instance.release(pointer, inputWords + outputWords);
  }
}

function encodePositionPieces(state) {
  const placed = Object.keys(state.pieces);
  const ids = placed.concat(state.inventory.white, state.inventory.black);
  const rows = ids.map(function (id, index) {
    const piece = state.pieces[id];
    const owner = id[0] === "W" ? 1 : 2;
    if (index >= placed.length) return [kindOf(id), owner, -1, 0, 0, 0, 0, 0];
    const anchor = boardIndices.get(Game.keyOf(piece.anchor.q, piece.anchor.r));
    const cells = piece.cells.map(function (cell) { return boardIndices.get(cell); });
    if (anchor === undefined || cells.some(function (cell) { return cell === undefined; })) {
      throw new Error("Invalid piece position in Rust tactical input.");
    }
    return [kindOf(id), owner, anchor, piece.orientation, piece.level].concat(cells);
  });
  return { placed: placed, ids: ids, rows: rows };
}

function runTactics(state, player, operation, limit) {
  const { placed, ids, rows } = encodePositionPieces(state);
  const header = [1, operation, player === "white" ? 1 : 2, state.turn === "white" ? 1 : 2,
    placed.length, state.inventory.white.length, state.inventory.black.length, limit || 0];
  const inputWords = header.length + rows.length * 8;
  const instance = engine();
  const pointer = instance.allocate(inputWords + 6);
  try {
    const input = new Int32Array(instance.memory.buffer, pointer, inputWords);
    input.set(header);
    rows.forEach(function (row, index) { input.set(row, header.length + index * 8); });
    if (instance.tactics(pointer, inputWords, 6) !== 0) {
      throw new Error("Rust tactical engine rejected its input.");
    }
    const output = new Int32Array(instance.memory.buffer, pointer + inputWords * 4, 6);
    if (operation === 2) return !!output[0];
    let action = null;
    if (output[0]) {
      const pieceId = ids[output[3]];
      const cell = Game.BOARD[output[4]];
      if (!pieceId || !cell) throw new Error("Rust tactical engine returned an invalid action.");
      action = {
        type: output[2] ? "move" : "place", pieceId: pieceId,
        anchor: { q: cell.q, r: cell.r }, orientation: output[5]
      };
    }
    return operation === 3 ? { action: action, checked: output[1] } : action;
  } finally {
    instance.release(pointer, inputWords + 6);
  }
}

function findImmediateWinningAction(state, player) {
  return runTactics(state, player, 1, 0);
}

function hasUnavoidableImmediateWin(state, player, refutations) {
  if ((player !== "white" && player !== "black") ||
      state.turn !== (player === "white" ? "black" : "white") || state.result) {
    throw new Error("A forcing threat requires an unfinished position with the defender to move.");
  }
  if (refutations !== undefined) throw new Error("External refutation lists are not supported by the Rust prototype.");
  return runTactics(state, player, 2, 0);
}

function findForcedWin(state, player, limit) {
  if ((player !== "white" && player !== "black") || state.turn !== player || state.result) {
    throw new Error("A forced win requires an unfinished position with the attacker to move.");
  }
  if (!Number.isInteger(limit) || limit < 1) throw new Error("The forced-win limit must be a positive integer.");
  return runTactics(state, player, 3, limit);
}

function analyzeFastForcingThreat(state, player) {
  const immediate = findImmediateWinningAction(state, player);
  if (immediate) return { status: "confirmed", attack: immediate, checked: 0, total: null };
  const result = findForcedWin(state, player, 64);
  return {
    status: result.action ? "confirmed" : "unknown",
    attack: result.action,
    checked: result.checked,
    total: null
  };
}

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
    const bytes = fs ? fs.readFileSync(wasmPath) : wasmBytes;
    if (!bytes) throw new Error("The Rust player WebAssembly module has not been loaded.");
    const module = new WebAssembly.Module(bytes);
    wasm = new WebAssembly.Instance(module, { env: {
      sample_anchors: function (ownersPointer, anchorsPointer) {
        if (!searchRandom) throw new Error("No active Rust search random source.");
        const owners = Array.from(new Int32Array(wasm.memory.buffer, ownersPointer, Game.BOARD.length));
        const anchors = selectAnchors(owners, searchRandom, false);
        new Int32Array(wasm.memory.buffer, anchorsPointer, anchors.length).set(anchors);
        return anchors.length;
      },
      random_values: function (pointer, count) {
        if (!searchRandom) throw new Error("No active Rust search random source.");
        const values = Array.from({ length: count }, function () { return searchRandom(); });
        new Float64Array(wasm.memory.buffer, pointer, count).set(values);
      }
    } }).exports;
  }
  return wasm;
}

function initialize(bytes) {
  if (wasm || wasmBytes) throw new Error("The Rust player is already initialized.");
  if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes)) {
    throw new Error("The Rust player requires WebAssembly bytes.");
  }
  wasmBytes = bytes;
  engine();
}

function rankActions(state, actor, perspective, weights, random, includeFeatures, includeAll) {
  random = random || Math.random;
  const candidates = Shared.generateCandidates(state, actor, random, includeAll);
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

function encodeModel(model) {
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
  return encoded;
}

function createPredictor(model) {
  model = Neural.validateModel(model);
  const encoded = encodeModel(model);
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

function createSearchBackend(state, player, options, searchParameters) {
  const model = Neural.validateModel(options.model || AI.getModel());
  const parameters = searchParameters || AI.getSearchParameters(options);
  if (!parameters.nodeBudgetOnly && typeof options.random !== "function") {
    throw new Error("The Rust search requires a seeded or node-budget-only decision.");
  }
  const { placed, ids, rows } = encodePositionPieces(state);
  const idIndices = new Map(ids.map(function (id, index) { return [id, index]; }));
  const header = [state.turn === "white" ? 1 : 2, placed.length, state.inventory.white.length,
    state.inventory.black.length, player === "white" ? 1 : 2, parameters.searchWidth,
    parameters.nodeLimit, parameters.checkImmediateWins ? 1 : 0, parameters.heuristicWidth];
  const words = header.concat(...rows);
  const encoded = encodeModel(model);
  const names = { earlyElevation: 0, coverableElevation: 1, lateCenter: 2 };
  const weights = [];
  Object.keys(parameters.heuristicWeights || {}).forEach(function (name) {
    if (names[name] === undefined) throw new Error("Unsupported Rust search heuristic: " + name);
    weights.push(names[name], parameters.heuristicWeights[name]);
  });
  const instance = engine();
  const input = instance.allocate(words.length);
  const modelPointer = instance.allocate_f64(encoded.length + weights.length);
  let context;
  try {
    new Int32Array(instance.memory.buffer, input, words.length).set(words);
    new Float64Array(instance.memory.buffer, modelPointer, encoded.length + weights.length)
      .set(encoded.concat(weights));
    context = instance.create_search(input, words.length, modelPointer, encoded.length,
      modelPointer + encoded.length * 8, weights.length);
    if (!context) throw new Error("Rust search rejected its input.");
  } finally {
    instance.release(input, words.length);
    instance.release_f64(modelPointer, encoded.length + weights.length);
  }
  const outputWords = 48;
  const outputPointer = instance.allocate_f64(outputWords);
  const random = options.random || Math.random;
  let nodes = 0;
  function encodeAction(action) {
    const piece = action && idIndices.get(action.pieceId);
    const anchor = action && boardIndices.get(Game.keyOf(action.anchor.q, action.anchor.r));
    if (!action || piece === undefined || anchor === undefined) {
      throw new Error("Rust search received an invalid root action.");
    }
    return [action.type === "move" ? 1 : 0, piece, anchor, action.orientation];
  }
  return {
    iterate: function (actions, maxDepth) {
      const inputWords = actions.length * 4;
      const outputWords = 4 + Math.max(0, maxDepth - 1) * (2 + actions.length * 3);
      const input = instance.allocate(inputWords);
      const outputPointer = instance.allocate_f64(outputWords);
      try {
        const encodedActions = actions.flatMap(encodeAction);
        new Int32Array(instance.memory.buffer, input, inputWords).set(encodedActions);
        searchRandom = random;
        try {
          if (instance.search_iterations(context, input, actions.length, maxDepth,
            outputPointer, outputWords) !== 0) {
            throw new Error("Rust search rejected its root actions.");
          }
        } finally {
          searchRandom = null;
        }
        const output = new Float64Array(instance.memory.buffer, outputPointer, outputWords);
        nodes = output[2];
        const result = { bestIndex: output[0], completedDepth: output[1], iterations: [] };
        let offset = 4;
        for (let iteration = 0; iteration < output[3]; iteration += 1) {
          const entry = { depth: output[offset], scores: [] };
          const count = output[offset + 1];
          offset += 2;
          for (let index = 0; index < count; index += 1) {
            entry.scores.push({ action: actions[output[offset]], score: output[offset + 1],
              exact: !!output[offset + 2] });
            offset += 3;
          }
          result.iterations.push(entry);
        }
        return result;
      } finally {
        instance.release(input, inputWords);
        instance.release_f64(outputPointer, outputWords);
      }
    },
    search: function (position, depth, alpha, beta, ply) {
      const action = position.lastAction;
      if (ply !== 1) {
        throw new Error("Rust search requires a root successor.");
      }
      const encodedAction = encodeAction(action);
      searchRandom = random;
      try {
        if (instance.search_root(context, ...encodedAction, depth, alpha, beta,
          ply, outputPointer, outputWords) !== 0) {
          throw new Error("Rust search rejected its root action.");
        }
      } finally {
        searchRandom = null;
      }
      const output = new Float64Array(instance.memory.buffer, outputPointer, outputWords);
      nodes = output[1];
      if (!output[0]) return { complete: false };
      const line = [];
      for (let index = 0; index < output[3]; index += 1) {
        const offset = 4 + index * 4;
        const cell = Game.BOARD[output[offset + 2]];
        line.push({ type: output[offset] ? "move" : "place", pieceId: ids[output[offset + 1]],
          anchor: { q: cell.q, r: cell.r }, orientation: output[offset + 3] });
      }
      return { complete: true, score: output[2], line: line };
    },
    nodes: function () { return nodes; },
    clear: function () { nodes = 0; instance.reset_search(context); },
    release: function () {
      instance.release_search(context);
      instance.release_f64(outputPointer, outputWords);
    }
  };
}

function chooseAction(state, player, options) {
  if (active) throw new Error("The Rust prototype does not support reentrant decisions.");
  options = options || {};
  if (options.experimentalFastForcingThreats !== undefined &&
      typeof options.experimentalFastForcingThreats !== "boolean") {
    throw new Error("experimentalFastForcingThreats must be a boolean.");
  }
  if (options.experimentalRootAll !== undefined && typeof options.experimentalRootAll !== "boolean") {
    throw new Error("experimentalRootAll must be a boolean.");
  }
  active = true;
  const originalRank = Shared.rankActions;
  const originalForcing = Shared.analyzeForcingWinningAction;
  const originalGenerate = Shared.generateCandidates;
  const originalImmediate = Shared.findImmediateWinningAction;
  const originalUnavoidable = Shared.hasUnavoidableImmediateWin;
  const originalForced = Shared.findForcedWin;
  const originalPredict = Neural.predict;
  const predictors = new Map();
  let searchBackend;
  try {
    Shared.rankActions = function (position, actor, perspective, weights, random, includeFeatures) {
      return rankActions(position, actor, perspective, weights, random, includeFeatures,
        options.experimentalRootAll === true && position === state);
    };
    Shared.generateCandidates = generateCandidates;
    Shared.findImmediateWinningAction = findImmediateWinningAction;
    Shared.hasUnavoidableImmediateWin = hasUnavoidableImmediateWin;
    Shared.findForcedWin = findForcedWin;
    Shared.analyzeForcingWinningAction = function (position, actor, limit) {
      return options.experimentalFastForcingThreats !== false
        ? analyzeFastForcingThreat(position, actor)
        : Forcing.analyzeWithRanking(position, actor, limit, rankThreats);
    };
    Neural.predict = function (features, model) {
      if (!model || typeof model !== "object") return originalPredict(features, model);
      if (!predictors.has(model)) predictors.set(model, createPredictor(model));
      return predictors.get(model).predict(features);
    };
    searchBackend = createSearchBackend(state, player, options);
    return AI.chooseAction(state, player, Object.assign({}, options, {
      prototypeSearchBackend: searchBackend
    }));
  } finally {
    Shared.rankActions = originalRank;
    Shared.generateCandidates = originalGenerate;
    Shared.findImmediateWinningAction = originalImmediate;
    Shared.hasUnavoidableImmediateWin = originalUnavoidable;
    Shared.findForcedWin = originalForced;
    Shared.analyzeForcingWinningAction = originalForcing;
    Neural.predict = originalPredict;
    predictors.forEach(function (predictor) { predictor.release(); });
    if (searchBackend) searchBackend.release();
    active = false;
  }
}

return {
  generateCandidates: generateCandidates, rankActions: rankActions, rankThreats: rankThreats,
  findImmediateWinningAction: findImmediateWinningAction, hasUnavoidableImmediateWin: hasUnavoidableImmediateWin,
  findForcedWin: findForcedWin, createPredictor: createPredictor, createSearchBackend: createSearchBackend,
  chooseAction: chooseAction, initialize: initialize
};
});
