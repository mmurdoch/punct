(function (root, factory) {
  "use strict";

  const Shared = root.PunctComputerPlayerShared || (typeof module !== "undefined" && module.exports
    ? require("./shared.js")
    : null);
  const player = factory(Shared, root.PunctGame);

  if (typeof module !== "undefined" && module.exports) module.exports = player;
  if (root) {
    root.PunctComputerPlayerModules = root.PunctComputerPlayerModules || Object.create(null);
    root.PunctComputerPlayerModules[player.id] = player;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Shared, Game) {
  "use strict";

  const ROOT_WIDTH = 3;
  const MAX_WIDTH = 2;
  const MIN_WIDTH = 2;
  const MAX_SEARCH_DEPTH = 3;
  const MAX_SEARCH_NODES = 16;
  const DEFAULT_TIME_BUDGET_MS = 1500;
  const WIN_SCORE = 100000;
  const weights = {
    opponentWeight: 1.25,
    centralSpaceWeight: 0.25,
    ownConnectionWeight: 1,
    mobilityWeight: 0,
    stackingWeight: 0
  };

  function opponentOf(player) {
    return player === "white" ? "black" : "white";
  }

  function terminalScore(state, perspective, ply) {
    if (state.winner === perspective) return WIN_SCORE - ply;
    if (state.winner) return -WIN_SCORE + ply;
    if (state.result) return 0;
    return null;
  }

  function actionKey(action) {
    return [
      action.type,
      action.pieceId,
      action.anchor.q,
      action.anchor.r,
      action.orientation
    ].join(":");
  }

  function positionKey(state) {
    const parts = [
      state.turn,
      state.winner || "",
      state.result || "",
      state.inventory.white.slice().sort().join(","),
      state.inventory.black.slice().sort().join(",")
    ];
    Object.keys(state.pieces).sort().forEach(function (pieceId) {
      const piece = state.pieces[pieceId];
      parts.push([
        pieceId,
        piece.owner,
        piece.anchor.q,
        piece.anchor.r,
        piece.orientation,
        piece.level,
        piece.cells.join(",")
      ].join(":"));
    });
    Game.BOARD.forEach(function (cell) {
      const stack = state.stacks[cell.key];
      if (!stack.length) return;
      parts.push(cell.key + "=" + stack.map(function (entry) {
        return [entry.id, entry.owner, entry.level].join(":");
      }).join(","));
    });
    return parts.join("|");
  }

  function sameAction(left, right) {
    return actionKey(left) === actionKey(right);
  }

  function prioritizeTableMove(moves, bestAction, width) {
    const selected = moves.slice(0, width);
    if (!bestAction) return selected;
    const index = moves.findIndex(function (entry) {
      return sameAction(entry.action, bestAction);
    });
    if (index < 0) return selected;
    const cachedMove = moves[index];
    const selectedIndex = selected.findIndex(function (entry) {
      return sameAction(entry.action, bestAction);
    });
    if (selectedIndex >= 0) {
      selected.splice(selectedIndex, 1);
      selected.unshift(cachedMove);
    } else if (selected.length) {
      selected[selected.length - 1] = cachedMove;
    }
    return selected;
  }

  function searchPosition(state, depth, alpha, beta, ply, context) {
    const terminal = terminalScore(state, context.perspective, ply);
    if (terminal !== null) return { complete: true, score: terminal };
    if (context.isExpired()) return { complete: false };

    const key = positionKey(state);
    const originalAlpha = alpha;
    const originalBeta = beta;
    const cached = context.table.get(key);
    if (cached && cached.depth >= depth) {
      if (cached.flag === "exact") return { complete: true, score: cached.score };
      if (cached.flag === "lower") alpha = Math.max(alpha, cached.score);
      else if (cached.flag === "upper") beta = Math.min(beta, cached.score);
      if (alpha >= beta) return { complete: true, score: cached.score };
    }

    context.nodes += 1;
    const moves = Shared.rankActions(
      state,
      state.turn,
      context.perspective,
      weights,
      context.random
    );
    if (context.isExpired()) return { complete: false };
    if (moves.length === 0) {
      const score = Shared.evaluatePosition(state, context.perspective, weights);
      context.table.set(key, { depth: depth, score: score, flag: "exact", bestAction: null });
      return { complete: true, score: score };
    }

    const maximizing = state.turn === context.perspective;
    const orderedMoves = maximizing ? moves : moves.slice().reverse();
    const width = maximizing ? MAX_WIDTH : MIN_WIDTH;
    const candidates = prioritizeTableMove(orderedMoves, cached && cached.bestAction, width);
    if (depth === 1) {
      let bestScore = maximizing ? -Infinity : Infinity;
      let bestAction = null;
      candidates.forEach(function (candidate) {
        const score = terminalScore(candidate.state, context.perspective, ply + 1);
        const actionScore = score === null ? candidate.score : score;
        if ((maximizing && actionScore > bestScore) ||
            (!maximizing && actionScore < bestScore)) {
          bestScore = actionScore;
          bestAction = candidate.action;
        }
      });
      context.table.set(key, {
        depth: depth,
        score: bestScore,
        flag: bestScore <= originalAlpha ? "upper" : bestScore >= originalBeta ? "lower" : "exact",
        bestAction: bestAction
      });
      return { complete: true, score: bestScore };
    }

    let bestScore = maximizing ? -Infinity : Infinity;
    let bestAction = null;
    for (let index = 0; index < candidates.length; index += 1) {
      if (context.isExpired()) return { complete: false };
      const child = searchPosition(
        candidates[index].state,
        depth - 1,
        alpha,
        beta,
        ply + 1,
        context
      );
      if (!child.complete) return child;
      if ((maximizing && child.score > bestScore) ||
          (!maximizing && child.score < bestScore)) {
        bestScore = child.score;
        bestAction = candidates[index].action;
      }
      if (maximizing) alpha = Math.max(alpha, bestScore);
      else beta = Math.min(beta, bestScore);
      if (alpha >= beta) break;
    }

    const flag = bestScore <= originalAlpha
      ? "upper"
      : bestScore >= originalBeta ? "lower" : "exact";
    context.table.set(key, {
      depth: depth,
      score: bestScore,
      flag: flag,
      bestAction: bestAction
    });
    return { complete: true, score: bestScore };
  }

  function chooseAction(state, player, options) {
    options = options || {};
    const random = options.random || Math.random;
    const timeBudget = Number.isFinite(options.timeBudgetMs) && options.timeBudgetMs > 0
      ? options.timeBudgetMs
      : DEFAULT_TIME_BUDGET_MS;
    const startedAt = performance.now();
    const isSeeded = typeof options.random === "function";
    const rankedActions = Shared.rankActions(state, player, player, weights, random);
    if (rankedActions.length === 0) return null;
    if (rankedActions[0].score >= WIN_SCORE) return rankedActions[0].action;

    const rootActions = rankedActions.slice(0, ROOT_WIDTH);
    const context = {
      nodes: 1,
      perspective: player,
      random: random,
      table: new Map(),
      isExpired: function () {
        return this.nodes >= MAX_SEARCH_NODES ||
          (!isSeeded && performance.now() - startedAt >= timeBudget);
      }
    };
    let bestAction = rootActions[0].action;

    for (let depth = 2; depth <= MAX_SEARCH_DEPTH; depth += 1) {
      let iterationComplete = true;
      let iterationBestAction = null;
      let iterationBestScore = -Infinity;
      let alpha = -Infinity;
      for (let index = 0; index < rootActions.length; index += 1) {
        if (context.isExpired()) {
          iterationComplete = false;
          break;
        }
        const result = searchPosition(
          rootActions[index].state,
          depth - 1,
          alpha,
          Infinity,
          1,
          context
        );
        if (!result.complete) {
          iterationComplete = false;
          break;
        }
        if (result.score > iterationBestScore) {
          iterationBestScore = result.score;
          iterationBestAction = rootActions[index].action;
        }
        alpha = Math.max(alpha, iterationBestScore);
      }
      if (!iterationComplete) break;
      bestAction = iterationBestAction;
    }
    return bestAction;
  }

  return {
    id: "connection-search-2",
    name: "Three-ply alpha-beta search",
    chooseAction: chooseAction
  };
});
