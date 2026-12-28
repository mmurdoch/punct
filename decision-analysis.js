(function (root, factory) {
  "use strict";

  const isNode = typeof module !== "undefined" && module.exports;
  const api = isNode
    ? factory(require("./game.js"), require("./feedback.js"), require("./computer-players/shared.js"),
      require("./computer-players/neural.js"), require("./computer-players/neural-search.js"),
      require("./computer-players/ai.js"), require("./prototypes/rust-forcing/player.js"))
    : factory(root.PunctGame, root.PunctFeedback, root.PunctComputerPlayerShared,
      root.PunctComputerPlayerModules["connection-neural-1"],
      root.PunctComputerPlayerModules["connection-neural-search-1"],
      root.PunctComputerPlayerModules["connection-neural-normalized-search-4-6-1000"], root.PunctRustPlayer);
  if (isNode) module.exports = api;
  else root.PunctDecisionAnalysis = api;
})(typeof globalThis !== "undefined" ? globalThis : this,
  function (Game, Feedback, Shared, Neural, Search, BestAi, Rust) {
  "use strict";

  const REPLAYABLE_PLAYERS = [Search.id, BestAi.id];
  const CURRENT_AI_SEEDS = [1, 2, 3];
  const THREAT_CANDIDATES = 16;
  // From narrow and deep to wide and shallow, so one search's blind spot can't decide the result.
  const COMPARISON_SEARCHES = [
    { searchWidth: 2, searchDepth: 6, nodeLimit: 1000 },
    { searchWidth: 6, searchDepth: 4, nodeLimit: 1500 },
    { searchWidth: 8, searchDepth: 4, nodeLimit: 3000 }
  ];
  const DECIDED_SCORE = 99900;
  const CLEAR_DIFFERENCE = 15;

  function createRandom(seed) {
    let state = seed >>> 0;
    function random() {
      state = (state + 0x6D2B79F5) >>> 0;
      let value = state;
      value = Math.imul(value ^ (value >>> 15), value | 1);
      value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
      return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
    }
    random.getState = function () { return state; };
    return random;
  }

  function loadPosition(before) {
    return Game.loadGameState(Game.createGameState(before));
  }

  function samePlacement(left, right) {
    return left.type === right.type && left.anchor.q === right.anchor.q && left.anchor.r === right.anchor.r;
  }

  // The AI samples one piece of each type, so equivalent moves are matched by their resulting position.
  function findRank(position, rootMoves, action) {
    const target = Feedback.describePosition(Feedback.resultOf(position, action));
    const index = rootMoves.findIndex(function (move) {
      return samePlacement(move.action, action) &&
        Feedback.describePosition(Feedback.resultOf(position, move.action)) === target;
    });
    return index < 0 ? null : index + 1;
  }

  function scoreMove(position, action, model, heuristicWeights) {
    const player = position.turn;
    const result = Feedback.resultOf(position, action);
    if (result.result) return { network: null, adjusted: result.winner === player ? Infinity : 0 };
    const network = Neural.predict(Shared.extractPositionFeatures(result, player), model);
    return {
      network: network,
      adjusted: network + (heuristicWeights ? Shared.evaluateHeuristics(result, player, heuristicWeights) : 0)
    };
  }

  // Where the move would have ranked if the sample had included it. The strategy rules only adjust
  // the leading moves, so the network score decides whether they apply to it.
  function rankIfSampled(rootMoves, score, settings) {
    if (score.network === null) return 1;
    const width = settings.heuristicWeights ? settings.heuristicWidth : 0;
    const leads = rootMoves.length <= width || score.network > rootMoves[width].score;
    const compared = width && leads ? rootMoves.slice(0, width) : rootMoves.slice(width);
    const value = width && leads ? score.adjusted : score.network;
    return (width && !leads ? width : 0) + 1 +
      compared.filter(function (move) { return move.score > value; }).length;
  }

  function runSearch(position, settings, model, random, player) {
    let summary = null;
    let trace = null;
    const action = (player || Search).chooseAction(position, position.turn, Object.assign({}, settings, {
      model: model, random: random,
      onDecision: function (value) { summary = value; },
      onTrace: function (value) { trace = value; }
    }));
    return { action: action, summary: summary, trace: trace };
  }

  function describeCandidate(position, run, action, model, settings) {
    const rank = findRank(position, run.trace.rootMoves, action);
    return {
      sampled: rank !== null,
      rank: rank,
      rankIfSampled: rank || rankIfSampled(run.trace.rootMoves,
        scoreMove(position, action, model, settings.heuristicWeights), settings)
    };
  }

  function findCause(position, run, candidate, alternative, settings) {
    if (["immediate-win", "forced-win"].includes(run.summary.reason)) return "tactical-override";
    if (!candidate.sampled) return "not-sampled";
    if (candidate.rank > settings.rootWidth) return "ranked-low";
    const searched = findRank(position, run.trace.shortlist.map(function (action) {
      return { action: action };
    }), alternative) !== null;
    return !searched || run.summary.selection.tacticalOverride ? "tactical-override" : "search-rejected";
  }

  /**
   * Repeats a recorded decision and reports where the preferred move dropped out.
   * Findings are only given when the action, random state and summary all match the record.
   */
  function replayDecision(input) {
    const decision = input.decision;
    const settings = decision && decision.searchParameters;
    if (!decision || !decision.model || !settings || !decision.random || !decision.summary) {
      return { status: "unavailable", reason: "This game didn't record enough about how the AI chose its move." };
    }
    if (!REPLAYABLE_PLAYERS.includes(decision.implementationId || decision.playerId)) {
      return { status: "unavailable", reason: "This move was chosen by a player that is no longer available." };
    }
    const position = loadPosition(input.before);
    const random = createRandom(decision.random.before);
    const rustDecision = (decision.implementationId || decision.playerId) === BestAi.id &&
      ["best-ai-implementation-6", "best-ai-implementation-7"].includes(decision.aiCodeVersion);
    if (rustDecision && !Rust) throw new Error("Replaying this Best AI decision requires the Rust player.");
    const replayOptions = Object.assign({}, decision.options, settings);
    if (rustDecision) {
      if (replayOptions.experimentalRootAll === undefined) {
        replayOptions.experimentalRootAll = decision.aiCodeVersion === "best-ai-implementation-7" &&
          settings.rootAll !== false;
      }
      replayOptions.experimentalRootWidth = settings.rootWidth;
      replayOptions.experimentalNodeLimit = settings.nodeLimit;
    }
    const run = runSearch(position, replayOptions, decision.model, random,
      rustDecision ? Rust : Search);
    const reproduced = !!run.action &&
      JSON.stringify(Feedback.toAction(run.action)) === JSON.stringify(input.played) &&
      random.getState() === decision.random.after &&
      JSON.stringify(run.summary) === JSON.stringify(decision.summary);
    if (!reproduced) {
      return { status: "not-reproduced", reason: "Repeating the decision gave a different result, so its steps can't be trusted." };
    }
    const result = {
      status: "reproduced",
      sampleSize: run.trace.rootMoves.length,
      legal: Shared.generateCandidates(position, position.turn, null, true).length,
      rootWidth: settings.rootWidth,
      reason: run.summary.reason,
      override: run.summary.selection.tacticalOverride,
      playedRank: findRank(position, run.trace.rootMoves, input.played),
      cause: null
    };
    if (input.alternative) {
      const candidate = describeCandidate(position, run, input.alternative, decision.model, settings);
      Object.assign(result, candidate, {
        cause: findCause(position, run, candidate, input.alternative, settings)
      });
    }
    return result;
  }

  /** Asks the current Best AI for a move in the same position, using fixed seeds. */
  function askCurrentAi(input) {
    if (!Rust) throw new Error("Current Best AI analysis requires the Rust player.");
    const position = loadPosition(input.before);
    const settings = BestAi.getSearchParameters();
    const played = Feedback.describePosition(Feedback.resultOf(position, input.played));
    const preferred = input.alternative
      ? Feedback.describePosition(Feedback.resultOf(position, input.alternative)) : null;
    const runs = CURRENT_AI_SEEDS.map(function (seed) {
      const run = runSearch(position, settings, input.model, createRandom(seed), Rust);
      const outcome = Feedback.describePosition(Feedback.resultOf(position, run.action));
      const choice = {
        action: Feedback.toAction(run.action),
        matches: outcome === preferred ? "preferred" : outcome === played ? "played" : "other"
      };
      if (input.alternative && run.trace.rootMoves.length) {
        Object.assign(choice, describeCandidate(position, run, input.alternative, input.model, settings));
      }
      return choice;
    });
    return { codeVersion: BestAi.codeVersion, rootWidth: settings.rootWidth, runs: runs };
  }

  // Wins and losses reported here are proven against every legal reply. "unknown" only means that
  // no threat was found among the replies tried, not that none exists.
  function checkTactics(position, action) {
    const result = Feedback.resultOf(position, action);
    if (result.result) return { result: result.winner === position.turn ? "wins" : "ends", reply: null };
    const reply = Shared.findImmediateWinningAction(result, result.turn);
    if (reply) return { result: "loses", reply: Feedback.toAction(reply) };
    if (Shared.hasUnavoidableImmediateWin(result, position.turn)) return { result: "forced-win", reply: null };
    const threat = Shared.analyzeForcingWinningAction(result, result.turn, THREAT_CANDIDATES);
    return {
      result: threat.status === "confirmed" ? "forced-loss" : threat.status === "none" ? "safe" : "unknown",
      reply: threat.attack ? Feedback.toAction(threat.attack) : null,
      checked: threat.checked, total: threat.total
    };
  }

  function sign(value) { return value > 0 ? 1 : value < 0 ? -1 : 0; }

  function judge(played, alternative) {
    const proven = { wins: 1, "forced-win": 1, loses: -1, "forced-loss": -1 };
    function verdict(difference, basis) {
      return { favors: difference > 0 ? "preferred" : difference < 0 ? "played" : "neither", basis: basis };
    }
    const playedProof = proven[played.tactics.result] || 0;
    const alternativeProof = proven[alternative.tactics.result] || 0;
    if (playedProof || alternativeProof) return verdict(alternativeProof - playedProof, "proven");

    // Only the widest search is trusted to call a win or loss, as it considers the most replies.
    const outcomes = [played, alternative].map(function (move) {
      const score = move.scores[move.scores.length - 1];
      return score !== null && Math.abs(score) > DECIDED_SCORE ? sign(score) : 0;
    });
    if (outcomes[0] || outcomes[1]) return verdict(outcomes[1] - outcomes[0], "search");

    const differences = alternative.scores.map(function (score, index) {
      return score === null || played.scores[index] === null ? 0 : score - played.scores[index];
    });
    const average = differences.reduce(function (total, value) { return total + value; }, 0) / differences.length;
    const agreed = differences.every(function (value) { return sign(value) === sign(differences[0]); });
    return verdict(agreed && Math.abs(average) >= CLEAR_DIFFERENCE ? average : 0, "evaluation");
  }

  /** Searches both moves with the current Best AI, giving each the same settings and node limits. */
  function compareMoves(input) {
    const position = loadPosition(input.before);
    const actions = [input.played, input.alternative];
    const moves = actions.map(function (action) {
      return { tactics: checkTactics(position, action), scores: [], nodes: 0, line: [] };
    });
    COMPARISON_SEARCHES.forEach(function (search) {
      Search.compareActions(position, position.turn, actions, Object.assign({}, BestAi.getSearchParameters(), search, {
        model: input.model, random: createRandom(1)
      })).forEach(function (compared, index) {
        const last = compared.depths[compared.depths.length - 1];
        moves[index].scores.push(last ? last.score : null);
        moves[index].nodes += compared.nodes;
        if (last) moves[index].line = last.line.map(Feedback.toAction);
      });
    });
    return {
      codeVersion: BestAi.codeVersion, searches: COMPARISON_SEARCHES,
      played: moves[0], alternative: moves[1], verdict: judge(moves[0], moves[1])
    };
  }

  return {
    askCurrentAi: askCurrentAi,
    checkTactics: checkTactics,
    compareMoves: compareMoves,
    judge: judge,
    replayDecision: replayDecision
  };
});
