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
  BOARD.forEach(function (cell, index) {
    BOARD_INDEX_BY_KEY[cell.key] = index;
  });
  const NEIGHBOR_INDICES = BOARD.map(function (cell) {
    return cell.neighbors.map(function (neighborKey) {
      return BOARD_INDEX_BY_KEY[neighborKey];
    });
  });
  const SIDE_INDEX_SETS = SIDES.map(function (sides) {
    const targets = new Uint8Array(BOARD.length);
    sides[1].forEach(function (cellKey) {
      targets[BOARD_INDEX_BY_KEY[cellKey]] = 1;
    });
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

  const AI_STRATEGIES = {
    "connection-heuristic-1": {
      name: "Balanced connection heuristic",
      opponentWeight: 1,
      centralSpaceWeight: 0.08
    },
    "connection-heuristic-2-defense": {
      name: "Defensive connection heuristic",
      opponentWeight: 1.25,
      centralSpaceWeight: 0.25
    }
  };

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

  function visibleOwner(state, cellKey) {
    const top = getTop(state, cellKey);
    return top ? top.owner : null;
  }

  function connectedEdges(state, player, sides) {
    const owned = Object.create(null);
    BOARD.forEach(function (cell) {
      if (visibleOwner(state, cell.key) === player) owned[cell.key] = true;
    });
    const queue = sides[0].filter(function (cellKey) { return owned[cellKey]; });
    const visited = Object.create(null);
    queue.forEach(function (cellKey) { visited[cellKey] = true; });
    for (let index = 0; index < queue.length; index += 1) {
      const current = BOARD_BY_KEY[queue[index]];
      if (sides[1].includes(current.key)) return true;
      current.neighbors.forEach(function (neighborKey) {
        if (owned[neighborKey] && !visited[neighborKey]) {
          visited[neighborKey] = true;
          queue.push(neighborKey);
        }
      });
    }
    return false;
  }

  function countControlledSpaces(state) {
    const score = { white: 0, black: 0 };
    Object.keys(CENTER).forEach(function (cellKey) {
      const owner = visibleOwner(state, cellKey);
      if (owner) score[owner] += 1;
    });
    return score;
  }

  function getOutcome(state) {
    for (let playerIndex = 0; playerIndex < 2; playerIndex += 1) {
      const player = playerIndex === 0 ? "white" : "black";
      if (SIDES.some(function (sides) { return connectedEdges(state, player, sides); })) {
        return { winner: player, result: player + " wins by connecting opposite sides.", score: null };
      }
    }

    if (state.inventory.white.length === 0 && state.inventory.black.length === 0) {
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

  function generateComputerCandidates(state, player, random) {
    random = random || Math.random;
    const candidateAnchors = Object.create(null);
    const occupied = BOARD.filter(function (cell) {
      return !!getTop(state, cell.key);
    });
    if (occupied.length === 0) {
      const shuffled = BOARD.slice().sort(function () { return random() - 0.5; });
      shuffled.slice(0, 30).forEach(function (cell) { candidateAnchors[cell.key] = cell; });
    } else {
      BOARD.forEach(function (cell) {
        const isEdge = Math.max(Math.abs(cell.q), Math.abs(cell.r), Math.abs(cell.q + cell.r)) === 8;
        const isNear = cell.neighbors.some(function (neighborKey) {
          return !!getTop(state, neighborKey);
        });
        if (isEdge || isNear) candidateAnchors[cell.key] = cell;
      });
      const empty = BOARD.filter(function (cell) {
        return !getTop(state, cell.key) && !candidateAnchors[cell.key];
      }).sort(function () { return random() - 0.5; });
      empty.slice(0, 20).forEach(function (cell) { candidateAnchors[cell.key] = cell; });
    }

    const actions = [];
    const seen = Object.create(null);
    function addIfValid(action) {
      const validation = validateAction(state, action, player);
      if (!validation.valid) return;
      const actionKey = [
        action.type, action.pieceId, action.anchor.q, action.anchor.r, action.orientation
      ].join(":");
      if (!seen[actionKey]) {
        seen[actionKey] = true;
        actions.push(action);
      }
    }

    const inventory = state.inventory[player];
    const representatives = [];
    const types = Object.create(null);
    inventory.forEach(function (pieceId) {
      const definition = getDefinition(pieceId);
      const type = definition.shape + ":" + definition.punctIndex;
      if (!types[type]) {
        types[type] = true;
        representatives.push(pieceId);
      }
    });
    Object.keys(candidateAnchors).forEach(function (anchorKey) {
      const anchor = candidateAnchors[anchorKey];
      representatives.forEach(function (pieceId) {
        for (let orientation = 0; orientation < 6; orientation += 1) {
          addIfValid({
            type: "place",
            pieceId: pieceId,
            anchor: { q: anchor.q, r: anchor.r },
            orientation: orientation
          });
        }
      });
    });

    Object.keys(state.pieces).forEach(function (pieceId) {
      const piece = state.pieces[pieceId];
      if (piece.owner !== player || !pieceIsMovable(state, piece)) return;
      DIRECTIONS.forEach(function (direction) {
        for (let distance = 1; distance <= 16; distance += 1) {
          const anchor = {
            q: piece.anchor.q + direction[0] * distance,
            r: piece.anchor.r + direction[1] * distance
          };
          if (!BOARD_BY_KEY[keyOf(anchor.q, anchor.r)]) break;
          for (let orientation = 0; orientation < 6; orientation += 1) {
            addIfValid({
              type: "move",
              pieceId: pieceId,
              anchor: anchor,
              orientation: orientation
            });
          }
        }
      });
      for (let orientation = 0; orientation < 6; orientation += 1) {
        addIfValid({
          type: "move",
          pieceId: pieceId,
          anchor: { q: piece.anchor.q, r: piece.anchor.r },
          orientation: orientation
        });
      }
    });

    if (actions.length > 700) {
      const urgent = [];
      const rest = [];
      actions.forEach(function (action) {
        const piece = state.pieces[action.pieceId];
        const coversOpponent = action.type === "move" && piece && translateCells(
          action.anchor, getDefinition(action.pieceId), action.orientation
        ).some(function (cellKey) { return visibleOwner(state, cellKey) === (player === "white" ? "black" : "white"); });
        if (coversOpponent) urgent.push(action);
        else rest.push(action);
      });
      actions.length = 0;
      actions.push.apply(actions, urgent.slice(0, 200));
      const slots = Math.max(0, 700 - actions.length);
      if (rest.length > slots) {
        for (let index = 0; index < slots; index += 1) {
          actions.push(rest[Math.floor(index * rest.length / slots)]);
        }
      } else {
        actions.push.apply(actions, rest);
      }
    }
    return actions;
  }

  function shortestConnectionCost(owners, player, sides) {
    const distances = new Float64Array(BOARD.length);
    distances.fill(Infinity);
    const visited = new Uint8Array(BOARD.length);
    const heapNodes = [];
    const heapCosts = [];
    function push(nodeIndex, cost) {
      let index = heapNodes.length;
      heapNodes.push(nodeIndex);
      heapCosts.push(cost);
      while (index > 0) {
        const parent = Math.floor((index - 1) / 2);
        if (heapCosts[parent] <= cost) break;
        heapNodes[index] = heapNodes[parent];
        heapCosts[index] = heapCosts[parent];
        index = parent;
      }
      heapNodes[index] = nodeIndex;
      heapCosts[index] = cost;
    }
    function pop() {
      const firstNode = heapNodes[0];
      const firstCost = heapCosts[0];
      const lastNode = heapNodes.pop();
      const lastCost = heapCosts.pop();
      if (heapNodes.length) {
        let index = 0;
        while (true) {
          const left = index * 2 + 1;
          const right = left + 1;
          if (left >= heapNodes.length) break;
          const child = right < heapNodes.length && heapCosts[right] < heapCosts[left] ? right : left;
          if (heapCosts[child] >= lastCost) break;
          heapNodes[index] = heapNodes[child];
          heapCosts[index] = heapCosts[child];
          index = child;
        }
        heapNodes[index] = lastNode;
        heapCosts[index] = lastCost;
      }
      return firstCost * BOARD.length + firstNode;
    }
    sides.starts.forEach(function (nodeIndex) {
      distances[nodeIndex] = 0;
      push(nodeIndex, 0);
    });
    while (heapNodes.length) {
      const packedNode = pop();
      const nodeIndex = packedNode % BOARD.length;
      const nodeCost = (packedNode - nodeIndex) / BOARD.length;
      if (visited[nodeIndex] || nodeCost !== distances[nodeIndex]) continue;
      if (sides.targets[nodeIndex]) return nodeCost;
      visited[nodeIndex] = 1;
      const neighbors = NEIGHBOR_INDICES[nodeIndex];
      for (let index = 0; index < neighbors.length; index += 1) {
        const neighborIndex = neighbors[index];
        if (visited[neighborIndex]) continue;
        const owner = owners[neighborIndex];
        const cost = owner === player ? 0 : owner ? 3 : 1;
        const next = nodeCost + cost;
        if (next < distances[neighborIndex]) {
          distances[neighborIndex] = next;
          push(neighborIndex, next);
        }
      }
    }
    return 40;
  }

  function evaluate(state, player, strategy) {
    const opponent = player === "white" ? "black" : "white";
    const playerCode = player === "white" ? 1 : 2;
    const opponentCode = opponent === "white" ? 1 : 2;
    const owners = new Uint8Array(BOARD.length);
    let whiteSpaces = 0;
    let blackSpaces = 0;
    BOARD.forEach(function (cell, index) {
      const owner = visibleOwner(state, cell.key);
      if (owner === "white") owners[index] = 1;
      else if (owner === "black") owners[index] = 2;
      if (!CENTER[cell.key]) return;
      if (owner === "white") whiteSpaces += 1;
      else if (owner === "black") blackSpaces += 1;
    });
    const ownCost = SIDE_INDEX_SETS.reduce(function (sum, sides) {
      return sum + shortestConnectionCost(owners, playerCode, sides);
    }, 0);
    const opponentCost = SIDE_INDEX_SETS.reduce(function (sum, sides) {
      return sum + shortestConnectionCost(owners, opponentCode, sides);
    }, 0);
    const spaceDifference = player === "white"
      ? whiteSpaces - blackSpaces
      : blackSpaces - whiteSpaces;
    return (opponentCost * strategy.opponentWeight - ownCost) * 10 +
      spaceDifference * strategy.centralSpaceWeight;
  }

  function chooseComputerAction(state, player, options) {
    options = options || {};
    const strategyId = options.strategy || "connection-heuristic-1";
    const strategy = AI_STRATEGIES[strategyId];
    if (!strategy) throw new Error("Unknown computer strategy: " + strategyId);
    const random = options.random || Math.random;
    const candidates = generateComputerCandidates(state, player, random);
    if (candidates.length === 0) return null;
    let bestAction = candidates[0];
    let bestScore = -Infinity;
    candidates.forEach(function (action) {
      const trial = cloneState(state);
      const applied = applyAction(trial, action, player);
      if (!applied.valid) return;
      let score;
      if (trial.winner === player) {
        score = 100000;
      } else if (trial.winner === opponentOf(player)) {
        score = -100000;
      } else {
        score = evaluate(trial, player, strategy) + random() * 0.4;
      }
      if (score > bestScore) {
        bestScore = score;
        bestAction = action;
      }
    });
    return bestAction;
  }

  function opponentOf(player) {
    return player === "white" ? "black" : "white";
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
    AI_STRATEGIES: AI_STRATEGIES,
    describePiece: describePiece,
    getDefinition: getDefinition,
    getTop: getTop,
    visibleOwner: visibleOwner,
    pieceIsMovable: pieceIsMovable,
    offsetsFor: offsetsFor,
    translateCells: translateCells,
    keyOf: keyOf,
    createInitialState: createInitialState,
    validateAction: validateAction,
    applyAction: applyAction,
    getOutcome: getOutcome,
    countControlledSpaces: countControlledSpaces,
    cloneState: cloneState,
    chooseComputerAction: chooseComputerAction,
    alignedMove: alignedMove
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.PunctGame = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
