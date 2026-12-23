(function (root, factory) {
  "use strict";

  const isNode = typeof module !== "undefined" && module.exports;
  const Game = root.PunctGame || (isNode ? require("../game.js") : null);
  const Shared = root.PunctComputerPlayerShared || (isNode ? require("./shared.js") : null);
  const Neural = isNode
    ? require("./neural.js")
    : root.PunctComputerPlayerModules["connection-neural-1"];
  const player = factory(Game, Shared, Neural);
  if (isNode) module.exports = player;
  if (root) {
    root.PunctComputerPlayerModules = root.PunctComputerPlayerModules || Object.create(null);
    root.PunctComputerPlayerModules[player.id] = player;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Game, Shared, Neural) {
  "use strict";

  const WIN_SCORE = 100000;

  function optionInteger(options, name, fallback, maximum) {
    const value = options[name] === undefined ? fallback : options[name];
    if (!Number.isInteger(value) || value < 1 || value > maximum) {
      throw new Error(name + " must be an integer from 1 to " + maximum + ".");
    }
    return value;
  }

  function chooseAction(state, player, options) {
    options = options || {};
    const model = Neural.validateModel(options.model || Neural.getDefaultModel());
    const random = options.random || Math.random;
    const rootWidth = optionInteger(options, "rootWidth", 4, 700);
    const width = optionInteger(options, "searchWidth", 2, 700);
    const maxDepth = optionInteger(options, "searchDepth", 3, 10);
    const nodeLimit = optionInteger(options, "nodeLimit", 24, 100000);
    const timeBudget = options.timeBudgetMs === undefined ? 1500 : options.timeBudgetMs;
    if (!Number.isFinite(timeBudget) || timeBudget <= 0) {
      throw new Error("timeBudgetMs must be a positive finite number.");
    }
    const seeded = typeof options.random === "function";
    const started = performance.now();
    const table = new Map();
    let nodes = 0;

    function terminal(position, ply) {
      if (position.winner === player) return WIN_SCORE - ply;
      if (position.winner) return -WIN_SCORE + ply;
      if (position.result) return 0;
      return null;
    }

    function scoreFeatures(features) {
      const score = Neural.predict(features, model);
      if (!Number.isFinite(score)) throw new Error("Neural evaluation produced a non-finite score.");
      return Math.max(-WIN_SCORE + 100, Math.min(WIN_SCORE - 100, score));
    }

    function ranked(position, actor, ply) {
      const maximizing = actor === player;
      const moves = Shared.rankActions(position, actor, player, null, random, true);
      moves.forEach(function (move) {
        const score = terminal(move.state, ply);
        move.neuralScore = score === null ? scoreFeatures(move.features) : score;
      });
      moves.sort(function (a, b) {
        return maximizing ? b.neuralScore - a.neuralScore : a.neuralScore - b.neuralScore;
      });
      return moves;
    }

    function expired() {
      return nodes >= nodeLimit || (!seeded && !options.nodeBudgetOnly && performance.now() - started >= timeBudget);
    }

    function search(position, depth, alpha, beta, ply) {
      const outcome = terminal(position, ply);
      if (outcome !== null) return { complete: true, score: outcome };
      if (expired()) return { complete: false };
      if (depth === 0) {
        return {
          complete: true,
          score: scoreFeatures(Shared.extractPositionFeatures(position, player))
        };
      }
      const key = depth + ":" + ply + ":" + JSON.stringify(position);
      const originalAlpha = alpha;
      const originalBeta = beta;
      const cached = table.get(key);
      if (cached) {
        if (cached.flag === "exact") return { complete: true, score: cached.score };
        if (cached.flag === "lower") alpha = Math.max(alpha, cached.score);
        else beta = Math.min(beta, cached.score);
        if (alpha >= beta) return { complete: true, score: cached.score };
      }
      nodes += 1;
      if (options.checkImmediateWins) {
        const winningAction = Shared.findImmediateWinningAction(position, position.turn);
        if (winningAction) {
          return {
            complete: true,
            score: position.turn === player ? WIN_SCORE - ply - 1 : -WIN_SCORE + ply + 1
          };
        }
      }
      const moves = ranked(position, position.turn, ply + 1);
      if (!moves.length) {
        return {
          complete: true,
          score: scoreFeatures(Shared.extractPositionFeatures(position, player))
        };
      }
      const maximizing = position.turn === player;
      let best = maximizing ? -Infinity : Infinity;
      for (const move of moves.slice(0, width)) {
        const result = search(move.state, depth - 1, alpha, beta, ply + 1);
        if (!result.complete) return result;
        best = maximizing ? Math.max(best, result.score) : Math.min(best, result.score);
        if (maximizing) alpha = Math.max(alpha, best);
        else beta = Math.min(beta, best);
        if (alpha >= beta) break;
      }
      table.set(key, {
        score: best,
        flag: best <= originalAlpha ? "upper" : best >= originalBeta ? "lower" : "exact"
      });
      return { complete: true, score: best };
    }

    if (options.checkImmediateWins) {
      const winningAction = Shared.findImmediateWinningAction(state, player);
      if (winningAction) return winningAction;
    }
    const rootMoves = ranked(state, player, 1);
    if (!rootMoves.length) return null;
    if (terminal(rootMoves[0].state, 1) === WIN_SCORE - 1) return rootMoves[0].action;
    const selected = rootMoves.slice(0, rootWidth);
    let bestAction = selected[0].action;
    function isSafe(move) {
      const outcome = terminal(move.state, 1);
      return outcome === null
        ? !Shared.findImmediateWinningAction(move.state, move.state.turn)
        : outcome >= 0;
    }

    if (options.checkImmediateDefenses) {
      const shortlistedDefense = selected.find(isSafe);
      if (shortlistedDefense) {
        bestAction = shortlistedDefense.action;
      } else {
        let defense = rootMoves.slice(rootWidth).find(isSafe);
        if (!defense) {
          const seen = new Set(rootMoves.map(function (move) {
            return JSON.stringify(move.action);
          }));
          const actions = Shared.generateCandidates(state, player, random, true);
          for (const action of actions) {
            if (seen.has(JSON.stringify(action))) continue;
            const trial = Game.cloneState(state);
            const result = Game.applyAction(trial, action, player);
            if (!result.valid) throw new Error("Generated invalid defense: " + result.reason);
            const move = { action: action, state: trial };
            if (isSafe(move)) {
              defense = move;
              break;
            }
          }
        }
        if (defense) {
          selected[selected.length - 1] = defense;
          bestAction = defense.action;
        }
      }
    }
    for (let depth = 2; depth <= maxDepth; depth += 1) {
      let alpha = -Infinity;
      let iterationAction = null;
      let complete = true;
      for (const move of selected) {
        const result = search(move.state, depth - 1, alpha, Infinity, 1);
        if (!result.complete) {
          complete = false;
          break;
        }
        if (result.score > alpha) {
          alpha = result.score;
          iterationAction = move.action;
        }
      }
      if (!complete) break;
      bestAction = iterationAction;
    }
    if (options.checkForcingThreats) {
      const candidates = selected.concat(rootMoves);
      const best = candidates.find(function (move) { return move.action === bestAction; });
      if (best && !best.state.result && isSafe(best) &&
          Shared.findForcingWinningAction(best.state, best.state.turn, random, 4)) {
        const seen = new Set([JSON.stringify(best.action)]);
        let considered = 0;
        for (const move of candidates) {
          const key = JSON.stringify(move.action);
          if (seen.has(key)) continue;
          seen.add(key);
          considered += 1;
          if (considered > 8) break;
          if (!isSafe(move)) continue;
          if (move.state.result ||
              !Shared.findForcingWinningAction(move.state, move.state.turn, random, 4)) {
            return move.action;
          }
        }
      }
    }
    return bestAction;
  }

  return {
    id: "connection-neural-search-1",
    name: "Neural-guided alpha-beta search",
    chooseAction: chooseAction
  };
});
