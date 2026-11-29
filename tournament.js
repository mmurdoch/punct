(function (root) {
  "use strict";

  const Game = root.PunctGame;
  const MAX_PAIRS = 1000;
  const DEFAULT_MAX_PLIES = 200;
  const PLAYERS = {
    "connection-heuristic-1": {
      id: "connection-heuristic-1",
      name: Game.AI_STRATEGIES["connection-heuristic-1"].name,
      strategy: "connection-heuristic-1"
    },
    "connection-heuristic-2-defense": {
      id: "connection-heuristic-2-defense",
      name: Game.AI_STRATEGIES["connection-heuristic-2-defense"].name,
      strategy: "connection-heuristic-2-defense"
    }
  };

  function createRandom(seed) {
    let value = seed >>> 0;
    return function () {
      value = (value + 0x6D2B79F5) >>> 0;
      let result = value;
      result = Math.imul(result ^ (result >>> 15), result | 1);
      result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
      return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
    };
  }

  function summarize(matches, championId, challengerId) {
    const summary = {
      championWins: 0,
      challengerWins: 0,
      draws: 0,
      interrupted: 0,
      championWhiteWins: 0,
      championBlackWins: 0,
      challengerWhiteWins: 0,
      challengerBlackWins: 0,
      totalDurationMs: 0,
      averageDurationMs: 0,
      medianPlyDurationMs: null
    };
    const plyDurations = [];
    matches.forEach(function (match) {
      summary.totalDurationMs += match.durationMs || 0;
      if (Array.isArray(match.plyDurationsMs)) {
        match.plyDurationsMs.forEach(function (duration) {
          if (Number.isFinite(duration) && duration >= 0) plyDurations.push(duration);
        });
      }
      if (match.status !== "completed") {
        summary.interrupted += 1;
      } else if (match.winnerId === championId) {
        summary.championWins += 1;
        if (match.championColor === "white") summary.championWhiteWins += 1;
        else summary.championBlackWins += 1;
      } else if (match.winnerId === challengerId) {
        summary.challengerWins += 1;
        if (match.championColor === "white") summary.challengerBlackWins += 1;
        else summary.challengerWhiteWins += 1;
      } else {
        summary.draws += 1;
      }
    });
    if (matches.length) summary.averageDurationMs = summary.totalDurationMs / matches.length;
    if (plyDurations.length) {
      plyDurations.sort(function (first, second) {
        return first - second;
      });
      const middle = Math.floor(plyDurations.length / 2);
      summary.medianPlyDurationMs = plyDurations.length % 2
        ? plyDurations[middle]
        : (plyDurations[middle - 1] + plyDurations[middle]) / 2;
    }
    return summary;
  }

  function binomialProbabilities(trials, probability) {
    const probabilities = new Array(trials + 1);
    probabilities[0] = Math.pow(1 - probability, trials);
    for (let successes = 1; successes <= trials; successes += 1) {
      probabilities[successes] = probabilities[successes - 1] *
        (trials - successes + 1) / successes * probability / (1 - probability);
    }
    return probabilities;
  }

  function signTestPValue(successes, trials) {
    if (!trials) return null;
    const probabilities = binomialProbabilities(trials, 0.5);
    let lowerTail = 0;
    let upperTail = 0;
    for (let index = 0; index <= successes; index += 1) {
      lowerTail += probabilities[index];
    }
    for (let index = successes; index <= trials; index += 1) {
      upperTail += probabilities[index];
    }
    return Math.min(1, 2 * Math.min(lowerTail, upperTail));
  }

  function signTestPower(trials, alternativeProbability) {
    const nullProbabilities = binomialProbabilities(trials, 0.5);
    const alternativeProbabilities = binomialProbabilities(trials, alternativeProbability);
    const lowerTails = new Array(trials + 1);
    const upperTails = new Array(trials + 1);
    let cumulative = 0;
    for (let index = 0; index <= trials; index += 1) {
      cumulative += nullProbabilities[index];
      lowerTails[index] = cumulative;
    }
    cumulative = 0;
    for (let index = trials; index >= 0; index -= 1) {
      cumulative += nullProbabilities[index];
      upperTails[index] = cumulative;
    }
    let power = 0;
    for (let successes = 0; successes <= trials; successes += 1) {
      const pValue = Math.min(1, 2 * Math.min(
        lowerTails[successes],
        upperTails[successes]
      ));
      if (pValue <= 0.05) power += alternativeProbabilities[successes];
    }
    return power;
  }

  let requiredDecisivePairs = null;
  function getRequiredDecisivePairs() {
    if (requiredDecisivePairs !== null) return requiredDecisivePairs;
    for (let pairs = 1; pairs <= 2000; pairs += 1) {
      if (signTestPower(pairs, 0.6) >= 0.8) {
        requiredDecisivePairs = pairs;
        return requiredDecisivePairs;
      }
    }
    throw new Error("Could not calculate the comparison sample size.");
  }

  function analyzeComparison(matches, championId, challengerId) {
    const pairs = new Map();
    matches.forEach(function (match, index) {
      const pairIndex = match.pairIndex === undefined
        ? Math.floor(index / 2)
        : match.pairIndex;
      if (!pairs.has(pairIndex)) pairs.set(pairIndex, []);
      pairs.get(pairIndex).push(match);
    });

    let challengerFavoredPairs = 0;
    let championFavoredPairs = 0;
    let tiedPairs = 0;
    let challengerPoints = 0;
    let completedPairs = 0;
    pairs.forEach(function (pairMatches) {
      if (pairMatches.length !== 2) return;
      const byColor = Object.create(null);
      pairMatches.forEach(function (match) {
        byColor[match.championColor] = match;
      });
      if (!byColor.white || !byColor.black ||
          byColor.white.status !== "completed" ||
          byColor.black.status !== "completed") return;

      let pairPoints = 0;
      let validPair = true;
      for (const color of ["white", "black"]) {
        const winnerId = byColor[color].winnerId;
        if (winnerId === challengerId) pairPoints += 1;
        else if (winnerId === championId) continue;
        else if (winnerId === null || winnerId === undefined) pairPoints += 0.5;
        else validPair = false;
      }
      if (!validPair) return;
      const score = pairPoints / 2;
      challengerPoints += score;
      completedPairs += 1;
      if (score > 0.5) challengerFavoredPairs += 1;
      else if (score < 0.5) championFavoredPairs += 1;
      else tiedPairs += 1;
    });

    const decisivePairs = challengerFavoredPairs + championFavoredPairs;
    const pValue = signTestPValue(challengerFavoredPairs, decisivePairs);
    let status = "inconclusive";
    if (pValue !== null && pValue <= 0.05) {
      status = challengerFavoredPairs > championFavoredPairs
        ? "challenger-better"
        : "champion-better";
    }
    const estimatedDecisiveRate = (decisivePairs + 0.5) / (completedPairs + 1);
    const targetDecisivePairs = getRequiredDecisivePairs();
    const recommendedTotalPairs = Math.ceil(
      targetDecisivePairs / estimatedDecisiveRate
    );

    return {
      status: status,
      completedPairs: completedPairs,
      excludedPairs: pairs.size - completedPairs,
      challengerFavoredPairs: challengerFavoredPairs,
      championFavoredPairs: championFavoredPairs,
      tiedPairs: tiedPairs,
      decisivePairs: decisivePairs,
      challengerScore: completedPairs ? challengerPoints / completedPairs : null,
      pValue: pValue,
      targetDecisivePairs: targetDecisivePairs,
      estimatedDecisiveRate: estimatedDecisiveRate,
      recommendedTotalPairs: recommendedTotalPairs,
      additionalPairs: Math.max(0, recommendedTotalPairs - completedPairs)
    };
  }

  function makeActionRecord(state, action, player) {
    const validation = Game.validateAction(state, action, player);
    if (!validation.valid) throw new Error("Tournament player produced an illegal move: " + validation.reason);
    const existingPiece = state.pieces[action.pieceId];
    const definition = existingPiece || Game.getDefinition(action.pieceId);
    return {
      ply: state.moveCount + 1,
      player: player,
      controller: "computer",
      type: action.type,
      pieceId: action.pieceId,
      piece: {
        shape: definition.shape,
        punctIndex: definition.punctIndex,
        bridgeIndex: definition.bridgeIndex
      },
      from: existingPiece ? {
        anchor: { q: existingPiece.anchor.q, r: existingPiece.anchor.r },
        orientation: existingPiece.orientation,
        level: existingPiece.level
      } : null,
      to: {
        anchor: { q: action.anchor.q, r: action.anchor.r },
        orientation: action.orientation,
        level: validation.level
      }
    };
  }

  function getWinMethod(outcome) {
    if (!outcome) return "unfinished";
    if (!outcome.winner) return "draw";
    return outcome.score ? "central-control" : "connection";
  }

  async function playMatch(championId, challengerId, championColor, seed, maxPlies, isCancelled) {
    const players = championColor === "white"
      ? { white: PLAYERS[championId], black: PLAYERS[challengerId] }
      : { white: PLAYERS[challengerId], black: PLAYERS[championId] };
    const random = createRandom(seed);
    const state = Game.createInitialState();
    const startedAt = Date.now();
    const actions = [];
    const plyDurationsMs = [];
    let cancellationRequested = false;

    while (!state.result && state.moveCount < maxPlies) {
      if (isCancelled()) {
        cancellationRequested = true;
        break;
      }
      const player = state.turn;
      const plyStartedAt = performance.now();
      const action = Game.chooseComputerAction(state, player, {
        strategy: players[player].strategy,
        random: random
      });
      if (!action) throw new Error(players[player].name + " found no legal move.");
      const actionRecord = makeActionRecord(state, action, player);
      const applied = Game.applyAction(state, action, player);
      if (!applied.valid) throw new Error("Tournament player produced an illegal move: " + applied.reason);
      actions.push(actionRecord);
      plyDurationsMs.push(performance.now() - plyStartedAt);
      if (state.moveCount % 4 === 0) {
        await new Promise(function (resolve) { setTimeout(resolve, 0); });
      }
    }

    const outcome = state.result ? Game.getOutcome(state) : null;
    const winnerId = outcome && outcome.winner ? players[outcome.winner].id : null;
    return {
      seed: seed,
      championColor: championColor,
      startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date().toISOString(),
      status: outcome ? "completed" : "interrupted",
      interruptedReason: outcome ? null : cancellationRequested || isCancelled() ? "cancelled" : "ply-limit",
      plies: state.moveCount,
      plyDurationsMs: plyDurationsMs,
      durationMs: Date.now() - startedAt,
      winnerId: winnerId,
      winnerColor: outcome ? outcome.winner : null,
      winMethod: getWinMethod(outcome),
      result: outcome ? outcome.result : null,
      score: outcome ? outcome.score : null,
      actions: actions
    };
  }

  async function run(options) {
    options = options || {};
    const championId = options.championId || "connection-heuristic-1";
    const challengerId = options.challengerId || "connection-heuristic-2-defense";
    const pairs = options.pairs === undefined ? 1 : options.pairs;
    const seed = options.seed === undefined ? 1 : options.seed;
    const maxPlies = options.maxPlies === undefined ? DEFAULT_MAX_PLIES : options.maxPlies;
    const isCancelled = options.isCancelled || function () { return false; };
    const onMatch = options.onMatch || function () {};

    if (!PLAYERS[championId] || !PLAYERS[challengerId]) {
      throw new Error("Choose registered champion and challenger players.");
    }
    if (championId === challengerId) throw new Error("Champion and challenger must be different players.");
    if (!Number.isInteger(pairs) || pairs < 1 || pairs > MAX_PAIRS) {
      throw new Error("Choose between 1 and " + MAX_PAIRS + " color-swapped pairs.");
    }
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
      throw new Error("The seed must be an integer from 0 to 4294967295.");
    }
    if (!Number.isInteger(maxPlies) || maxPlies < 1 || maxPlies > DEFAULT_MAX_PLIES) {
      throw new Error("The move limit must be between 1 and " + DEFAULT_MAX_PLIES + ".");
    }

    const startedAt = new Date().toISOString();
    const matches = [];
    for (let pairIndex = 0; pairIndex < pairs; pairIndex += 1) {
      const pairSeed = (seed + pairIndex) >>> 0;
      const colors = ["white", "black"];
      for (let colorIndex = 0; colorIndex < colors.length; colorIndex += 1) {
        if (isCancelled()) break;
        const match = await playMatch(
          championId,
          challengerId,
          colors[colorIndex],
          pairSeed,
          maxPlies,
          isCancelled
        );
        matches.push(match);
        onMatch(match, matches.length, pairs * 2);
        if (match.interruptedReason === "cancelled") break;
      }
      if (isCancelled()) break;
    }

    return {
      schemaVersion: 1,
      engineVersion: "2",
      startedAt: startedAt,
      finishedAt: new Date().toISOString(),
      seed: seed,
      maxPlies: maxPlies,
      pairs: pairs,
      championId: championId,
      challengerId: challengerId,
      cancelled: isCancelled(),
      matches: matches,
      summary: summarize(matches, championId, challengerId)
    };
  }

  const api = {
    PLAYERS: PLAYERS,
    MAX_PAIRS: MAX_PAIRS,
    DEFAULT_MAX_PLIES: DEFAULT_MAX_PLIES,
    createRandom: createRandom,
    getWinMethod: getWinMethod,
    analyzeComparison: analyzeComparison,
    summarize: summarize,
    run: run
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.PunctTournament = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
