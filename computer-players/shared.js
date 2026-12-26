(function (root, factory) {
  "use strict";

  const Game = root.PunctGame || (typeof module !== "undefined" && module.exports
    ? require("../game.js")
    : null);
  const api = factory(Game);

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.PunctComputerPlayerShared = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Game) {
  "use strict";

  if (!Game) throw new Error("Load the game rules before computer-player modules.");

  const BOARD_INDEX_BY_KEY = Object.create(null);
  Game.BOARD.forEach(function (cell, index) {
    BOARD_INDEX_BY_KEY[cell.key] = index;
  });
  const NEIGHBOR_INDICES = Game.BOARD.map(function (cell) {
    return cell.neighbors.map(function (neighborKey) {
      return BOARD_INDEX_BY_KEY[neighborKey];
    });
  });
  const SIDE_INDEX_SETS = Game.SIDES.map(function (sides) {
    const targets = new Uint8Array(Game.BOARD.length);
    sides[1].forEach(function (cellKey) {
      targets[BOARD_INDEX_BY_KEY[cellKey]] = 1;
    });
    return {
      starts: sides[0].map(function (cellKey) { return BOARD_INDEX_BY_KEY[cellKey]; }),
      targets: targets
    };
  });
  const DEFAULT_EVALUATION_WEIGHTS = {
    opponentWeight: 1,
    centralSpaceWeight: 0.08,
    ownConnectionWeight: 1,
    mobilityWeight: 0,
    stackingWeight: 0
  };
  const FEATURE_KEYS = [
    "opponentConnection",
    "ownConnection",
    "centralSpace",
    "mobility",
    "stacking",
    "opponentBestRoute",
    "opponentSecondBestRoute",
    "ownBestRoute",
    "ownSecondBestRoute",
    "elevatedSpaces",
    "movableElevatedPieces",
    "remainingPieces",
    "centralSpaceOwnReserve",
    "centralSpaceOpponentReserve"
  ];

  function opponentOf(player) {
    return player === "white" ? "black" : "white";
  }

  function generateCandidates(state, player, random, includeAll) {
    random = random || Math.random;
    const candidateAnchors = Object.create(null);
    const occupied = Game.BOARD.filter(function (cell) {
      return !!Game.getTop(state, cell.key);
    });
    if (includeAll) {
      Game.BOARD.forEach(function (cell) { candidateAnchors[cell.key] = cell; });
    } else if (occupied.length === 0) {
      const shuffled = Game.BOARD.slice().sort(function () { return random() - 0.5; });
      shuffled.slice(0, 30).forEach(function (cell) { candidateAnchors[cell.key] = cell; });
    } else {
      Game.BOARD.forEach(function (cell) {
        const isEdge = Math.max(Math.abs(cell.q), Math.abs(cell.r), Math.abs(cell.q + cell.r)) === 8;
        const isNear = cell.neighbors.some(function (neighborKey) {
          return !!Game.getTop(state, neighborKey);
        });
        if (isEdge || isNear) candidateAnchors[cell.key] = cell;
      });
      const empty = Game.BOARD.filter(function (cell) {
        return !Game.getTop(state, cell.key) && !candidateAnchors[cell.key];
      }).sort(function () { return random() - 0.5; });
      empty.slice(0, 20).forEach(function (cell) { candidateAnchors[cell.key] = cell; });
    }

    const actions = [];
    const seen = Object.create(null);
    function addIfValid(action) {
      const validation = Game.validateAction(state, action, player);
      if (!validation.valid) return;
      const actionKey = [
        action.type, action.pieceId, action.anchor.q, action.anchor.r, action.orientation
      ].join(":");
      if (!seen[actionKey]) {
        seen[actionKey] = true;
        actions.push(action);
      }
    }

    const representatives = [];
    const types = Object.create(null);
    state.inventory[player].forEach(function (pieceId) {
      const definition = Game.getDefinition(pieceId);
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
      if (piece.owner !== player || !Game.pieceIsMovable(state, piece)) return;
      Game.DIRECTIONS.forEach(function (direction) {
        for (let distance = 1; distance <= 16; distance += 1) {
          const anchor = {
            q: piece.anchor.q + direction[0] * distance,
            r: piece.anchor.r + direction[1] * distance
          };
          if (!Game.BOARD_BY_KEY[Game.keyOf(anchor.q, anchor.r)]) break;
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

    if (!includeAll && actions.length > 700) {
      const urgent = [];
      const rest = [];
      actions.forEach(function (action) {
        const piece = state.pieces[action.pieceId];
        const coversOpponent = action.type === "move" && piece && Game.translateCells(
          action.anchor, Game.getDefinition(action.pieceId), action.orientation
        ).some(function (cellKey) {
          return Game.visibleOwner(state, cellKey) === opponentOf(player);
        });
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

  function findImmediateWinningAction(state, player) {
    const sideBits = new Uint8Array(Game.BOARD.length);
    Game.SIDES.forEach(function (sides, index) {
      sides.forEach(function (side, end) {
        side.forEach(function (cellKey) {
          sideBits[BOARD_INDEX_BY_KEY[cellKey]] |= 1 << (index * 2 + end);
        });
      });
    });

    function connectsSides(bits) {
      return (bits & 3) === 3 || (bits & 12) === 12 || (bits & 48) === 48;
    }

    function connectionMasks(ignoredPieceId) {
      // Remove the moving piece before measuring components, since its old cells may lose ownership.
      const components = new Int16Array(Game.BOARD.length);
      components.fill(-1);
      const componentBits = [];
      Game.BOARD.forEach(function (cell, start) {
        const top = Game.getTop(state, cell.key, ignoredPieceId);
        if (components[start] !== -1 || !top || top.owner !== player) return;
        const component = componentBits.length;
        const queue = [start];
        let bits = 0;
        components[start] = component;
        for (let index = 0; index < queue.length; index += 1) {
          const current = queue[index];
          bits |= sideBits[current];
          NEIGHBOR_INDICES[current].forEach(function (neighbor) {
            if (components[neighbor] !== -1) return;
            const neighborTop = Game.getTop(state, Game.BOARD[neighbor].key, ignoredPieceId);
            if (neighborTop && neighborTop.owner === player) {
              components[neighbor] = component;
              queue.push(neighbor);
            }
          });
        }
        componentBits.push(bits);
      });
      const masks = Game.BOARD.map(function (_, index) {
        // A placed piece joins every component touching any of its three connected cells.
        let bits = sideBits[index];
        if (components[index] !== -1) bits |= componentBits[components[index]];
        NEIGHBOR_INDICES[index].forEach(function (neighbor) {
          if (components[neighbor] !== -1) bits |= componentBits[components[neighbor]];
        });
        return bits;
      });
      return { masks: masks, alreadyConnected: componentBits.some(connectsSides) };
    }

    function checkActions(pieceId, type, masks) {
      const definition = Game.getDefinition(pieceId);
      const piece = state.pieces[pieceId];
      const finalPlacement = type === "place" && state.inventory[player].length === 1;
      for (const cell of Game.BOARD) {
        const anchor = { q: cell.q, r: cell.r };
        if (piece && !Game.alignedMove(piece.anchor, anchor)) continue;
        for (let orientation = 0; orientation < 6; orientation += 1) {
          const cells = Game.translateCells(anchor, definition, orientation);
          let bits = 0;
          let onBoard = true;
          for (const cellKey of cells) {
            const index = BOARD_INDEX_BY_KEY[cellKey];
            if (index === undefined) {
              onBoard = false;
              break;
            }
            bits |= masks.masks[index];
          }
          if (!onBoard || (!finalPlacement && !masks.alreadyConnected && !connectsSides(bits))) continue;
          const action = { type: type, pieceId: pieceId, anchor: anchor, orientation: orientation };
          if (!Game.validateAction(state, action, player).valid) continue;
          const trial = Game.cloneState(state);
          const result = Game.applyAction(trial, action, player);
          if (result.valid && trial.winner === player) return action;
        }
      }
      return null;
    }

    const placementMasks = connectionMasks();
    const types = Object.create(null);
    for (const pieceId of state.inventory[player]) {
      const definition = Game.getDefinition(pieceId);
      const type = definition.shape + ":" + definition.punctIndex;
      if (types[type]) continue;
      types[type] = true;
      const action = checkActions(pieceId, "place", placementMasks);
      if (action) return action;
    }
    for (const pieceId of Object.keys(state.pieces)) {
      const piece = state.pieces[pieceId];
      if (piece.owner !== player || !Game.pieceIsMovable(state, piece)) continue;
      const action = checkActions(pieceId, "move", connectionMasks(pieceId));
      if (action) return action;
    }
    return null;
  }

  function hasUnavoidableImmediateWin(position, player) {
    if ((player !== "white" && player !== "black") || position.turn !== opponentOf(player) ||
        position.result) {
      throw new Error("A forcing threat requires an unfinished position with the defender to move.");
    }
    const defender = opponentOf(player);
    const hypothetical = Game.cloneState(position);
    // Test the attacker's threat if the defender does not interfere.
    hypothetical.turn = player;
    const firstWin = findImmediateWinningAction(hypothetical, player);
    if (!firstWin) return false;
    const knownWins = [firstWin];
    const defenses = generateCandidates(position, defender, null, true);
    if (!defenses.length) return false;
    for (const defense of defenses) {
      const reply = Game.cloneState(position);
      const result = Game.applyAction(reply, defense, defender);
      if (!result.valid) throw new Error("Generated invalid defense: " + result.reason);
      if (reply.result) {
        if (reply.winner !== player) return false;
        continue;
      }

      let wins = false;
      // Reuse witnessed wins before searching for another reply.
      for (const action of knownWins) {
        if (!Game.validateAction(reply, action, player).valid) continue;
        const trial = Game.cloneState(reply);
        const applied = Game.applyAction(trial, action, player);
        if (!applied.valid) throw new Error("Validated winning move became invalid: " + applied.reason);
        if (trial.winner === player) {
          wins = true;
          break;
        }
      }
      if (wins) continue;
      const winningAction = findImmediateWinningAction(reply, player);
      if (!winningAction) return false;
      knownWins.push(winningAction);
    }
    return true;
  }

  function findForcingWinningAction(state, player, random, maxCandidates) {
    if ((player !== "white" && player !== "black") || state.turn !== player || state.result) {
      throw new Error("A forcing attack requires an unfinished position with the attacker to move.");
    }
    if (!Number.isInteger(maxCandidates) || maxCandidates < 1) {
      throw new Error("The forcing attack limit must be a positive integer.");
    }
    const attacks = generateCandidates(state, player, random).slice(0, maxCandidates);
    for (const action of attacks) {
      const trial = Game.cloneState(state);
      const result = Game.applyAction(trial, action, player);
      if (!result.valid) throw new Error("Generated invalid attack: " + result.reason);
      if (trial.winner === player || (!trial.result && hasUnavoidableImmediateWin(trial, player))) return action;
    }
    return null;
  }

  function analyzeForcingWinningAction(state, player, maxCandidates) {
    if ((player !== "white" && player !== "black") || state.turn !== player || state.result) {
      throw new Error("A forcing attack requires an unfinished position with the attacker to move.");
    }
    if (!Number.isInteger(maxCandidates) || maxCandidates < 1) {
      throw new Error("The forcing attack limit must be a positive integer.");
    }
    const attacks = [];
    generateCandidates(state, player, null, true).forEach(function (action) {
      const trial = Game.cloneState(state);
      const applied = Game.applyAction(trial, action, player);
      if (!applied.valid) throw new Error("Generated invalid attack: " + applied.reason);
      if (trial.result && trial.winner !== player) return;
      const features = trial.result ? null : extractPositionFeatures(trial, player);
      attacks.push({
        action: action,
        bestRoute: features ? features.ownBestRoute : -Infinity,
        connection: features ? features.ownConnection : -Infinity
      });
    });
    attacks.sort(function (a, b) {
      return a.bestRoute - b.bestRoute || a.connection - b.connection;
    });
    const limit = Math.min(maxCandidates, attacks.length);
    for (let index = 0; index < limit; index += 1) {
      const action = attacks[index].action;
      const trial = Game.cloneState(state);
      const applied = Game.applyAction(trial, action, player);
      if (!applied.valid) throw new Error("Generated invalid attack: " + applied.reason);
      if (trial.winner === player || (!trial.result && hasUnavoidableImmediateWin(trial, player))) {
        return { status: "confirmed", attack: action, checked: index + 1, total: attacks.length };
      }
    }
    return {
      status: limit === attacks.length ? "none" : "unknown",
      attack: null,
      checked: limit,
      total: attacks.length
    };
  }

  function shortestConnectionCost(owners, player, sides) {
    const distances = new Float64Array(Game.BOARD.length);
    distances.fill(Infinity);
    const visited = new Uint8Array(Game.BOARD.length);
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
      return firstCost * Game.BOARD.length + firstNode;
    }

    sides.starts.forEach(function (nodeIndex) {
      distances[nodeIndex] = 0;
      push(nodeIndex, 0);
    });
    while (heapNodes.length) {
      const packedNode = pop();
      const nodeIndex = packedNode % Game.BOARD.length;
      const nodeCost = (packedNode - nodeIndex) / Game.BOARD.length;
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

  function extractPositionFeatures(state, player) {
    const opponent = opponentOf(player);
    const playerCode = player === "white" ? 1 : 2;
    const opponentCode = opponent === "white" ? 1 : 2;
    const owners = new Uint8Array(Game.BOARD.length);
    let whiteSpaces = 0;
    let blackSpaces = 0;
    let stackingDifference = 0;
    let elevatedSpaceDifference = 0;
    Game.BOARD.forEach(function (cell, index) {
      const top = Game.getTop(state, cell.key);
      const owner = top ? top.owner : null;
      if (owner === "white") {
        owners[index] = 1;
      } else if (owner === "black") {
        owners[index] = 2;
      }
      if (top) {
        stackingDifference += (owner === player ? 1 : -1) * top.level;
        if (top.level > 0) {
          elevatedSpaceDifference += owner === player ? 1 : -1;
        }
      }
      if (!Game.CENTER[cell.key]) return;
      if (owner === "white") whiteSpaces += 1;
      else if (owner === "black") blackSpaces += 1;
    });
    const ownCosts = SIDE_INDEX_SETS.map(function (sides) {
      return shortestConnectionCost(owners, playerCode, sides);
    }).sort(function (left, right) { return left - right; });
    const opponentCosts = SIDE_INDEX_SETS.map(function (sides) {
      return shortestConnectionCost(owners, opponentCode, sides);
    }).sort(function (left, right) { return left - right; });
    const spaceDifference = player === "white"
      ? whiteSpaces - blackSpaces
      : blackSpaces - whiteSpaces;
    let mobilityDifference = 0;
    let movableElevatedDifference = 0;
    Object.keys(state.pieces).forEach(function (pieceId) {
      const piece = state.pieces[pieceId];
      if (!Game.pieceIsMovable(state, piece)) return;
      mobilityDifference += piece.owner === player ? 1 : -1;
      if (piece.level > 0) {
        movableElevatedDifference += piece.owner === player ? 1 : -1;
      }
    });
    const centralSpace = spaceDifference / 19;
    const ownRemaining = state.inventory[player].length;
    const opponentRemaining = state.inventory[opponent].length;
    const features = {
      opponentConnection: opponentCosts.reduce(function (sum, cost) { return sum + cost; }, 0) / 40,
      ownConnection: ownCosts.reduce(function (sum, cost) { return sum + cost; }, 0) / 40,
      centralSpace: centralSpace,
      mobility: mobilityDifference / 18,
      stacking: stackingDifference / 324,
      opponentBestRoute: opponentCosts[0] / 40,
      opponentSecondBestRoute: opponentCosts[1] / 40,
      ownBestRoute: ownCosts[0] / 40,
      ownSecondBestRoute: ownCosts[1] / 40
    };
    features.elevatedSpaces = elevatedSpaceDifference / Game.BOARD.length;
    features.movableElevatedPieces = movableElevatedDifference / 18;
    features.remainingPieces = (ownRemaining - opponentRemaining) / 18;
    features.centralSpaceOwnReserve = centralSpace * ownRemaining / 18;
    features.centralSpaceOpponentReserve = centralSpace * opponentRemaining / 18;
    return features;
  }

  // Finds elevated opposing spaces that one of the player's legal stacking moves could cover.
  function findCoverableElevatedSpaces(state, player, owners, levels) {
    const playerCode = player === "white" ? 1 : 2;
    const covered = new Set();
    if (!owners.some(function (owner, index) {
      return owner && owner !== playerCode && levels[index] > 0;
    })) return covered;
    Object.keys(state.pieces).forEach(function (pieceId) {
      const piece = state.pieces[pieceId];
      if (piece.owner !== player || !Game.pieceIsMovable(state, piece)) return;
      const definition = Game.getDefinition(pieceId);
      const remainingOwners = owners.slice();
      const remainingLevels = levels.slice();
      piece.cells.forEach(function (cellKey) {
        const below = Game.getTop(state, cellKey, pieceId);
        const index = BOARD_INDEX_BY_KEY[cellKey];
        remainingOwners[index] = below ? below.owner === "white" ? 1 : 2 : 0;
        remainingLevels[index] = below ? below.level : -1;
      });
      Game.BOARD.forEach(function (cell, anchorIndex) {
        if (remainingOwners[anchorIndex] !== playerCode || !Game.alignedMove(piece.anchor, cell)) return;
        const supportLevel = remainingLevels[anchorIndex];
        for (let orientation = 0; orientation < 6; orientation += 1) {
          const cells = Game.translateCells(cell, definition, orientation).map(function (cellKey) {
            return BOARD_INDEX_BY_KEY[cellKey];
          });
          const supported = cells.every(function (index, dot) {
            return index !== undefined && (remainingLevels[index] === supportLevel ||
              (dot === definition.bridgeIndex && remainingLevels[index] < supportLevel));
          });
          if (!supported) continue;
          cells.forEach(function (index) {
            if (owners[index] && owners[index] !== playerCode && levels[index] > 0) covered.add(index);
          });
        }
      });
    });
    return covered;
  }

  // Each feature is the player's total minus the opponent's, scaled by game phase where noted.
  function extractHeuristicFeatures(state, player) {
    const owners = new Uint8Array(Game.BOARD.length);
    const levels = new Int8Array(Game.BOARD.length).fill(-1);
    const sign = player === "white" ? 1 : -1;
    let elevated = 0;
    let central = 0;
    Game.BOARD.forEach(function (cell, index) {
      const top = Game.getTop(state, cell.key);
      if (!top) return;
      const difference = top.owner === player ? 1 : -1;
      owners[index] = top.owner === "white" ? 1 : 2;
      levels[index] = top.level;
      if (top.level > 0) elevated += difference;
      if (Game.CENTER[cell.key]) central += difference;
    });
    const whiteReserve = state.inventory.white.length;
    const blackReserve = state.inventory.black.length;
    return {
      // Fades to zero once 40% of all pieces have been placed.
      earlyElevation: elevated * Math.max(0, (whiteReserve + blackReserve) / 36 - 0.6),
      coverableElevation: sign * (
        findCoverableElevatedSpaces(state, "black", owners, levels).size -
        findCoverableElevatedSpaces(state, "white", owners, levels).size
      ),
      // Grows from zero as the smaller reserve falls below eight pieces.
      lateCenter: central * Math.max(0, 1 - Math.min(whiteReserve, blackReserve) / 8)
    };
  }

  function evaluateHeuristics(state, player, weights) {
    const features = extractHeuristicFeatures(state, player);
    return Object.keys(weights).reduce(function (score, name) {
      return score + features[name] * weights[name];
    }, 0);
  }

  function evaluateFeatures(features, weights) {
    weights = weights || DEFAULT_EVALUATION_WEIGHTS;
    const ownConnectionWeight = weights.ownConnectionWeight === undefined
      ? DEFAULT_EVALUATION_WEIGHTS.ownConnectionWeight
      : weights.ownConnectionWeight;
    const mobilityWeight = weights.mobilityWeight === undefined
      ? DEFAULT_EVALUATION_WEIGHTS.mobilityWeight
      : weights.mobilityWeight;
    const stackingWeight = weights.stackingWeight === undefined
      ? DEFAULT_EVALUATION_WEIGHTS.stackingWeight
      : weights.stackingWeight;
    return features.opponentConnection * 400 * weights.opponentWeight -
      features.ownConnection * 400 * ownConnectionWeight +
      features.centralSpace * 19 * weights.centralSpaceWeight +
      features.mobility * 18 * mobilityWeight +
      features.stacking * 324 * stackingWeight;
  }

  function evaluatePosition(state, player, weights) {
    return evaluateFeatures(extractPositionFeatures(state, player), weights);
  }

  function rankActions(state, actor, perspective, weights, random, includeFeatures) {
    random = random || Math.random;
    return generateCandidates(state, actor, random).map(function (action) {
      const trial = Game.cloneState(state);
      const applied = Game.applyAction(trial, action, actor);
      if (!applied.valid) return null;
      let score;
      let features = null;
      if (trial.winner === perspective) {
        score = 100000;
      } else if (trial.winner === opponentOf(perspective)) {
        score = -100000;
      } else {
        features = extractPositionFeatures(trial, perspective);
        score = evaluateFeatures(features, weights) + random() * 0.4;
      }
      const rankedAction = { action: action, score: score, state: trial };
      if (includeFeatures) rankedAction.features = features;
      return rankedAction;
    }).filter(Boolean).sort(function (left, right) {
      return right.score - left.score;
    });
  }

  function chooseGreedy(state, player, weights, random) {
    const actions = rankActions(state, player, player, weights, random);
    return actions.length ? actions[0].action : null;
  }

  function resolveWeights(options, defaults) {
    const weights = options && options.weights;
    defaults = defaults || DEFAULT_EVALUATION_WEIGHTS;
    if (!weights) return defaults;
    if (typeof weights !== "object") {
      throw new Error("Heuristic weights must be an object of finite numbers.");
    }
    const resolved = {};
    Object.keys(defaults).forEach(function (name) {
      const value = weights[name];
      if (value !== undefined && !Number.isFinite(value)) {
        throw new Error("Heuristic weights must be an object of finite numbers.");
      }
      resolved[name] = value === undefined ? defaults[name] : value;
    });
    return resolved;
  }

  return {
    getFeatureKeys: function () { return FEATURE_KEYS.slice(); },
    evaluatePosition: evaluatePosition,
    extractPositionFeatures: extractPositionFeatures,
    evaluateFeatures: evaluateFeatures,
    extractHeuristicFeatures: extractHeuristicFeatures,
    evaluateHeuristics: evaluateHeuristics,
    generateCandidates: generateCandidates,
    findImmediateWinningAction: findImmediateWinningAction,
    hasUnavoidableImmediateWin: hasUnavoidableImmediateWin,
    findForcingWinningAction: findForcingWinningAction,
    analyzeForcingWinningAction: analyzeForcingWinningAction,
    chooseGreedy: chooseGreedy,
    rankActions: rankActions,
    resolveWeights: resolveWeights
  };
});
