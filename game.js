(function (root) {
  "use strict";

  const DIRECTIONS = [
    [1, 0], [0, 1], [-1, 1], [-1, 0], [0, -1], [1, -1]
  ];
  const SIDE_SPECS = [
    ["q", 8, "q", -8],
    ["r", 8, "r", -8],
    ["s", 8, "s", -8]
  ];
  const BOARD = [];
  const BOARD_BY_KEY = Object.create(null);
  const DISTANCES = Object.create(null);

  function keyOf(q, r) {
    return q + "," + r;
  }

  function isBoardCell(q, r) {
    if (Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) > 8) return false;
    const corners = [[8, 0], [0, 8], [-8, 8], [-8, 0], [0, -8], [8, -8]];
    return !corners.some(function (corner) {
      return corner[0] === q && corner[1] === r;
    });
  }

  for (let q = -8; q <= 8; q += 1) {
    for (let r = -8; r <= 8; r += 1) {
      if (!isBoardCell(q, r)) continue;
      const cell = { q: q, r: r, key: keyOf(q, r) };
      BOARD.push(cell);
      BOARD_BY_KEY[cell.key] = cell;
    }
  }

  BOARD.forEach(function (cell) {
    const neighbors = [];
    DIRECTIONS.forEach(function (direction) {
      const neighbor = BOARD_BY_KEY[keyOf(cell.q + direction[0], cell.r + direction[1])];
      if (neighbor) neighbors.push(neighbor.key);
    });
    cell.neighbors = neighbors;
  });

  const SIDES = SIDE_SPECS.map(function (spec) {
    const axis = spec[0];
    const positive = spec[1];
    const oppositeAxis = spec[2];
    const negative = spec[3];
    return [
      BOARD.filter(function (cell) {
        return (axis === "s" ? cell.q + cell.r : cell[axis]) === positive;
      }).map(function (cell) { return cell.key; }),
      BOARD.filter(function (cell) {
        return (oppositeAxis === "s" ? cell.q + cell.r : cell[oppositeAxis]) === negative;
      }).map(function (cell) { return cell.key; })
    ];
  });

  const BOARD_INDEX_BY_KEY = Object.create(null);
  BOARD.forEach(function (cell, index) { BOARD_INDEX_BY_KEY[cell.key] = index; });
  const NEIGHBOR_INDICES = BOARD.map(function (cell) {
    return cell.neighbors.map(function (neighborKey) { return BOARD_INDEX_BY_KEY[neighborKey]; });
  });
  const SIDE_INDICES = SIDES.map(function (sides) {
    const targets = new Uint8Array(BOARD.length);
    sides[1].forEach(function (cellKey) { targets[BOARD_INDEX_BY_KEY[cellKey]] = 1; });
    return {
      starts: sides[0].map(function (cellKey) { return BOARD_INDEX_BY_KEY[cellKey]; }),
      targets: targets
    };
  });

  const CENTER = Object.create(null);
  BOARD.forEach(function (cell) {
    if (Math.max(Math.abs(cell.q), Math.abs(cell.r), Math.abs(cell.q + cell.r)) <= 2) {
      CENTER[cell.key] = true;
    }
  });

  BOARD.forEach(function (source) {
    const distances = Object.create(null);
    const queue = [source.key];
    distances[source.key] = 0;
    for (let index = 0; index < queue.length; index += 1) {
      const current = BOARD_BY_KEY[queue[index]];
      current.neighbors.forEach(function (neighborKey) {
        if (distances[neighborKey] !== undefined) return;
        distances[neighborKey] = distances[current.key] + 1;
        queue.push(neighborKey);
      });
    }
    DISTANCES[source.key] = distances;
  });

  function makeDefinitions() {
    const definitions = [];
    function addCopies(shape, punctIndex, bridgeIndex, count, label) {
      for (let index = 0; index < count; index += 1) {
        definitions.push({
          id: label + "-" + index,
          shape: shape,
          punctIndex: punctIndex,
          bridgeIndex: bridgeIndex
        });
      }
    }
    addCopies("straight", 1, 1, 2, "line-middle");
    addCopies("straight", 0, 1, 4, "line-end");
    addCopies("angle", 1, 1, 2, "angle-middle");
    addCopies("angle", 0, 1, 2, "angle-end-a");
    addCopies("angle", 2, 1, 2, "angle-end-b");
    addCopies("triangle", 0, null, 6, "triangle");
    return definitions;
  }

  const DEFINITIONS = makeDefinitions();
  const DEFINITION_BY_ID = Object.create(null);
  DEFINITIONS.forEach(function (definition) {
    DEFINITION_BY_ID[definition.id] = definition;
  });

  function rotateAxial(point, turns) {
    let q = point[0];
    let r = point[1];
    for (let index = 0; index < turns; index += 1) {
      const nextQ = -r;
      r = q + r;
      q = nextQ;
    }
    return [q, r];
  }

  function offsetsFor(definition, orientation) {
    const d0 = [1, 0];
    const d1 = [0, 1];
    let offsets;
    if (definition.shape === "straight") {
      offsets = definition.punctIndex === 1
        ? [[-1, 0], [0, 0], [1, 0]]
        : [[0, 0], [1, 0], [2, 0]];
    } else if (definition.shape === "angle") {
      const endA = [0, 0];
      const middle = d0;
      const endB = [1, 1];
      const chain = [endA, middle, endB];
      const punct = chain[definition.punctIndex];
      offsets = chain.map(function (point) {
        return [point[0] - punct[0], point[1] - punct[1]];
      });
    } else {
      const triangle = [[0, 0], d0, d1];
      const punct = triangle[definition.punctIndex];
      offsets = triangle.map(function (point) {
        return [point[0] - punct[0], point[1] - punct[1]];
      });
    }
    return offsets.map(function (point) {
      return rotateAxial(point, orientation % 6);
    });
  }

  function makeCellStacks() {
    const stacks = Object.create(null);
    BOARD.forEach(function (cell) {
      stacks[cell.key] = [];
    });
    return stacks;
  }

  function createInitialState() {
    const inventory = { white: [], black: [] };
    inventory.white = DEFINITIONS.map(function (definition) { return "W-" + definition.id; });
    inventory.black = DEFINITIONS.map(function (definition) { return "B-" + definition.id; });
    return {
      stacks: makeCellStacks(),
      pieces: Object.create(null),
      inventory: inventory,
      turn: "white",
      moveCount: 0,
      winner: null,
      result: null,
      lastAction: null
    };
  }

  function getDefinition(pieceId) {
    return DEFINITION_BY_ID[pieceId.slice(2)];
  }

  function getTop(state, cellKey, ignoredPieceId) {
    const stack = state.stacks[cellKey];
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      if (stack[index].id !== ignoredPieceId) return stack[index];
    }
    return null;
  }

  function pieceIsMovable(state, piece) {
    return piece.cells.every(function (cellKey) {
      const top = getTop(state, cellKey);
      return top && top.id === piece.id;
    });
  }

  function translateCells(anchor, definition, orientation) {
    return offsetsFor(definition, orientation).map(function (offset) {
      return keyOf(anchor.q + offset[0], anchor.r + offset[1]);
    });
  }

  // Spaces are labelled like the physical board: a letter for the column (A-Q, left to right)
  // and a number for the diagonal row (1-17, bottom to top). Stored coordinates stay axial (q, r).
  const COLUMN_LETTERS = "ABCDEFGHIJKLMNOPQ";

  function labelOf(q, r) {
    return COLUMN_LETTERS.charAt(r + 8) + (q + r + 9);
  }

  function labelOfKey(cellKey) {
    const coordinates = cellKey.split(",");
    return labelOf(Number(coordinates[0]), Number(coordinates[1]));
  }

  function describePieceLocation(definition, anchor, orientation) {
    const cells = translateCells(anchor, definition, orientation).map(labelOfKey);
    const punct = cells[definition.punctIndex];
    let details;
    if (definition.shape === "angle" && definition.punctIndex !== 1) {
      details = "PÜNCT end " + (definition.punctIndex === 0 ? "A " : "B ") + punct +
        "; bend " + cells[1] + "; other end " + cells[definition.punctIndex === 0 ? 2 : 0];
    } else {
      const others = cells.filter(function (_, index) { return index !== definition.punctIndex; });
      details = (definition.shape === "angle" ? "PÜNCT at bend " : "PÜNCT ") + punct +
        "; other dots " + others.join(" and ");
    }
    return details + "; orientation " + (orientation + 1) + "/6";
  }

  function alignedMove(from, to) {
    const dq = to.q - from.q;
    const dr = to.r - from.r;
    if (dq === 0 && dr === 0) return true;
    return DIRECTIONS.some(function (direction) {
      for (let distance = 1; distance <= 16; distance += 1) {
        if (direction[0] * distance === dq && direction[1] * distance === dr) return true;
      }
      return false;
    });
  }

  function validateAction(state, action, player) {
    if (!action || (action.type !== "place" && action.type !== "move")) {
      return { valid: false, reason: "Choose a placement or a move." };
    }
    if (player !== "white" && player !== "black") {
      return { valid: false, reason: "Unknown player." };
    }
    if (!action.anchor || !Number.isInteger(action.anchor.q) || !Number.isInteger(action.anchor.r)) {
      return { valid: false, reason: "Choose a board space for the PÜNCT." };
    }
    const anchorKey = keyOf(action.anchor.q, action.anchor.r);
    if (!BOARD_BY_KEY[anchorKey]) return { valid: false, reason: "That space is outside the board." };
    if (!Number.isInteger(action.orientation) || action.orientation < 0 || action.orientation > 5) {
      return { valid: false, reason: "Choose a valid piece orientation." };
    }

    let definition;
    let movingPiece = null;
    if (action.type === "place") {
      if (!state.inventory[player].includes(action.pieceId)) {
        return { valid: false, reason: "That piece is not available." };
      }
      definition = getDefinition(action.pieceId);
    } else {
      movingPiece = state.pieces[action.pieceId];
      if (!movingPiece || movingPiece.owner !== player) {
        return { valid: false, reason: "You can only move your own piece." };
      }
      if (!pieceIsMovable(state, movingPiece)) {
        return { valid: false, reason: "That piece is covered and cannot move." };
      }
      if (!alignedMove(movingPiece.anchor, action.anchor)) {
        return { valid: false, reason: "The PÜNCT must move in a straight line." };
      }
      definition = getDefinition(movingPiece.id);
    }

    const cells = translateCells(action.anchor, definition, action.orientation);
    if (cells.some(function (cellKey) { return !BOARD_BY_KEY[cellKey]; })) {
      return { valid: false, reason: "All three dots must stay on the board." };
    }

    if (action.type === "place") {
      if (cells.some(function (cellKey) { return !!CENTER[cellKey]; })) {
        return { valid: false, reason: "Standard rules forbid placing in the central hexagon." };
      }
      if (cells.some(function (cellKey) { return state.stacks[cellKey].length > 0; })) {
        return { valid: false, reason: "A new piece must be placed on empty spaces." };
      }
      return {
        valid: true,
        cells: cells,
        level: 0,
        definition: definition
      };
    }

    const tops = cells.map(function (cellKey) {
      return getTop(state, cellKey, movingPiece.id);
    });
    const punctTop = tops[definition.punctIndex];
    let level = 0;
    if (punctTop) {
      if (punctTop.owner !== player) {
        return { valid: false, reason: "The PÜNCT may only jump onto your own piece." };
      }
      level = punctTop.level + 1;
      const supportLevel = level - 1;
      for (let index = 0; index < tops.length; index += 1) {
        const topLevel = tops[index] ? tops[index].level : -1;
        if (topLevel === supportLevel) continue;
        if (index === definition.bridgeIndex && topLevel < supportLevel) continue;
        return {
          valid: false,
          reason: index === definition.bridgeIndex
            ? "A bridge needs both ends supported at the same level."
            : "The piece must rest on supports at the same level."
        };
      }
    } else if (tops.some(function (top) { return top !== null; })) {
      return { valid: false, reason: "A piece at board level cannot overlap another piece." };
    }

    return {
      valid: true,
      cells: cells,
      level: level,
      definition: definition
    };
  }

  function sortStack(stack) {
    stack.sort(function (a, b) { return a.level - b.level; });
  }

  function removePieceFromStacks(state, piece) {
    piece.cells.forEach(function (cellKey) {
      const stack = state.stacks[cellKey];
      const index = stack.findIndex(function (entry) { return entry.id === piece.id; });
      if (index >= 0) stack.splice(index, 1);
    });
  }

  function addPieceToStacks(state, piece) {
    piece.cells.forEach(function (cellKey) {
      state.stacks[cellKey].push({ id: piece.id, owner: piece.owner, level: piece.level });
      sortStack(state.stacks[cellKey]);
    });
  }

  function applyAction(state, action, player) {
    if (player !== state.turn) {
      return { valid: false, reason: "Wait for your turn." };
    }
    const validation = validateAction(state, action, player);
    if (!validation.valid) return validation;

    let piece;
    if (action.type === "place") {
      const inventory = state.inventory[player];
      inventory.splice(inventory.indexOf(action.pieceId), 1);
      piece = {
        id: action.pieceId,
        owner: player,
        shape: validation.definition.shape,
        punctIndex: validation.definition.punctIndex,
        bridgeIndex: validation.definition.bridgeIndex,
        anchor: { q: action.anchor.q, r: action.anchor.r },
        orientation: action.orientation,
        cells: validation.cells,
        level: validation.level
      };
      state.pieces[piece.id] = piece;
    } else {
      piece = state.pieces[action.pieceId];
      removePieceFromStacks(state, piece);
      piece.anchor = { q: action.anchor.q, r: action.anchor.r };
      piece.orientation = action.orientation;
      piece.cells = validation.cells;
      piece.level = validation.level;
    }
    addPieceToStacks(state, piece);
    state.moveCount += 1;
    state.lastAction = {
      type: action.type,
      pieceId: action.pieceId,
      owner: player,
      anchor: { q: action.anchor.q, r: action.anchor.r },
      orientation: action.orientation
    };
    state.turn = player === "white" ? "black" : "white";
    const outcome = getOutcome(state);
    state.winner = outcome.winner;
    state.result = outcome.result;
    return { valid: true, piece: piece, outcome: outcome };
  }

  function createGameState(actions, randomState) {
    if (!Array.isArray(actions)) throw new Error("Game state requires a list of moves.");
    const snapshot = {
      format: "punct-game-state",
      version: 1,
      ruleset: "standard",
      actions: actions.map(function (action) {
        if (!action || typeof action !== "object") throw new Error("Game state contains an invalid move.");
        const destination = action.to || action;
        if (!destination || !destination.anchor) throw new Error("Game state contains an invalid move.");
        return {
          type: action.type,
          pieceId: action.pieceId,
          anchor: { q: destination.anchor.q, r: destination.anchor.r },
          orientation: destination.orientation
        };
      })
    };
    if (randomState !== undefined) {
      if (!Number.isInteger(randomState) || randomState < 0 || randomState > 4294967295) {
        throw new Error("Game state has an invalid random-generator state.");
      }
      snapshot.random = { algorithm: "mulberry32", state: randomState };
    }
    return snapshot;
  }

  function loadGameState(snapshot) {
    if (!snapshot || snapshot.format !== "punct-game-state" || snapshot.version !== 1 ||
        snapshot.ruleset !== "standard" || !Array.isArray(snapshot.actions)) {
      throw new Error("Unsupported game-state format or version.");
    }
    if (snapshot.actions.length > 10000) throw new Error("Game state contains too many moves.");
    if (snapshot.random !== undefined &&
        (!snapshot.random || snapshot.random.algorithm !== "mulberry32" ||
          !Number.isInteger(snapshot.random.state) ||
          snapshot.random.state < 0 || snapshot.random.state > 4294967295)) {
      throw new Error("Game state has an invalid random-generator state.");
    }
    const state = createInitialState();
    snapshot.actions.forEach(function (action, index) {
      if (state.result) throw new Error("Game state contains moves after the game ended.");
      if (!action || typeof action.pieceId !== "string") {
        throw new Error("Invalid move " + (index + 1) + " in game state.");
      }
      const applied = applyAction(state, action, state.turn);
      if (!applied.valid) {
        throw new Error("Invalid move " + (index + 1) + " in game state: " + applied.reason);
      }
    });
    return state;
  }

  function visibleOwner(state, cellKey) {
    const top = getTop(state, cellKey);
    return top ? top.owner : null;
  }

  function connectsOppositeSides(state, player) {
    const owned = new Uint8Array(BOARD.length);
    BOARD.forEach(function (cell, index) {
      if (visibleOwner(state, cell.key) === player) owned[index] = 1;
    });
    return SIDE_INDICES.some(function (sides) {
      const queue = sides.starts.filter(function (index) { return owned[index]; });
      const visited = new Uint8Array(BOARD.length);
      queue.forEach(function (index) { visited[index] = 1; });
      for (let position = 0; position < queue.length; position += 1) {
        const current = queue[position];
        if (sides.targets[current]) return true;
        for (const neighbor of NEIGHBOR_INDICES[current]) {
          if (owned[neighbor] && !visited[neighbor]) {
            visited[neighbor] = 1;
            queue.push(neighbor);
          }
        }
      }
      return false;
    });
  }

  function countControlledSpaces(state) {
    const score = { white: 0, black: 0 };
    Object.keys(CENTER).forEach(function (cellKey) {
      const owner = visibleOwner(state, cellKey);
      if (owner) score[owner] += 1;
    });
    return score;
  }

  // PÜNCT position changes the anchor, not the set of possible footprints for a shape.
  const PLACEMENT_FOOTPRINTS = Object.create(null);
  DEFINITIONS.forEach(function (definition) {
    if (PLACEMENT_FOOTPRINTS[definition.shape]) return;
    const footprints = [];
    const seen = new Set();
    BOARD.forEach(function (anchor) {
      for (let orientation = 0; orientation < 6; orientation += 1) {
        const cells = translateCells(anchor, definition, orientation);
        if (cells.some(function (key) { return !BOARD_BY_KEY[key] || CENTER[key]; })) continue;
        const key = cells.slice().sort().join("|");
        if (!seen.has(key)) {
          seen.add(key);
          footprints.push(cells);
        }
      }
    });
    PLACEMENT_FOOTPRINTS[definition.shape] = footprints;
  });

  function placementEligibleSpaces(state, player) {
    const eligible = new Set();
    const shapes = new Set(state.inventory[player].map(function (pieceId) {
      return getDefinition(pieceId).shape;
    }));
    shapes.forEach(function (shape) {
      PLACEMENT_FOOTPRINTS[shape].forEach(function (cells) {
        if (cells.every(function (key) { return state.stacks[key].length === 0; })) {
          cells.forEach(function (key) { eligible.add(key); });
        }
      });
    });
    return eligible;
  }

  function shortestConnection(state, player, placementOnly) {
    const eligible = placementOnly ? placementEligibleSpaces(state, player) : null;
    const costs = BOARD.map(function (cell) {
      const owner = visibleOwner(state, cell.key);
      if (owner === player) return 0;
      if (!placementOnly || (!owner && eligible.has(cell.key))) return 1;
      return Infinity;
    });

    function distancesFrom(starts) {
      const distances = new Array(BOARD.length).fill(Infinity);
      const queue = [];
      starts.forEach(function (index) {
        if (costs[index] === Infinity) return;
        distances[index] = costs[index];
        const entry = { index: index, distance: costs[index] };
        if (costs[index]) queue.push(entry);
        else queue.unshift(entry);
      });
      while (queue.length) {
        const entry = queue.shift();
        if (entry.distance !== distances[entry.index]) continue;
        NEIGHBOR_INDICES[entry.index].forEach(function (neighbor) {
          const distance = entry.distance + costs[neighbor];
          if (distance < distances[neighbor]) {
            distances[neighbor] = distance;
            const next = { index: neighbor, distance: distance };
            if (costs[neighbor]) queue.push(next);
            else queue.unshift(next);
          }
        });
      }
      return distances;
    }

    let best = Infinity;
    const routes = [];
    SIDE_INDICES.forEach(function (sides) {
      const ends = [];
      sides.targets.forEach(function (target, index) { if (target) ends.push(index); });
      const fromStart = distancesFrom(sides.starts);
      const fromEnd = distancesFrom(ends);
      const count = Math.min.apply(null, ends.map(function (index) { return fromStart[index]; }));
      routes.push({ count: count, fromStart: fromStart, fromEnd: fromEnd });
      best = Math.min(best, count);
    });
    if (best === Infinity) return { count: null, cells: [] };
    const cells = BOARD.filter(function (cell, index) {
      return costs[index] === 1 && routes.some(function (route) {
        return route.count === best && route.fromStart[index] + route.fromEnd[index] - 1 === best;
      });
    }).map(function (cell) {
      return cell.key;
    });
    return { count: best, cells: cells };
  }

  function getOutcome(state) {
    for (let playerIndex = 0; playerIndex < 2; playerIndex += 1) {
      const player = playerIndex === 0 ? "white" : "black";
      if (connectsOppositeSides(state, player)) {
        return { winner: player, result: player + " wins by connecting opposite sides.", score: null };
      }
    }

    if (state.inventory.white.length === 0 || state.inventory.black.length === 0) {
      const score = countControlledSpaces(state);
      if (score.white === score.black) {
        return {
          winner: null,
          result: "Draw: both players control " + score.white + " central-hexagon spaces.",
          score: score
        };
      }
      const winner = score.white > score.black ? "white" : "black";
      return {
        winner: winner,
        result: winner + " wins the central-hexagon space-control tiebreaker (" +
          score.white + "–" + score.black + ").",
        score: score
      };
    }
    return { winner: null, result: null, score: null };
  }

  function cloneState(state) {
    const stacks = Object.create(null);
    BOARD.forEach(function (cell) {
      stacks[cell.key] = state.stacks[cell.key].map(function (entry) {
        return { id: entry.id, owner: entry.owner, level: entry.level };
      });
    });
    const pieces = Object.create(null);
    Object.keys(state.pieces).forEach(function (pieceId) {
      const piece = state.pieces[pieceId];
      pieces[pieceId] = {
        id: piece.id,
        owner: piece.owner,
        shape: piece.shape,
        punctIndex: piece.punctIndex,
        bridgeIndex: piece.bridgeIndex,
        anchor: { q: piece.anchor.q, r: piece.anchor.r },
        orientation: piece.orientation,
        cells: piece.cells.slice(),
        level: piece.level
      };
    });
    return {
      stacks: stacks,
      pieces: pieces,
      inventory: {
        white: state.inventory.white.slice(),
        black: state.inventory.black.slice()
      },
      turn: state.turn,
      moveCount: state.moveCount,
      winner: state.winner,
      result: state.result,
      lastAction: state.lastAction
    };
  }

  function chooseComputerAction(state, player, options) {
    const computerPlayers = root.PunctComputerPlayers ||
      (typeof module !== "undefined" && module.exports
        ? require("./computer-players/index.js")
        : null);
    if (!computerPlayers) {
      throw new Error("Load computer-player modules before choosing a computer move.");
    }
    return computerPlayers.chooseAction(state, player, options);
  }

  function describePiece(definition) {
    const shape = definition.shape === "straight"
      ? "Straight"
      : definition.shape === "angle" ? "Angular" : "Triangular";
    const position = definition.punctIndex === 1
      ? "middle PÜNCT"
      : definition.punctIndex === 2 ? "end PÜNCT" : "end PÜNCT";
    return shape + " · " + position;
  }

  const api = {
    BOARD: BOARD,
    BOARD_BY_KEY: BOARD_BY_KEY,
    CENTER: CENTER,
    DIRECTIONS: DIRECTIONS,
    SIDES: SIDES,
    DEFINITIONS: DEFINITIONS,
    describePiece: describePiece,
    getDefinition: getDefinition,
    getTop: getTop,
    visibleOwner: visibleOwner,
    pieceIsMovable: pieceIsMovable,
    offsetsFor: offsetsFor,
    translateCells: translateCells,
    describePieceLocation: describePieceLocation,
    keyOf: keyOf,
    labelOf: labelOf,
    createInitialState: createInitialState,
    createGameState: createGameState,
    loadGameState: loadGameState,
    validateAction: validateAction,
    applyAction: applyAction,
    getOutcome: getOutcome,
    countControlledSpaces: countControlledSpaces,
    shortestConnection: shortestConnection,
    cloneState: cloneState,
    chooseComputerAction: chooseComputerAction,
    alignedMove: alignedMove
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.PunctGame = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
