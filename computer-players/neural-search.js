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

  function createSearch(state, player, options) {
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
    const heuristicWeights = options.heuristicWeights || null;
    const heuristicWidth = optionInteger(options, "heuristicWidth", 24, 700);
    const forcedWinLimit = options.forcedWinLimit === undefined
      ? 0 : optionInteger(options, "forcedWinLimit", 0, 1000);
    const seeded = typeof options.random === "function";
    const started = performance.now();
    const table = new Map();
    let nodes = 0;
    let completedDepth = 0;
    let decisionReason = "search";
    let immediateSafety = "unknown";
    let forcingThreat = { status: "not-checked", checked: 0, total: 0, attack: null };
    const threatChecks = [];
    let rootMoveRanks = null;
    let tacticalOverride = null;
    let forcedWin = null;
    if (options.onDecision !== undefined && typeof options.onDecision !== "function") {
      throw new Error("onDecision must be a function.");
    }
    // The trace only observes the decision, so recorded decisions still replay exactly.
    const trace = options.onTrace ? { rootMoves: [], shortlist: [], iterations: [] } : null;

    function finish(action) {
      if (options.onDecision) {
        const index = rootMoveRanks && action
          ? rootMoveRanks.indexOf(JSON.stringify(action)) : -1;
        const neuralRank = index < 0 ? null : index + 1;
        // Decisions made without the forced-win check keep their original summary format.
        options.onDecision(Object.assign({
          reason: decisionReason,
          search: { nodes: nodes, completedDepth: completedDepth },
          immediateSafety: immediateSafety,
          forcingThreat: forcingThreat,
          threatChecks: threatChecks,
          selection: {
            neuralRank: neuralRank,
            inOriginalShortlist: rootMoveRanks && action ? index >= 0 && index < rootWidth : null,
            tacticalOverride: tacticalOverride
          }
        }, forcedWinLimit ? { forcedWin: forcedWin } : {}));
      }
      if (trace) options.onTrace(trace);
      return action;
    }

    function terminal(position, ply) {
      if (position.winner === player) return WIN_SCORE - ply;
      if (position.winner) return -WIN_SCORE + ply;
      if (position.result) return 0;
      return null;
    }

    function clampScore(score) {
      if (!Number.isFinite(score)) throw new Error("Position evaluation produced a non-finite score.");
      return Math.max(-WIN_SCORE + 100, Math.min(WIN_SCORE - 100, score));
    }

    function scoreFeatures(features) {
      return clampScore(Neural.predict(features, model));
    }

    function adjustScore(score, position) {
      return heuristicWeights
        ? clampScore(score + Shared.evaluateHeuristics(position, player, heuristicWeights))
        : score;
    }

    function scorePosition(position) {
      return adjustScore(scoreFeatures(Shared.extractPositionFeatures(position, player)), position);
    }

    function ranked(position, actor, ply) {
      const maximizing = actor === player;
      const moves = Shared.rankActions(position, actor, player, null, random, true,
        ply === 1 && options.rootAll === true);
      moves.forEach(function (move) {
        // Reading move.state builds the full position, so skip it for unfinished games.
        const score = move.unfinished ? null : terminal(move.state, ply);
        move.neuralScore = score === null ? scoreFeatures(move.features) : score;
      });
      function byScore(a, b) {
        return maximizing ? b.neuralScore - a.neuralScore : a.neuralScore - b.neuralScore;
      }
      moves.sort(byScore);
      if (!heuristicWeights) return moves;
      // The heuristics are costlier than the network, so only leading moves are adjusted.
      const leading = moves.slice(0, heuristicWidth);
      leading.forEach(function (move) {
        if (move.unfinished || terminal(move.state, ply) === null) {
          move.neuralScore = adjustScore(move.neuralScore, move.state);
        }
      });
      return leading.sort(byScore).concat(moves.slice(heuristicWidth));
    }

    function expired() {
      return nodes >= nodeLimit || (!seeded && !options.nodeBudgetOnly && performance.now() - started >= timeBudget);
    }

    function search(position, depth, alpha, beta, ply) {
      if (options.prototypeSearchBackend) {
        const result = options.prototypeSearchBackend.search(position, depth, alpha, beta, ply);
        nodes = options.prototypeSearchBackend.nodes();
        return result;
      }
      const outcome = terminal(position, ply);
      if (outcome !== null) return { complete: true, score: outcome, line: [] };
      if (expired()) return { complete: false };
      if (depth === 0) {
        return {
          complete: true,
          score: scorePosition(position),
          line: []
        };
      }
      const key = depth + ":" + ply + ":" + JSON.stringify(position);
      const originalAlpha = alpha;
      const originalBeta = beta;
      const cached = table.get(key);
      if (cached) {
        if (cached.flag === "exact") return { complete: true, score: cached.score, line: cached.line };
        if (cached.flag === "lower") alpha = Math.max(alpha, cached.score);
        else beta = Math.min(beta, cached.score);
        if (alpha >= beta) return { complete: true, score: cached.score, line: cached.line };
      }
      nodes += 1;
      if (options.checkImmediateWins) {
        const winningAction = Shared.findImmediateWinningAction(position, position.turn);
        if (winningAction) {
          return {
            complete: true,
            score: position.turn === player ? WIN_SCORE - ply - 1 : -WIN_SCORE + ply + 1,
            line: [winningAction]
          };
        }
      }
      const moves = ranked(position, position.turn, ply + 1);
      if (!moves.length) {
        return {
          complete: true,
          score: scorePosition(position),
          line: []
        };
      }
      const maximizing = position.turn === player;
      let best = maximizing ? -Infinity : Infinity;
      let line = [];
      for (const move of moves.slice(0, width)) {
        const result = search(move.state, depth - 1, alpha, beta, ply + 1);
        if (!result.complete) return result;
        if (maximizing ? result.score > best : result.score < best) {
          best = result.score;
          line = [move.action].concat(result.line);
        }
        if (maximizing) alpha = Math.max(alpha, best);
        else beta = Math.min(beta, best);
        if (alpha >= beta) break;
      }
      table.set(key, {
        score: best,
        line: line,
        flag: best <= originalAlpha ? "upper" : best >= originalBeta ? "lower" : "exact"
      });
      return { complete: true, score: best, line: line };
    }

    // Scores each action separately, giving every one the same node limit and a full search window.
    function compareActions(actions) {
      return actions.map(function (action) {
        const next = Game.cloneState(state);
        const applied = Game.applyAction(next, action, player);
        if (!applied.valid) throw new Error("Cannot compare an illegal move: " + applied.reason);
        table.clear();
        nodes = 0;
        if (options.prototypeSearchBackend) options.prototypeSearchBackend.clear();
        const depths = [];
        for (let depth = 2; depth <= maxDepth; depth += 1) {
          const result = search(next, depth - 1, -Infinity, Infinity, 1);
          if (!result.complete) break;
          depths.push({ depth: depth, score: result.score, line: result.line });
          if (Math.abs(result.score) > WIN_SCORE - 100) break;
        }
        return { action: action, depths: depths, nodes: nodes };
      });
    }

    function choose() {
      if (options.checkImmediateWins) {
        const winningAction = Shared.findImmediateWinningAction(state, player);
        if (winningAction) {
          decisionReason = "immediate-win";
          tacticalOverride = "immediate-win";
          return finish(winningAction);
        }
      }
      if (forcedWinLimit) {
        const result = Shared.findForcedWin(state, player, forcedWinLimit);
        forcedWin = { status: result.action ? "found" : "not-found", checked: result.checked };
        if (result.action) {
          decisionReason = "forced-win";
          tacticalOverride = "forced-win";
          return finish(result.action);
        }
      }
      const rootMoves = ranked(state, player, 1);
      if (!rootMoves.length) {
        decisionReason = "no-legal-action";
        return finish(null);
      }
      if (options.onDecision) {
        rootMoveRanks = rootMoves.map(function (move) { return JSON.stringify(move.action); });
      }
      if (trace) {
        trace.rootMoves = rootMoves.map(function (move) {
          return { action: move.action, score: move.neuralScore };
        });
      }
      if (terminal(rootMoves[0].state, 1) === WIN_SCORE - 1) {
        decisionReason = "immediate-win";
        tacticalOverride = "immediate-win";
        return finish(rootMoves[0].action);
      }
      const selected = rootMoves.slice(0, rootWidth);
      let bestAction = selected[0].action;
      const safety = new Map();
      const forcingAnalyses = new Map();
      const verifiedAttacks = new Map();
      function isSafe(move) {
        const key = JSON.stringify(move.action);
        if (safety.has(key)) return safety.get(key);
        const outcome = terminal(move.state, 1);
        const safe = outcome === null
          ? !Shared.findImmediateWinningAction(move.state, move.state.turn)
          : outcome >= 0;
        safety.set(key, safe);
        return safe;
      }

      function analyzeThreat(position) {
        const key = JSON.stringify(position);
        if (!forcingAnalyses.has(key)) {
          forcingAnalyses.set(key, Shared.analyzeForcingWinningAction(position, position.turn, 16));
        }
        return forcingAnalyses.get(key);
      }

      function isForcingAttack(position, attack) {
        const key = JSON.stringify([position, attack]);
        if (verifiedAttacks.has(key)) return verifiedAttacks.get(key);
        let forcing = false;
        if (Game.validateAction(position, attack, position.turn).valid) {
          const trial = Game.cloneState(position);
          const applied = Game.applyAction(trial, attack, position.turn);
          if (!applied.valid) throw new Error("Validated attack became invalid: " + applied.reason);
          forcing = trial.winner === position.turn ||
            (!trial.result && Shared.hasUnavoidableImmediateWin(trial, position.turn));
        }
        verifiedAttacks.set(key, forcing);
        return forcing;
      }

      let knownSafe = null;
      let addedDefense = null;
      if (options.checkImmediateDefenses) {
        const shortlistedDefense = selected.find(isSafe);
        if (shortlistedDefense) {
          knownSafe = shortlistedDefense;
          if (bestAction !== shortlistedDefense.action) tacticalOverride = "immediate-defense";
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
            knownSafe = defense;
            addedDefense = defense;
            selected[selected.length - 1] = defense;
            bestAction = defense.action;
            tacticalOverride = "immediate-defense";
          }
        }
      }
      if (trace) trace.shortlist = selected.map(function (move) { return move.action; });
      if (options.prototypeSearchBackend) {
        const result = options.prototypeSearchBackend.iterate(
          selected.map(function (move) { return move.action; }), maxDepth
        );
        nodes = options.prototypeSearchBackend.nodes();
        if (result.completedDepth) {
          bestAction = selected[result.bestIndex].action;
          tacticalOverride = addedDefense && bestAction === addedDefense.action
            ? "immediate-defense" : null;
          completedDepth = result.completedDepth;
        }
        if (trace) trace.iterations = result.iterations;
      } else {
        for (let depth = 2; depth <= maxDepth; depth += 1) {
          const scores = [];
          let alpha = -Infinity;
          let iterationAction = null;
          let complete = true;
          for (const move of selected) {
            const result = search(move.state, depth - 1, alpha, Infinity, 1);
            if (!result.complete) {
              complete = false;
              break;
            }
            // A move that doesn't beat an earlier one is only known to score no higher than this.
            scores.push({ action: move.action, score: result.score, exact: result.score > alpha });
            if (result.score > alpha) {
              alpha = result.score;
              iterationAction = move.action;
            }
          }
          if (!complete) break;
          if (trace) trace.iterations.push({ depth: depth, scores: scores });
          bestAction = iterationAction;
          tacticalOverride = addedDefense && iterationAction === addedDefense.action
            ? "immediate-defense" : null;
          completedDepth = depth;
        }
      }
      const candidates = selected.concat(rootMoves);
      let best = candidates.find(function (move) { return move.action === bestAction; });
      if (options.checkImmediateDefenses && best && !isSafe(best) && knownSafe) {
        best = knownSafe;
        bestAction = best.action;
        decisionReason = "immediate-defense";
        tacticalOverride = "immediate-defense";
      }
      if (options.checkImmediateDefenses && best) {
        immediateSafety = isSafe(best) ? "safe" : "unsafe";
      }
      if (options.checkForcingThreats) {
        const safe = best && !best.state.result ? isSafe(best) : false;
        if (best && !best.state.result && immediateSafety === "unknown") {
          immediateSafety = safe ? "safe" : "unsafe";
        }
        if (safe && (forcingThreat = analyzeThreat(best.state)).status === "confirmed") {
          threatChecks.push({ action: best.action, result: forcingThreat });
          const attack = forcingThreat.attack;
          const legal = Shared.generateCandidates(state, player, random, true);
          const ordered = legal.filter(function (action) { return action.type === "move"; })
            .concat(legal.filter(function (action) { return action.type === "place"; }));
          const hypothetical = Game.cloneState(state);
          hypothetical.turn = best.state.turn;
          const immediateThreat = Shared.findImmediateWinningAction(hypothetical, hypothetical.turn);
          const threatCells = immediateThreat && immediateThreat.pieceId && immediateThreat.anchor
            ? new Set(Game.translateCells(
              immediateThreat.anchor, Game.getDefinition(immediateThreat.pieceId), immediateThreat.orientation
            ))
            : new Set();
          const targeted = ordered.filter(function (action) {
            return Game.translateCells(action.anchor, Game.getDefinition(action.pieceId), action.orientation)
              .some(function (cell) { return threatCells.has(cell); });
          });

          function diversify(moves) {
            const first = [];
            const rest = [];
            const groups = new Set();
            moves.forEach(function (move) {
              const action = move.action;
              const key = [action.pieceId, action.anchor.q, action.anchor.r].join(":");
              if (groups.has(key)) rest.push(move);
              else {
                groups.add(key);
                first.push(move);
              }
            });
            return first.concat(rest);
          }

          const sources = [
            diversify(targeted.map(function (action) { return { action: action }; })),
            diversify(candidates),
            diversify(ordered.map(function (action) { return { action: action }; }))
          ];
          const offsets = [0, 0, 0];
          const seen = new Set([JSON.stringify(best.action)]);
          let considered = 0;
          let analyzed = 0;
          while (considered < 64) {
            let move = null;
            for (let source = 0; source < sources.length; source += 1) {
              const index = (considered + source) % sources.length;
              while (offsets[index] < sources[index].length) {
                const candidate = sources[index][offsets[index]++];
                if (!seen.has(JSON.stringify(candidate.action))) {
                  move = candidate;
                  break;
                }
              }
              if (move) break;
            }
            if (!move) break;
            const key = JSON.stringify(move.action);
            seen.add(key);
            considered += 1;
            if (!move.state) {
              const trial = Game.cloneState(state);
              const applied = Game.applyAction(trial, move.action, player);
              if (!applied.valid) throw new Error("Generated invalid alternative: " + applied.reason);
              move.state = trial;
            }
            if (!isSafe(move)) continue;
            if (move.state.result) {
              decisionReason = "avoided-confirmed-fork";
              tacticalOverride = "avoided-confirmed-fork";
              immediateSafety = "safe";
              forcingThreat = { status: "not-checked", checked: 0, total: 0, attack: null };
              return finish(move.action);
            }
            if (isForcingAttack(move.state, attack)) {
              threatChecks.push({
                action: move.action,
                result: { status: "confirmed", attack: attack, checked: 1, total: null }
              });
              continue;
            }
            if (analyzed >= 8) break;
            analyzed += 1;
            const alternative = analyzeThreat(move.state);
            threatChecks.push({ action: move.action, result: alternative });
            if (alternative.status !== "confirmed") {
              decisionReason = "avoided-confirmed-fork";
              tacticalOverride = "avoided-confirmed-fork";
              immediateSafety = "safe";
              forcingThreat = alternative;
              return finish(move.action);
            }
          }
          decisionReason = "confirmed-fork-no-alternative";
        } else if (best && !best.state.result && forcingThreat.status !== "not-checked") {
          threatChecks.push({ action: best.action, result: forcingThreat });
        }
      }
      return finish(bestAction);
    }

    return { choose: choose, compareActions: compareActions };
  }

  return {
    id: "connection-neural-search-1",
    name: "Neural-guided alpha-beta search",
    chooseAction: function (state, player, options) {
      return createSearch(state, player, options).choose();
    },
    compareActions: function (state, player, actions, options) {
      return createSearch(state, player, options).compareActions(actions);
    }
  };
});
