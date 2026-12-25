(function (root) {
  "use strict";

  const Game = root.PunctGame || (typeof module !== "undefined" && module.exports
    ? require("./game.js")
    : null);
  const ComputerPlayers = root.PunctComputerPlayers || (typeof module !== "undefined" && module.exports
    ? require("./computer-players/index.js")
    : null);
  const MAX_PAIRS = 1000;
  const DEFAULT_MAX_PLIES = 200;
  const ENGINE_VERSION = "7";
  const SEQUENTIAL_ALPHA = 0.05;
  const SEQUENTIAL_LAMBDAS = [0.1, 0.2, 0.4, 0.8];
  if (!ComputerPlayers) throw new Error("Load computer-player modules before the tournament.");
  const PLAYERS = ComputerPlayers.PLAYERS;

  function createRandom(seed) {
    let value = seed >>> 0;
    function random() {
      value = (value + 0x6D2B79F5) >>> 0;
      let result = value;
      result = Math.imul(result ^ (result >>> 15), result | 1);
      result ^= result + Math.imul(result ^ (result >>> 7), result | 61);
      return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
    }
    random.getState = function () { return value; };
    return random;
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

  function createPairSeeds(seed, pairs) {
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
      throw new Error("The seed must be an integer from 0 to 4294967295.");
    }
    if (!Number.isInteger(pairs) || pairs < 1 || pairs > MAX_PAIRS) {
      throw new Error("Choose between 1 and " + MAX_PAIRS + " color-swapped pairs.");
    }
    const random = createRandom(seed);
    const seeds = [];
    const used = new Set();
    while (seeds.length < pairs) {
      const pairSeed = Math.floor(random() * 4294967296) >>> 0;
      if (used.has(pairSeed)) continue;
      used.add(pairSeed);
      seeds.push(pairSeed);
    }
    return seeds;
  }

  function scoreCompletedPair(matches, championId, challengerId) {
    if (!Array.isArray(matches) || matches.length !== 2) return null;
    const byColor = Object.create(null);
    matches.forEach(function (match) {
      if (!match || (match.championColor !== "white" && match.championColor !== "black")) {
        return;
      }
      byColor[match.championColor] = match;
    });
    if (!byColor.white || !byColor.black ||
        byColor.white.status !== "completed" ||
        byColor.black.status !== "completed") return null;

    let challengerPoints = 0;
    [byColor.white, byColor.black].forEach(function (match) {
      if (match.winnerId === challengerId) challengerPoints += 1;
      else if (match.winnerId === championId || match.winnerId === null ||
          match.winnerId === undefined) {
        if (match.winnerId === null || match.winnerId === undefined) challengerPoints += 0.5;
      } else {
        throw new Error("A completed comparison game has an unknown winner.");
      }
    });
    return challengerPoints / 2;
  }

  function logMixtureEvidence(total, count, nullMean, direction) {
    // Hoeffding's lemma makes each fixed-lambda term a valid supermartingale.
    const terms = SEQUENTIAL_LAMBDAS.map(function (lambda) {
      return lambda * direction * (total - count * nullMean) -
        count * lambda * lambda / 8;
    });
    const maximum = Math.max.apply(null, terms);
    return maximum + Math.log(terms.reduce(function (sum, term) {
      return sum + Math.exp(term - maximum);
    }, 0) / terms.length);
  }

  function findSequentialLowerBound(total, count, logThreshold) {
    if (logMixtureEvidence(total, count, 0, 1) < logThreshold) return 0;
    if (logMixtureEvidence(total, count, 1, 1) >= logThreshold) return 1;
    let low = 0;
    let high = 1;
    for (let iteration = 0; iteration < 52; iteration += 1) {
      const middle = (low + high) / 2;
      if (logMixtureEvidence(total, count, middle, 1) >= logThreshold) low = middle;
      else high = middle;
    }
    return low;
  }

  function findSequentialUpperBound(total, count, logThreshold) {
    if (logMixtureEvidence(total, count, 1, -1) < logThreshold) return 1;
    if (logMixtureEvidence(total, count, 0, -1) >= logThreshold) return 0;
    let low = 0;
    let high = 1;
    for (let iteration = 0; iteration < 52; iteration += 1) {
      const middle = (low + high) / 2;
      if (logMixtureEvidence(total, count, middle, -1) >= logThreshold) high = middle;
      else low = middle;
    }
    return high;
  }

  function analyzeSequentialScores(scores, options) {
    options = options || {};
    if (!Array.isArray(scores)) throw new Error("Sequential comparison scores must be an array.");
    scores.forEach(function (score) {
      if (!Number.isFinite(score) || score < 0 || score > 1) {
        throw new Error("Sequential pair scores must be between 0 and 1.");
      }
    });
    const excludedPairs = options.excludedPairs || 0;
    if (!Number.isInteger(excludedPairs) || excludedPairs < 0) {
      throw new Error("The excluded pair count must be a non-negative integer.");
    }

    const count = scores.length;
    const total = scores.reduce(function (sum, score) { return sum + score; }, 0);
    const averageScore = count ? total / count : null;
    const logThreshold = Math.log(2 / SEQUENTIAL_ALPHA);
    const challengerEvidence = count
      ? logMixtureEvidence(total, count, 0.5, 1)
      : -Infinity;
    const championEvidence = count
      ? logMixtureEvidence(total, count, 0.5, -1)
      : -Infinity;
    const challengerCrossed = challengerEvidence >= logThreshold;
    const championCrossed = championEvidence >= logThreshold;
    const lowerBound = count ? findSequentialLowerBound(total, count, logThreshold) : 0;
    const upperBound = count ? findSequentialUpperBound(total, count, logThreshold) : 1;
    let status = "monitoring";
    if (challengerCrossed && championCrossed) status = "conflicting-evidence";
    else if (challengerCrossed) status = "challenger-better";
    else if (championCrossed) status = "champion-better";
    else if (options.stopReason) status = "inconclusive";

    return {
      method: "bounded-pair-score-confidence-sequence-v1",
      alpha: SEQUENTIAL_ALPHA,
      confidenceLevel: 1 - SEQUENTIAL_ALPHA,
      completedPairs: count,
      examinedPairs: count + excludedPairs,
      excludedPairs: excludedPairs,
      challengerScore: averageScore,
      lowerBound: lowerBound,
      upperBound: upperBound,
      status: status,
      stopReason: options.stopReason || null
    };
  }

  function buildSequentialHistory(matches, championId, challengerId, examinedPairs) {
    if (!Array.isArray(matches)) throw new Error("Sequential comparison matches must be an array.");
    if (!Number.isInteger(examinedPairs) || examinedPairs < 0) {
      throw new Error("The examined pair count must be a non-negative integer.");
    }

    const matchesByPair = new Map();
    matches.forEach(function (match) {
      if (!Number.isInteger(match.pairIndex) || match.pairIndex < 0) return;
      if (!matchesByPair.has(match.pairIndex)) matchesByPair.set(match.pairIndex, []);
      matchesByPair.get(match.pairIndex).push(match);
    });

    const scores = [];
    let excludedPairs = 0;
    function makePoint() {
      const analysis = analyzeSequentialScores(scores, { excludedPairs: excludedPairs });
      return {
        examinedPairs: analysis.examinedPairs,
        completedPairs: analysis.completedPairs,
        challengerScore: analysis.challengerScore,
        lowerBound: analysis.lowerBound,
        upperBound: analysis.upperBound
      };
    }

    const history = [makePoint()];
    for (let pairIndex = 0; pairIndex < examinedPairs; pairIndex += 1) {
      const pairScore = scoreCompletedPair(
        matchesByPair.get(pairIndex) || [],
        championId,
        challengerId
      );
      if (pairScore === null) excludedPairs += 1;
      else scores.push(pairScore);
      history.push(makePoint());
    }
    return history;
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

  function decisionInputs(computer, options) {
    const implementationId = computer.implementationId ||
      ((computer.id === "connection-neural-best" || computer.id === "connection-neural-baseline")
        ? options.activePlayerId || "connection-neural-1" : computer.id);
    const neural = implementationId === "connection-neural-1" ||
      implementationId === "connection-neural-search-1";
    const best = !!computer.getSearchParameters;
    const model = options.model || (best ? PLAYERS[implementationId].getModel()
      : neural ? PLAYERS["connection-neural-1"].getDefaultModel() : null);
    let searchParameters = null;
    if (best) {
      searchParameters = computer.getSearchParameters(options);
    } else if (implementationId === "connection-neural-search-1") {
      searchParameters = {
        rootWidth: options.rootWidth === undefined ? 4 : options.rootWidth,
        searchWidth: options.searchWidth === undefined ? 2 : options.searchWidth,
        searchDepth: options.searchDepth === undefined ? 3 : options.searchDepth,
        nodeLimit: options.nodeLimit === undefined ? 24 : options.nodeLimit,
        timeBudgetMs: options.timeBudgetMs === undefined ? 1500 : options.timeBudgetMs,
        nodeBudgetOnly: !!options.nodeBudgetOnly,
        checkImmediateWins: !!options.checkImmediateWins,
        checkImmediateDefenses: !!options.checkImmediateDefenses,
        checkForcingThreats: !!options.checkForcingThreats
      };
    } else if (neural) {
      searchParameters = {};
    } else if (computer.getEffectiveOptions) {
      searchParameters = computer.getEffectiveOptions(options);
    }
    const suppliedOptions = Object.assign({}, options);
    delete suppliedOptions.random;
    delete suppliedOptions.onDecision;
    delete suppliedOptions.model;
    return {
      implementationId: implementationId,
      model: model ? JSON.parse(JSON.stringify(model)) : null,
      searchParameters: searchParameters,
      options: JSON.parse(JSON.stringify(suppliedOptions))
    };
  }

  async function playMatch(
    championId,
    challengerId,
    championColor,
    seed,
    maxPlies,
    isCancelled,
    championOptions,
    challengerOptions,
    onMove,
    savedGame,
    reportGameStates
  ) {
    const players = championColor === "white"
      ? { white: PLAYERS[championId], black: PLAYERS[challengerId] }
      : { white: PLAYERS[challengerId], black: PLAYERS[championId] };
    const playerOptions = championColor === "white"
      ? { white: championOptions, black: challengerOptions }
      : { white: challengerOptions, black: championOptions };
    const snapshot = savedGame && savedGame.gameState;
    if (savedGame && (!snapshot || !snapshot.random ||
        !Number.isFinite(savedGame.elapsedMs) || savedGame.elapsedMs < 0 ||
        !Array.isArray(savedGame.plyDurationsMs) ||
        savedGame.plyDurationsMs.some(function (duration) { return !Number.isFinite(duration) || duration < 0; }))) {
      throw new Error("Saved tuning game has an invalid state or timing.");
    }
    const state = snapshot ? Game.loadGameState(snapshot) : Game.createInitialState();
    if (savedGame && (state.moveCount > maxPlies || savedGame.plyDurationsMs.length !== state.moveCount)) {
      throw new Error("Saved tuning game has inconsistent move timing.");
    }
    if (savedGame && savedGame.decisions !== undefined &&
        (!Array.isArray(savedGame.decisions) || savedGame.decisions.length !== state.moveCount ||
         savedGame.decisions.some(function (decision) {
           return decision !== null && (typeof decision !== "object" || Array.isArray(decision));
         }))) {
      throw new Error("Saved tuning game has inconsistent decision provenance.");
    }
    const random = createRandom(snapshot ? snapshot.random.state : seed);
    const startedAt = Date.now() - (savedGame ? savedGame.elapsedMs : 0);
    const actions = [];
    if (snapshot) {
      const replay = Game.createInitialState();
      snapshot.actions.forEach(function (action, index) {
        const record = makeActionRecord(replay, action, replay.turn);
        if (savedGame.decisions && savedGame.decisions[index]) record.decision = savedGame.decisions[index];
        actions.push(record);
        const applied = Game.applyAction(replay, action, replay.turn);
        if (!applied.valid) throw new Error("Saved tuning game contains an invalid move: " + applied.reason);
      });
    }
    const plyDurationsMs = savedGame ? savedGame.plyDurationsMs.slice() : [];
    let cancellationRequested = false;

    while (!state.result && state.moveCount < maxPlies) {
      if (isCancelled()) {
        cancellationRequested = true;
        break;
      }
      const player = state.turn;
      const plyStartedAt = performance.now();
      const chooseOptions = Object.assign({}, playerOptions[player], { random: random });
      const inputs = decisionInputs(players[player], chooseOptions);
      if (inputs.model) chooseOptions.model = inputs.model;
      const before = random.getState();
      let summary = null;
      const originalOnDecision = chooseOptions.onDecision;
      chooseOptions.onDecision = function (value) {
        summary = value;
        if (originalOnDecision) originalOnDecision(value);
      };
      const thinkingStartedAt = performance.now();
      const action = players[player].chooseAction(state, player, chooseOptions);
      const thinkingTimeMs = performance.now() - thinkingStartedAt;
      if (!action) throw new Error(players[player].name + " found no legal move.");
      const actionRecord = makeActionRecord(state, action, player);
      const applied = Game.applyAction(state, action, player);
      if (!applied.valid) throw new Error("Tournament player produced an illegal move: " + applied.reason);
      actionRecord.decision = {
        schemaVersion: 1, playerId: players[player].id, implementationId: inputs.implementationId,
        player: player, engineVersion: ENGINE_VERSION, aiCodeVersion: players[player].codeVersion || null,
        model: inputs.model, options: inputs.options, searchParameters: inputs.searchParameters,
        thinkingTimeMs: thinkingTimeMs,
        random: { algorithm: "mulberry32", before: before, after: random.getState() },
        summary: summary
      };
      actions.push(actionRecord);
      plyDurationsMs.push(performance.now() - plyStartedAt);
      onMove(state.moveCount, reportGameStates ? Game.createGameState(actions, random.getState()) : null,
        reportGameStates ? {
          elapsedMs: Date.now() - startedAt, plyDurationsMs: plyDurationsMs.slice(),
          decisions: actions.map(function (entry) { return entry.decision || null; })
        } : null);
      await new Promise(function (resolve) { setTimeout(resolve, 0); });
    }

    const outcome = state.result ? Game.getOutcome(state) : null;
    const winnerId = outcome && outcome.winner ? players[outcome.winner].id : null;
    const match = {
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
    if (reportGameStates) match.gameState = Game.createGameState(actions, random.getState());
    return match;
  }

  async function run(options) {
    options = options || {};
    const championId = options.championId || "connection-neural-1";
    const challengerId = options.challengerId || "connection-neural-search-1";
    const pairs = options.pairs === undefined ? 1 : options.pairs;
    const seed = options.seed === undefined ? 1 : options.seed;
    const maxPlies = options.maxPlies === undefined ? DEFAULT_MAX_PLIES : options.maxPlies;
    const isCancelled = options.isCancelled || function () { return false; };
    const onMatch = options.onMatch || function () {};
    const onGameStart = options.onGameStart || function () {};
    const onMove = options.onMove || function () {};
    const inProgressGames = options.inProgressGames || [];
    const championOptions = options.championOptions || {};
    const challengerOptions = options.challengerOptions || {};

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
    if (options.gameIndex !== undefined && options.gameIndex !== 0 && options.gameIndex !== 1) {
      throw new Error("The game index must be 0 or 1.");
    }

    const startedAt = new Date().toISOString();
    const savedMatches = options.completedMatches || [];
    const matches = savedMatches.map(function (entry) { return entry.match; });
    const completedGames = new Set(savedMatches.map(function (entry) {
      return entry.pairIndex * 2 + entry.gameIndex;
    }));
    for (let pairIndex = 0; pairIndex < pairs; pairIndex += 1) {
      const pairSeed = (seed + pairIndex) >>> 0;
      const colors = ["white", "black"];
      for (let colorIndex = 0; colorIndex < colors.length; colorIndex += 1) {
        if (isCancelled()) break;
        if (options.gameIndex !== undefined && options.gameIndex !== colorIndex) continue;
        if (completedGames.has(pairIndex * 2 + colorIndex)) continue;
        const savedGame = inProgressGames.find(function (entry) {
          return entry.pairIndex === pairIndex && entry.gameIndex === colorIndex;
        });
        onGameStart(Date.now(), pairs * 2, pairIndex, colorIndex);
        const match = await playMatch(
          championId,
          challengerId,
          colors[colorIndex],
          pairSeed,
          maxPlies,
          isCancelled,
          championOptions,
          challengerOptions,
          function (moves, gameState, timing) { onMove(moves, pairIndex, colorIndex, gameState, timing); },
          savedGame,
          options.reportGameStates
        );
        matches.push(match);
        onMatch(match, matches.length, pairs * 2, pairIndex, colorIndex);
        if (match.interruptedReason === "cancelled") break;
      }
      if (isCancelled()) break;
    }

    return {
      schemaVersion: 1,
      engineVersion: ENGINE_VERSION,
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
    ENGINE_VERSION: ENGINE_VERSION,
    MAX_PAIRS: MAX_PAIRS,
    DEFAULT_MAX_PLIES: DEFAULT_MAX_PLIES,
    createRandom: createRandom,
    createPairSeeds: createPairSeeds,
    getWinMethod: getWinMethod,
    analyzeComparison: analyzeComparison,
    scoreCompletedPair: scoreCompletedPair,
    analyzeSequentialScores: analyzeSequentialScores,
    buildSequentialHistory: buildSequentialHistory,
    summarize: summarize,
    run: run
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.PunctTournament = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
