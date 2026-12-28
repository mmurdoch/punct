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
    const starts = sides[0].map(function (cellKey) { return BOARD_INDEX_BY_KEY[cellKey]; });
    const startFlags = new Uint8Array(Game.BOARD.length);
    starts.forEach(function (index) { startFlags[index] = 1; });
    return {
      starts: starts,
      startFlags: startFlags,
      ends: sides[1].map(function (cellKey) { return BOARD_INDEX_BY_KEY[cellKey]; }),
      targets: targets
    };
  });
  // Two bits per pair of opposite sides, one for each side.
  const SIDE_BITS = new Uint8Array(Game.BOARD.length);
  SIDE_INDEX_SETS.forEach(function (sides, index) {
    sides.starts.forEach(function (cell) { SIDE_BITS[cell] |= 1 << (index * 2); });
    sides.ends.forEach(function (cell) { SIDE_BITS[cell] |= 1 << (index * 2 + 1); });
  });
  const CENTER_FLAGS = Uint8Array.from(Game.BOARD, function (cell) {
    return Game.CENTER[cell.key] ? 1 : 0;
  });
  // Board indices covered by each piece type, anchor and orientation; null when off the board.
  const FOOTPRINTS = Object.create(null);
  Game.DEFINITIONS.forEach(function (definition) {
    const type = pieceType(definition);
    if (FOOTPRINTS[type]) return;
    FOOTPRINTS[type] = Game.BOARD.map(function (cell) {
      return [0, 1, 2, 3, 4, 5].map(function (orientation) {
        const cells = Game.translateCells(cell, definition, orientation).map(function (cellKey) {
          return BOARD_INDEX_BY_KEY[cellKey];
        });
        return cells.includes(undefined) ? null : cells;
      });
    });
  });
  // Route costs are small integers, so one bucket per cost replaces a priority queue.
  const MAX_ROUTE_COST = 64;
  // One piece covers three spaces, so a longer remaining route can rarely be completed in one turn.
  const MAX_THREAT_ROUTE = 3;
  const routeBuckets = Array.from({ length: MAX_ROUTE_COST }, function () {
    return new Int16Array(Game.BOARD.length * 6);
  });
  const routeBucketSizes = new Int32Array(MAX_ROUTE_COST);
  const routeDistances = new Int16Array(Game.BOARD.length);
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

  function codeOf(player) {
    return player === "white" ? 1 : 2;
  }

  function pieceType(definition) {
    return definition.shape + ":" + definition.punctIndex;
  }

  function getFootprint(action) {
    const anchorIndex = BOARD_INDEX_BY_KEY[Game.keyOf(action.anchor.q, action.anchor.r)];
    return FOOTPRINTS[pieceType(Game.getDefinition(action.pieceId))][anchorIndex][action.orientation];
  }

  // The visible owner (1 white, 2 black), level and piece on each space.
  function readSurface(state, ignoredPieceId) {
    const owners = new Uint8Array(Game.BOARD.length);
    const levels = new Int8Array(Game.BOARD.length).fill(-1);
    const ids = new Array(Game.BOARD.length).fill(null);
    Game.BOARD.forEach(function (cell, index) {
      const top = Game.getTop(state, cell.key, ignoredPieceId);
      if (!top) return;
      owners[index] = codeOf(top.owner);
      levels[index] = top.level;
      ids[index] = top.id;
    });
    return { owners: owners, levels: levels, ids: ids, routes: null };
  }

  // Returns the board as each action finds it: a moving piece is lifted off first.
  function createSurfaceReader(state) {
    const surfaces = Object.create(null);
    return function (action) {
      const lifted = action.type === "move" ? action.pieceId : "";
      if (!surfaces[lifted]) surfaces[lifted] = readSurface(state, lifted || undefined);
      return surfaces[lifted];
    };
  }

  // Matches Game.validateAction for an available piece and an aligned anchor.
  function fitsSurface(surface, action, cells, player) {
    if (!cells) return false;
    const owners = surface.owners;
    const levels = surface.levels;
    if (action.type === "place") {
      return cells.every(function (index) { return !CENTER_FLAGS[index] && !owners[index]; });
    }
    const definition = Game.getDefinition(action.pieceId);
    const anchorIndex = cells[definition.punctIndex];
    if (!owners[anchorIndex]) return cells.every(function (index) { return !owners[index]; });
    if (owners[anchorIndex] !== codeOf(player)) return false;
    const supportLevel = levels[anchorIndex];
    return cells.every(function (index, dot) {
      return levels[index] === supportLevel ||
        (dot === definition.bridgeIndex && levels[index] < supportLevel);
    });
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
    const surfaceFor = createSurfaceReader(state);
    function addIfValid(action) {
      if (!fitsSurface(surfaceFor(action), action, getFootprint(action), player)) return;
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
      const type = pieceType(Game.getDefinition(pieceId));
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
    const playerCode = codeOf(player);
    // The last reserve piece decides the game by central spaces, where new pieces can't be placed.
    const centralScore = state.inventory[player].length === 1 ? Game.countControlledSpaces(state) : null;
    const finalPlacementWins = !!centralScore && centralScore[player] > centralScore[opponentOf(player)];

    function connectsSides(bits) {
      return (bits & 3) === 3 || (bits & 12) === 12 || (bits & 48) === 48;
    }

    function connectionMasks(ignoredPieceId) {
      // Remove the moving piece before measuring components, since its old cells may lose ownership.
      const surface = readSurface(state, ignoredPieceId);
      const owners = surface.owners;
      const components = new Int16Array(Game.BOARD.length);
      components.fill(-1);
      const componentBits = [];
      Game.BOARD.forEach(function (cell, start) {
        if (components[start] !== -1 || owners[start] !== playerCode) return;
        const component = componentBits.length;
        const queue = [start];
        let bits = 0;
        components[start] = component;
        for (let index = 0; index < queue.length; index += 1) {
          const current = queue[index];
          bits |= SIDE_BITS[current];
          NEIGHBOR_INDICES[current].forEach(function (neighbor) {
            if (components[neighbor] !== -1 || owners[neighbor] !== playerCode) return;
            components[neighbor] = component;
            queue.push(neighbor);
          });
        }
        componentBits.push(bits);
      });
      const masks = Game.BOARD.map(function (_, index) {
        // A placed piece joins every component touching any of its three connected cells.
        let bits = SIDE_BITS[index];
        if (components[index] !== -1) bits |= componentBits[components[index]];
        NEIGHBOR_INDICES[index].forEach(function (neighbor) {
          if (components[neighbor] !== -1) bits |= componentBits[components[neighbor]];
        });
        return bits;
      });
      return {
        masks: masks, surface: surface, alreadyConnected: componentBits.some(connectsSides)
      };
    }

    function checkActions(pieceId, type, masks) {
      const footprints = FOOTPRINTS[pieceType(Game.getDefinition(pieceId))];
      const piece = state.pieces[pieceId];
      const winsWithoutConnecting = type === "place" && finalPlacementWins;
      for (let anchorIndex = 0; anchorIndex < Game.BOARD.length; anchorIndex += 1) {
        const cell = Game.BOARD[anchorIndex];
        for (let orientation = 0; orientation < 6; orientation += 1) {
          const cells = footprints[anchorIndex][orientation];
          if (!cells) continue;
          const bits = masks.masks[cells[0]] | masks.masks[cells[1]] | masks.masks[cells[2]];
          if (!winsWithoutConnecting && !masks.alreadyConnected && !connectsSides(bits)) continue;
          const action = {
            type: type, pieceId: pieceId, anchor: { q: cell.q, r: cell.r }, orientation: orientation
          };
          if (!fitsSurface(masks.surface, action, cells, player) ||
              (piece && !Game.alignedMove(piece.anchor, action.anchor))) continue;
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
      const type = pieceType(Game.getDefinition(pieceId));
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

  // refutations optionally collects defenses that worked, which are tried first on similar positions.
  function hasUnavoidableImmediateWin(position, player, refutations) {
    if ((player !== "white" && player !== "black") || position.turn !== opponentOf(player) ||
        position.result) {
      throw new Error("A forcing threat requires an unfinished position with the defender to move.");
    }
    const defender = opponentOf(player);
    const hypothetical = Game.cloneState(position);
    // Test the attacker's threat if the defender does not interfere.
    hypothetical.turn = player;
    const firstWin = findImmediateWinningAction(hypothetical, player);
    if (!firstWin || findImmediateWinningAction(position, defender)) return false;
    const knownWins = [firstWin];
    const winCells = [new Set(getFootprint(firstWin))];

    function winsWith(state, action) {
      if (!Game.validateAction(state, action, player).valid) return false;
      const trial = Game.cloneState(state);
      const applied = Game.applyAction(trial, action, player);
      if (!applied.valid) throw new Error("Validated winning move became invalid: " + applied.reason);
      return trial.winner === player;
    }

    function stopsEveryWin(defense) {
      const reply = Game.cloneState(position);
      const result = Game.applyAction(reply, defense, defender);
      if (!result.valid) throw new Error("Generated invalid defense: " + result.reason);
      if (reply.result) return reply.winner !== player;
      // Reuse witnessed wins before searching for another reply.
      if (knownWins.some(function (action) { return winsWith(reply, action); })) return false;
      const winningAction = findImmediateWinningAction(reply, player);
      if (!winningAction) return true;
      knownWins.push(winningAction);
      // Only a win that also works without this defense can be assumed to survive another one.
      if (winsWith(hypothetical, winningAction)) winCells.push(new Set(getFootprint(winningAction)));
      return false;
    }

    if (refutations && refutations.some(function (defense) {
      return Game.validateAction(position, defense, defender).valid && stopsEveryWin(defense);
    })) return false;

    const defenses = generateCandidates(position, defender, null, true);
    if (!defenses.length) return false;
    // Placing the last reserve piece ends the game, so those placements must be played out.
    const placementEndsGame = position.inventory[defender].length === 1;
    function touches(defense, cells) {
      return getFootprint(defense).some(function (index) { return cells.has(index); });
    }
    // Most defenses that work block the first win, so trying those first is quicker.
    const blocking = [];
    const others = [];
    defenses.forEach(function (defense) {
      (touches(defense, winCells[0]) ? blocking : others).push(defense);
    });
    for (const defense of blocking.concat(others)) {
      // A new piece only covers empty spaces, so it can't affect a win it doesn't touch.
      if (defense.type === "place" && !placementEndsGame && winCells.some(function (cells) {
        return !touches(defense, cells);
      })) continue;
      if (stopsEveryWin(defense)) {
        if (refutations) refutations.unshift(defense);
        return false;
      }
    }
    return true;
  }

  /**
   * Looks for a move that wins next turn whatever the opponent replies, assuming no move wins now.
   * At most maxThreats moves that threaten a win are proven or ruled out, shortest routes first.
   */
  function findForcedWin(state, player, maxThreats) {
    if ((player !== "white" && player !== "black") || state.turn !== player || state.result) {
      throw new Error("A forced win requires an unfinished position with the attacker to move.");
    }
    if (!Number.isInteger(maxThreats) || maxThreats < 1) {
      throw new Error("The forced-win limit must be a positive integer.");
    }
    const playerCode = codeOf(player);
    const surfaceFor = createSurfaceReader(state);
    const moves = [];
    generateCandidates(state, player, null, true).forEach(function (action) {
      const cells = getFootprint(action);
      // A new threat has to run through the piece just played.
      const costs = getSurfaceRoutes(surfaceFor(action), playerCode).map(function (route) {
        return Math.min(route.fromStart[cells[0]], route.fromStart[cells[1]], route.fromStart[cells[2]]) +
          Math.min(route.fromEnd[cells[0]], route.fromEnd[cells[1]], route.fromEnd[cells[2]]);
      });
      const shortest = Math.min.apply(null, costs);
      if (shortest > MAX_THREAT_ROUTE) return;
      moves.push({ action: action, shortest: shortest, total: costs[0] + costs[1] + costs[2] });
    });
    moves.sort(function (left, right) {
      return left.shortest - right.shortest || left.total - right.total;
    });
    const refutations = [];
    let threats = 0;
    for (const move of moves) {
      const next = Game.cloneState(state);
      const applied = Game.applyAction(next, move.action, player);
      if (!applied.valid) throw new Error("Generated invalid attack: " + applied.reason);
      if (next.result) continue;
      const undefended = Game.cloneState(next);
      undefended.turn = player;
      if (!findImmediateWinningAction(undefended, player)) continue;
      threats += 1;
      if (hasUnavoidableImmediateWin(next, player, refutations)) return { action: move.action, checked: threats };
      if (threats >= maxThreats) break;
    }
    return { action: null, checked: threats };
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

  function stepCost(owner, playerCode) {
    return owner === playerCode ? 0 : owner ? 3 : 1;
  }

  function pushRoute(index, cost) {
    routeDistances[index] = cost;
    routeBuckets[cost][routeBucketSizes[cost]] = index;
    routeBucketSizes[cost] += 1;
  }

  function shortestConnectionCost(owners, playerCode, sides) {
    routeDistances.fill(MAX_ROUTE_COST);
    routeBucketSizes.fill(0);
    sides.starts.forEach(function (index) { pushRoute(index, 0); });
    for (let cost = 0; cost < MAX_ROUTE_COST; cost += 1) {
      for (let position = 0; position < routeBucketSizes[cost]; position += 1) {
        const current = routeBuckets[cost][position];
        if (routeDistances[current] !== cost) continue;
        if (sides.targets[current]) return cost;
        const neighbors = NEIGHBOR_INDICES[current];
        for (let index = 0; index < neighbors.length; index += 1) {
          const neighbor = neighbors[index];
          const next = cost + stepCost(owners[neighbor], playerCode);
          if (next < routeDistances[neighbor]) pushRoute(neighbor, next);
        }
      }
    }
    throw new Error("The board sides are not connected.");
  }

  // The cost of reaching each space from one side, excluding that space's own cost.
  // Routes start free on their first side but pay to enter their last.
  function approachCosts(owners, playerCode, side, isStart) {
    const approaches = new Int16Array(Game.BOARD.length).fill(MAX_ROUTE_COST);
    routeDistances.fill(MAX_ROUTE_COST);
    routeBucketSizes.fill(0);
    side.forEach(function (index) {
      approaches[index] = 0;
      pushRoute(index, isStart ? 0 : stepCost(owners[index], playerCode));
    });
    for (let cost = 0; cost < MAX_ROUTE_COST; cost += 1) {
      for (let position = 0; position < routeBucketSizes[cost]; position += 1) {
        const current = routeBuckets[cost][position];
        if (routeDistances[current] !== cost) continue;
        const neighbors = NEIGHBOR_INDICES[current];
        for (let index = 0; index < neighbors.length; index += 1) {
          const neighbor = neighbors[index];
          if (cost < approaches[neighbor]) approaches[neighbor] = cost;
          const next = cost + stepCost(owners[neighbor], playerCode);
          if (next < routeDistances[neighbor]) pushRoute(neighbor, next);
        }
      }
    }
    return approaches;
  }

  function getSurfaceRoutes(surface, playerCode) {
    if (!surface.routes) surface.routes = [null, null, null];
    if (!surface.routes[playerCode]) {
      surface.routes[playerCode] = SIDE_INDEX_SETS.map(function (sides) {
        return {
          best: shortestConnectionCost(surface.owners, playerCode, sides),
          fromStart: approachCosts(surface.owners, playerCode, sides.starts, true),
          fromEnd: approachCosts(surface.owners, playerCode, sides.ends, false)
        };
      });
    }
    return surface.routes[playerCode];
  }

  // Finds route costs after a player covers three connected cells, reusing the surface's routes.
  function connectionCostsAfter(surface, nextOwners, cells, actorCode, playerCode) {
    const routes = getSurfaceRoutes(surface, playerCode);
    return SIDE_INDEX_SETS.map(function (sides, side) {
      const route = routes[side];
      if (playerCode === actorCode) {
        // The piece is free to cross, so a better route enters and leaves it at its cheapest cells.
        return Math.min(route.best,
          Math.min(route.fromStart[cells[0]], route.fromStart[cells[1]], route.fromStart[cells[2]]) +
          Math.min(route.fromEnd[cells[0]], route.fromEnd[cells[1]], route.fromEnd[cells[2]]));
      }
      // Covering cells never helps the other player; it matters only on one of their best routes.
      const blocksBestRoute = cells.some(function (index) {
        const cost = sides.startFlags[index] ? 0 : stepCost(surface.owners[index], playerCode);
        return route.fromStart[index] + cost + route.fromEnd[index] <= route.best;
      });
      return blocksBestRoute ? shortestConnectionCost(nextOwners, playerCode, sides) : route.best;
    });
  }

  function listPieces(state) {
    return Object.keys(state.pieces).map(function (pieceId) {
      const piece = state.pieces[pieceId];
      return {
        id: pieceId,
        owner: piece.owner,
        level: piece.level,
        cells: piece.cells.map(function (cellKey) { return BOARD_INDEX_BY_KEY[cellKey]; })
      };
    });
  }

  function createFeatures(surface, pieces, player, ownRemaining, opponentRemaining, ownCosts, opponentCosts) {
    const playerCode = codeOf(player);
    let spaceDifference = 0;
    let stackingDifference = 0;
    let elevatedSpaceDifference = 0;
    for (let index = 0; index < surface.owners.length; index += 1) {
      const owner = surface.owners[index];
      if (!owner) continue;
      const sign = owner === playerCode ? 1 : -1;
      stackingDifference += sign * surface.levels[index];
      if (surface.levels[index] > 0) elevatedSpaceDifference += sign;
      if (CENTER_FLAGS[index]) spaceDifference += sign;
    }
    let mobilityDifference = 0;
    let movableElevatedDifference = 0;
    pieces.forEach(function (piece) {
      if (surface.ids[piece.cells[0]] !== piece.id || surface.ids[piece.cells[1]] !== piece.id ||
          surface.ids[piece.cells[2]] !== piece.id) return;
      const sign = piece.owner === player ? 1 : -1;
      mobilityDifference += sign;
      if (piece.level > 0) movableElevatedDifference += sign;
    });
    function ascending(left, right) { return left - right; }
    ownCosts.sort(ascending);
    opponentCosts.sort(ascending);
    const centralSpace = spaceDifference / 19;
    return {
      opponentConnection: (opponentCosts[0] + opponentCosts[1] + opponentCosts[2]) / 40,
      ownConnection: (ownCosts[0] + ownCosts[1] + ownCosts[2]) / 40,
      centralSpace: centralSpace,
      mobility: mobilityDifference / 18,
      stacking: stackingDifference / 324,
      opponentBestRoute: opponentCosts[0] / 40,
      opponentSecondBestRoute: opponentCosts[1] / 40,
      ownBestRoute: ownCosts[0] / 40,
      ownSecondBestRoute: ownCosts[1] / 40,
      elevatedSpaces: elevatedSpaceDifference / Game.BOARD.length,
      movableElevatedPieces: movableElevatedDifference / 18,
      remainingPieces: (ownRemaining - opponentRemaining) / 18,
      centralSpaceOwnReserve: centralSpace * ownRemaining / 18,
      centralSpaceOpponentReserve: centralSpace * opponentRemaining / 18
    };
  }

  function extractPositionFeatures(state, player) {
    const opponent = opponentOf(player);
    const surface = readSurface(state);
    function connectionCosts(playerCode) {
      return SIDE_INDEX_SETS.map(function (sides) {
        return shortestConnectionCost(surface.owners, playerCode, sides);
      });
    }
    return createFeatures(
      surface, listPieces(state), player,
      state.inventory[player].length, state.inventory[opponent].length,
      connectionCosts(codeOf(player)), connectionCosts(codeOf(opponent))
    );
  }

  // Finds elevated opposing spaces that one of the player's legal stacking moves could cover.
  function findCoverableElevatedSpaces(state, player, surface) {
    const owners = surface.owners;
    const levels = surface.levels;
    const playerCode = codeOf(player);
    const covered = new Set();
    if (!owners.some(function (owner, index) {
      return owner && owner !== playerCode && levels[index] > 0;
    })) return covered;
    Object.keys(state.pieces).forEach(function (pieceId) {
      const piece = state.pieces[pieceId];
      if (piece.owner !== player || !Game.pieceIsMovable(state, piece)) return;
      const footprints = FOOTPRINTS[pieceType(Game.getDefinition(pieceId))];
      const lifted = readSurface(state, pieceId);
      Game.BOARD.forEach(function (cell, anchorIndex) {
        if (lifted.owners[anchorIndex] !== playerCode || !Game.alignedMove(piece.anchor, cell)) return;
        for (let orientation = 0; orientation < 6; orientation += 1) {
          const cells = footprints[anchorIndex][orientation];
          if (!fitsSurface(lifted, { type: "move", pieceId: pieceId }, cells, player)) continue;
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
    const surface = readSurface(state);
    const playerCode = codeOf(player);
    const sign = player === "white" ? 1 : -1;
    let elevated = 0;
    let central = 0;
    surface.owners.forEach(function (owner, index) {
      if (!owner) return;
      const difference = owner === playerCode ? 1 : -1;
      if (surface.levels[index] > 0) elevated += difference;
      if (CENTER_FLAGS[index]) central += difference;
    });
    const whiteReserve = state.inventory.white.length;
    const blackReserve = state.inventory.black.length;
    return {
      // Fades to zero once 40% of all pieces have been placed.
      earlyElevation: elevated * Math.max(0, (whiteReserve + blackReserve) / 36 - 0.6),
      coverableElevation: sign * (
        findCoverableElevatedSpaces(state, "black", surface).size -
        findCoverableElevatedSpaces(state, "white", surface).size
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

  function rankActions(state, actor, perspective, weights, random, includeFeatures, includeAll) {
    random = random || Math.random;
    const candidates = generateCandidates(state, actor, random, includeAll);
    if (state.turn !== actor) return [];
    const opponent = opponentOf(perspective);
    const actorCode = codeOf(actor);
    const surfaceFor = createSurfaceReader(state);
    const pieces = listPieces(state);

    // Scores an action without building its position; returns null if it might end the game.
    function predictFeatures(action) {
      const remaining = {
        white: state.inventory.white.length,
        black: state.inventory.black.length
      };
      if (action.type === "place") remaining[actor] -= 1;
      if (!remaining.white || !remaining.black) return null;
      const surface = surfaceFor(action);
      const cells = getFootprint(action);
      const anchorIndex = cells[Game.getDefinition(action.pieceId).punctIndex];
      const level = surface.owners[anchorIndex] ? surface.levels[anchorIndex] + 1 : 0;
      const next = {
        owners: surface.owners.slice(), levels: surface.levels.slice(), ids: surface.ids.slice()
      };
      cells.forEach(function (index) {
        next.owners[index] = actorCode;
        next.levels[index] = level;
        next.ids[index] = action.pieceId;
      });
      const ownCosts = connectionCostsAfter(surface, next.owners, cells, actorCode, codeOf(perspective));
      const opponentCosts = connectionCostsAfter(surface, next.owners, cells, actorCode, codeOf(opponent));
      if (ownCosts.includes(0) || opponentCosts.includes(0)) return null;
      const nextPieces = pieces.filter(function (piece) { return piece.id !== action.pieceId; });
      nextPieces.push({ id: action.pieceId, owner: actor, level: level, cells: cells });
      return createFeatures(
        next, nextPieces, perspective, remaining[perspective], remaining[opponent], ownCosts, opponentCosts
      );
    }

    function applyTo(action) {
      const trial = Game.cloneState(state);
      const applied = Game.applyAction(trial, action, actor);
      if (!applied.valid) throw new Error("Generated invalid action: " + applied.reason);
      return trial;
    }

    return candidates.map(function (action) {
      let trial = null;
      let features = predictFeatures(action);
      const rankedAction = { action: action, score: 0, unfinished: !!features };
      if (!features) {
        trial = applyTo(action);
        rankedAction.unfinished = !trial.result;
        if (!trial.winner) features = extractPositionFeatures(trial, perspective);
      }
      rankedAction.score = features
        ? evaluateFeatures(features, weights) + random() * 0.4
        : trial.winner === perspective ? 100000 : -100000;
      if (includeFeatures) rankedAction.features = features;
      // Most ranked moves are never explored, so their positions are built only when read.
      Object.defineProperty(rankedAction, "state", {
        enumerable: true,
        get: function () {
          if (!trial) trial = applyTo(action);
          return trial;
        }
      });
      return rankedAction;
    }).sort(function (left, right) {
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
    findForcedWin: findForcedWin,
    analyzeForcingWinningAction: analyzeForcingWinningAction,
    chooseGreedy: chooseGreedy,
    rankActions: rankActions,
    resolveWeights: resolveWeights
  };
});
