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

  function opponentOf(player) {
    return player === "white" ? "black" : "white";
  }

  function generateCandidates(state, player, random) {
    random = random || Math.random;
    const candidateAnchors = Object.create(null);
    const occupied = Game.BOARD.filter(function (cell) {
      return !!Game.getTop(state, cell.key);
    });
    if (occupied.length === 0) {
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

    if (actions.length > 700) {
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

  function evaluatePosition(state, player, weights) {
    const opponent = opponentOf(player);
    const playerCode = player === "white" ? 1 : 2;
    const opponentCode = opponent === "white" ? 1 : 2;
    const owners = new Uint8Array(Game.BOARD.length);
    let whiteSpaces = 0;
    let blackSpaces = 0;
    Game.BOARD.forEach(function (cell, index) {
      const owner = Game.visibleOwner(state, cell.key);
      if (owner === "white") owners[index] = 1;
      else if (owner === "black") owners[index] = 2;
      if (!Game.CENTER[cell.key]) return;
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
    return (opponentCost * weights.opponentWeight - ownCost) * 10 +
      spaceDifference * weights.centralSpaceWeight;
  }

  function rankActions(state, actor, perspective, weights, random) {
    random = random || Math.random;
    return generateCandidates(state, actor, random).map(function (action) {
      const trial = Game.cloneState(state);
      const applied = Game.applyAction(trial, action, actor);
      if (!applied.valid) return null;
      let score;
      if (trial.winner === perspective) {
        score = 100000;
      } else if (trial.winner === opponentOf(perspective)) {
        score = -100000;
      } else {
        score = evaluatePosition(trial, perspective, weights) + random() * 0.4;
      }
      return { action: action, score: score, state: trial };
    }).filter(Boolean).sort(function (left, right) {
      return right.score - left.score;
    });
  }

  function chooseGreedy(state, player, weights, random) {
    const actions = rankActions(state, player, player, weights, random);
    return actions.length ? actions[0].action : null;
  }

  return {
    evaluatePosition: evaluatePosition,
    generateCandidates: generateCandidates,
    chooseGreedy: chooseGreedy,
    rankActions: rankActions
  };
});
