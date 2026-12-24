"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Worker } = require("node:worker_threads");
const Tournament = require("./tournament.js");
const NeuralPlayer = require("./computer-players/neural.js");

const DEFAULT_WEIGHTS = {
  "connection-heuristic-1": {
    opponentWeight: 1,
    centralSpaceWeight: 0.08,
    ownConnectionWeight: 1,
    mobilityWeight: 0,
    stackingWeight: 0
  },
  "connection-heuristic-2-defense": {
    opponentWeight: 1.25,
    centralSpaceWeight: 0.25,
    ownConnectionWeight: 1,
    mobilityWeight: 0,
    stackingWeight: 0
  }
};
const MAX_TRIALS = 100;
const MAX_PAIRS = 50;
const MAX_WORKERS = 50;
const DEFAULT_WORKERS = 10;
const NEURAL_PLAYER_ID = "connection-neural-1";
const GAME_PLAYER_ID = "connection-neural-normalized-search-4-6-1000";
const NEURAL_INPUT_NAMES = NeuralPlayer.getInputNames();

function parseInteger(value, name, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(name + " must be an integer from " + minimum + " to " + maximum + ".");
  }
  return parsed;
}

function parseArgs(args) {
  const options = {
    playerId: "connection-heuristic-1",
    trials: 8,
    pairs: 2,
    workerCount: DEFAULT_WORKERS,
    seed: 1,
    maxPlies: Tournament.DEFAULT_MAX_PLIES,
    output: null
  };
  const limits = {
    "--trials": ["trials", 1, MAX_TRIALS],
    "--pairs": ["pairs", 1, MAX_PAIRS],
    "--workers": ["workerCount", 1, MAX_WORKERS],
    "--seed": ["seed", 0, 4294967295],
    "--max-plies": ["maxPlies", 1, Tournament.DEFAULT_MAX_PLIES]
  };
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index];
    if (name === "--player") {
      if (!args[index + 1]) throw new Error("--player requires a player id.");
      options.playerId = args[index + 1];
      index += 1;
    } else if (name === "--output") {
      if (!args[index + 1]) throw new Error("--output requires a file path.");
      options.output = args[index + 1];
      index += 1;
    } else if (limits[name]) {
      if (!args[index + 1]) throw new Error(name + " requires a value.");
      const limit = limits[name];
      options[limit[0]] = parseInteger(args[index + 1], name, limit[1], limit[2]);
      index += 1;
    } else {
      throw new Error("Unknown option: " + name);
    }
  }
  return options;
}

function normalizeOptions(options) {
  options = options || {};
  const playerId = options.playerId || "connection-heuristic-1";
  if (playerId !== NEURAL_PLAYER_ID && playerId !== GAME_PLAYER_ID &&
      !Object.prototype.hasOwnProperty.call(DEFAULT_WEIGHTS, playerId)) {
    throw new Error("Choose a connection heuristic or the neural evaluator or Best AI to tune.");
  }
  const trials = options.trials === undefined ? 8 : options.trials;
  const pairs = options.pairs === undefined ? 2 : options.pairs;
  const workerCount = options.workerCount === undefined
    ? DEFAULT_WORKERS
    : options.workerCount;
  const seed = options.seed === undefined ? 1 : options.seed;
  const maxPlies = options.maxPlies === undefined
    ? Tournament.DEFAULT_MAX_PLIES
    : options.maxPlies;
  if (trials === null && playerId !== NEURAL_PLAYER_ID && playerId !== GAME_PLAYER_ID) {
    throw new Error("Continuous tuning is only available for the neural evaluator or Best AI.");
  }
  if (trials !== null &&
      (!Number.isInteger(trials) || trials < 1 || trials > MAX_TRIALS)) {
    throw new Error("trials must be an integer from 1 to " + MAX_TRIALS + ".");
  }
  if (!Number.isInteger(pairs) || pairs < 1 || pairs > MAX_PAIRS) {
    throw new Error("pairs must be an integer from 1 to " + MAX_PAIRS + ".");
  }
  if (!Number.isInteger(workerCount) || workerCount < 1 || workerCount > MAX_WORKERS) {
    throw new Error("workerCount must be an integer from 1 to " + MAX_WORKERS + ".");
  }
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
    throw new Error("seed must be an integer from 0 to 4294967295.");
  }
  if (!Number.isInteger(maxPlies) || maxPlies < 1 ||
      maxPlies > Tournament.DEFAULT_MAX_PLIES) {
    throw new Error("maxPlies must be an integer from 1 to " +
      Tournament.DEFAULT_MAX_PLIES + ".");
  }
  return {
    playerId: playerId,
    trials: trials,
    pairs: pairs,
    workerCount: workerCount,
    seed: seed,
    maxPlies: maxPlies
  };
}

function createCandidates(trials, seed, baselineWeights) {
  baselineWeights = baselineWeights || DEFAULT_WEIGHTS["connection-heuristic-1"];
  const random = Tournament.createRandom((seed ^ 0x9E3779B9) >>> 0);
  const candidates = [Object.assign({}, baselineWeights)];
  const seen = Object.create(null);
  seen[
    baselineWeights.opponentWeight + ":" +
    baselineWeights.centralSpaceWeight + ":" +
    baselineWeights.ownConnectionWeight
  ] = true;
  while (candidates.length < trials) {
    const candidate = {
      opponentWeight: random() * 3,
      centralSpaceWeight: random(),
      ownConnectionWeight: random() * 3,
      mobilityWeight: baselineWeights.mobilityWeight,
      stackingWeight: baselineWeights.stackingWeight
    };
    const key = candidate.opponentWeight.toFixed(8) + ":" +
      candidate.centralSpaceWeight.toFixed(8) + ":" +
      candidate.ownConnectionWeight.toFixed(8);
    if (seen[key]) continue;
    seen[key] = true;
    candidates.push(candidate);
  }
  return candidates;
}

function changedWeights(candidate, baseline) {
  return Object.keys(candidate).filter(function (name) {
    return candidate[name] !== baseline[name];
  }).map(function (name) {
    return {
      name: name,
      before: baseline[name],
      after: candidate[name]
    };
  });
}

function copyModel(model) {
  const copy = {
    hiddenWeights: model.hiddenWeights.map(function (weights) { return weights.slice(); }),
    hiddenBiases: model.hiddenBiases.slice(),
    outputWeights: model.outputWeights.slice(),
    outputBias: model.outputBias
  };
  if (model.extraHiddenLayers) {
    copy.extraHiddenLayers = model.extraHiddenLayers.map(function (layer) {
      return {
        weights: layer.weights.map(function (weights) { return weights.slice(); }),
        biases: layer.biases.slice()
      };
    });
  }
  return copy;
}

function createNeuralCandidates(trials, seed, baselineModel) {
  baselineModel = NeuralPlayer.validateModel(baselineModel || NeuralPlayer.createInitialModel());
  const generator = createNeuralCandidateGenerator(seed);
  const candidates = [];
  while (candidates.length < trials) {
    candidates.push(generator.next(baselineModel));
  }
  return candidates;
}

function createNeuralCandidateGenerator(seed, draws) {
  const random = Tournament.createRandom((seed ^ 0x85EBCA6B) >>> 0);
  let drawCount = 0;
  while (drawCount < (draws || 0)) {
    random();
    drawCount += 1;
  }
  function nextRandom() {
    drawCount += 1;
    return random();
  }
  return {
    getDrawCount: function () { return drawCount; },
    next: function (baselineModel) {
      const model = copyModel(baselineModel);
      const availableLocations = [];
      model.hiddenWeights.forEach(function (weights, unit) {
        weights.forEach(function (_, index) {
          availableLocations.push({
            values: weights,
            index: index,
            name: "hiddenWeights[" + unit + "][" + index + "] (" +
              NEURAL_INPUT_NAMES[index] + ")"
          });
        });
        availableLocations.push({
          values: model.hiddenBiases, index: unit, name: "hiddenBiases[" + unit + "]"
        });
        if (!model.extraHiddenLayers || model.extraHiddenLayers.length === 0) {
          availableLocations.push({
            values: model.outputWeights, index: unit, name: "outputWeights[" + unit + "]"
          });
        }
      });
      (model.extraHiddenLayers || []).forEach(function (layer, layerIndex) {
        layer.weights.forEach(function (weights, unit) {
          weights.forEach(function (_, index) {
            availableLocations.push({
              values: weights, index: index,
              name: "extraHiddenLayers[" + layerIndex + "].weights[" + unit + "][" + index + "]"
            });
          });
          availableLocations.push({
            values: layer.biases, index: unit,
            name: "extraHiddenLayers[" + layerIndex + "].biases[" + unit + "]"
          });
        });
      });
      if (model.extraHiddenLayers && model.extraHiddenLayers.length) {
        model.outputWeights.forEach(function (_, unit) {
          availableLocations.push({
            values: model.outputWeights, index: unit, name: "outputWeights[" + unit + "]"
          });
        });
      }
      const mutationCount = Math.min(6, availableLocations.length);
      const candidateChanges = [];
      for (let mutation = 0; mutation < mutationCount; mutation += 1) {
        const location = availableLocations.splice(
          Math.floor(nextRandom() * availableLocations.length),
          1
        )[0];
        const values = location.values;
        const index = location.index;
        const originalValue = values[index];
        const scale = Math.max(0.1, Math.abs(originalValue) * 0.25);
        const offset = nextRandom() * 2 - 1;
        const changedValue = originalValue + offset * scale;
        values[index] = changedValue === originalValue
          ? originalValue + (offset < 0 ? -scale : scale)
          : changedValue;
        candidateChanges.push({
          name: location.name,
          before: originalValue,
          after: values[index]
        });
      }
      return {
        model: model,
        mutations: mutationCount,
        changedParameters: candidateChanges
      };
    }
  };
}

function scoreMatches(matches, challengerId) {
  const score = {
    wins: 0,
    draws: 0,
    losses: 0,
    winsAsWhite: 0,
    winsAsBlack: 0,
    drawsAsWhite: 0,
    drawsAsBlack: 0,
    lossesAsWhite: 0,
    lossesAsBlack: 0,
    unfinished: 0,
    points: 0,
    games: 0,
    value: 0
  };
  matches.forEach(function (match) {
    const challengerColor = match.championColor === "white"
      ? "black"
      : match.championColor === "black" ? "white" : null;
    score.games += 1;
    if (match.status !== "completed") {
      score.unfinished += 1;
      score.draws += 1;
      if (challengerColor === "white") score.drawsAsWhite += 1;
      else if (challengerColor === "black") score.drawsAsBlack += 1;
      score.points += 0.5;
      return;
    }
    if (match.winnerId === challengerId) {
      score.wins += 1;
      if (challengerColor === "white") score.winsAsWhite += 1;
      else if (challengerColor === "black") score.winsAsBlack += 1;
      score.points += 1;
    } else if (match.winnerId) {
      score.losses += 1;
      if (challengerColor === "white") score.lossesAsWhite += 1;
      else if (challengerColor === "black") score.lossesAsBlack += 1;
    } else {
      score.draws += 1;
      if (challengerColor === "white") score.drawsAsWhite += 1;
      else if (challengerColor === "black") score.drawsAsBlack += 1;
      score.points += 0.5;
    }
  });
  if (!score.games) throw new Error("No tuning games were available to score.");
  score.value = score.points / score.games;
  return score;
}

function candidateHasLostTooManyGames(matches, challengerId, totalGames) {
  if (!Array.isArray(matches) || !Number.isInteger(totalGames) || totalGames < 1) {
    return false;
  }
  let losses = 0;
  matches.forEach(function (match) {
    if (match.winnerId && match.winnerId !== challengerId) losses += 1;
  });
  return losses >= totalGames / 2;
}

function runParallelTournament(options, workerCount) {
  return new Promise(function (resolve, reject) {
    const matchesByPair = new Array(options.pairs);
    const savedMatches = options.completedMatches || [];
    savedMatches.forEach(function (entry) {
      if (!matchesByPair[entry.pairIndex]) matchesByPair[entry.pairIndex] = [];
      matchesByPair[entry.pairIndex][entry.gameIndex] = entry.match;
    });
    const workers = new Map();
    const concurrency = Math.min(workerCount, options.pairs);
    let nextPairIndex = 0;
    let completedGames = savedMatches.length;
    let settled = false;
    let cancellationTimer = null;

    function collectMatches() {
      const matches = [];
      matchesByPair.forEach(function (pairMatches) {
        if (pairMatches) pairMatches.forEach(function (match) {
          if (match) matches.push(match);
        });
      });
      return matches;
    }

    function clearCancellationTimer() {
      if (cancellationTimer !== null) {
        clearInterval(cancellationTimer);
        cancellationTimer = null;
      }
    }

    function finishIfDone() {
      if (settled || workers.size > 0) return;
      const cancelled = options.isCancelled();
      if (!cancelled && nextPairIndex < options.pairs) return;
      settled = true;
      clearCancellationTimer();
      resolve({
        cancelled: cancelled || nextPairIndex < options.pairs,
        matches: collectMatches()
      });
    }

    function cancelActiveWorkers() {
      if (!options.isCancelled()) return false;
      workers.forEach(function (entry) {
        if (entry.cancelRequested) return;
        entry.cancelRequested = true;
        entry.worker.postMessage({ type: "cancel" });
      });
      finishIfDone();
      return true;
    }

    function fail(error) {
      if (settled) return;
      settled = true;
      clearCancellationTimer();
      const terminationResults = [];
      workers.forEach(function (entry) {
        terminationResults.push(entry.worker.terminate());
      });
      workers.clear();
      Promise.all(terminationResults).then(function () {
        reject(error);
      }, function (terminationError) {
        reject(new Error(error.message + " Worker cleanup failed: " +
          terminationError.message));
      });
    }

    function dispatch() {
      if (settled || cancelActiveWorkers()) return;
      while (!settled && workers.size < concurrency &&
          nextPairIndex < options.pairs) {
        if (options.isCancelled()) break;
        if (!matchesByPair[nextPairIndex] || matchesByPair[nextPairIndex].filter(Boolean).length < 2) {
          startPair(nextPairIndex);
        }
        nextPairIndex += 1;
      }
      finishIfDone();
    }

    function startPair(pairIndex) {
      let worker;
      try {
        worker = new Worker(path.join(__dirname, "tournament-worker.js"), {
          workerData: {
            championId: options.championId,
            challengerId: options.challengerId,
            championOptions: options.championOptions,
            challengerOptions: options.challengerOptions,
            pairIndex: pairIndex,
            seed: (options.seed + pairIndex) >>> 0,
            maxPlies: options.maxPlies,
            reportMoves: true,
            completedMatches: savedMatches.filter(function (entry) {
              return entry.pairIndex === pairIndex;
            }).map(function (entry) {
              return { pairIndex: 0, gameIndex: entry.gameIndex, match: entry.match };
            }),
            inProgressGames: (options.inProgressGames || []).filter(function (entry) {
              return entry.pairIndex === pairIndex;
            }).map(function (entry) {
              return Object.assign({}, entry, { pairIndex: 0 });
            })
          }
        });
      } catch (error) {
        fail(error);
        return;
      }
      const entry = {
        worker: worker,
        cancelRequested: false,
        completed: false
      };
      workers.set(pairIndex, entry);
      worker.on("message", function (message) {
        if (settled) return;
        if (message.type === "game-start") {
          try {
            options.onGameStart(message.startedAt, options.pairs * 2, pairIndex, message.gameIndex);
          } catch (error) {
            fail(error);
          }
        } else if (message.type === "move") {
          try {
            options.onMove(message.moves, pairIndex, message.gameIndex, message.gameState, message.timing);
          } catch (error) {
            fail(error);
          }
        } else if (message.type === "match") {
          completedGames += 1;
          try {
            options.onMatch(message.match, completedGames, options.pairs * 2, pairIndex, message.matchIndex);
            if (options.isCancelled()) cancelActiveWorkers();
          } catch (error) {
            fail(error);
          }
        } else if (message.type === "pair-error") {
          fail(new Error("Tuning pair " + (pairIndex + 1) + " failed: " +
            message.error));
        } else if (message.type === "pair-complete") {
          if (!Array.isArray(message.matches)) {
            fail(new Error("Tuning pair " + (pairIndex + 1) +
              " returned invalid match results."));
            return;
          }
          entry.completed = true;
          matchesByPair[pairIndex] = message.matches;
          workers.delete(pairIndex);
          dispatch();
        }
      });
      worker.on("error", function (error) {
        fail(new Error("Tuning pair " + (pairIndex + 1) + " worker failed: " +
          error.message));
      });
      worker.on("exit", function (code) {
        if (!entry.completed && !settled) {
          fail(new Error("Tuning pair " + (pairIndex + 1) +
            " worker exited before completing (code " + code + ")."));
        }
      });
    }

    cancellationTimer = setInterval(cancelActiveWorkers, 50);
    dispatch();
  });
}

async function tune(options) {
  const settings = normalizeOptions(options);
  const resume = options && options.resume;
  const checkpoint = resume && resume.checkpoint;
  const isGamePlayer = settings.playerId === GAME_PLAYER_ID;
  const isNeural = settings.playerId === NEURAL_PLAYER_ID || isGamePlayer;
  const baselineWeights = isNeural ? null
    : checkpoint && checkpoint.baselineWeights || DEFAULT_WEIGHTS[settings.playerId];
  const baselineModel = isNeural
    ? NeuralPlayer.validateModel(checkpoint && checkpoint.baselineModel || options && options.baselineModel ||
      (isGamePlayer ? Tournament.PLAYERS[GAME_PLAYER_ID].getModel() : NeuralPlayer.createInitialModel()))
    : null;
  let currentBaselineModel = isNeural
    ? copyModel(checkpoint && checkpoint.currentBaselineModel || baselineModel) : null;
  let baselineCandidateIndex = checkpoint ? checkpoint.baselineCandidateIndex : null;
  const championId = isGamePlayer ? GAME_PLAYER_ID + "-tuning-baseline"
    : isNeural ? "connection-neural-baseline" : settings.playerId;
  const challengerId = isGamePlayer ? GAME_PLAYER_ID + "-tuning-candidate"
    : isNeural ? NEURAL_PLAYER_ID
    : settings.playerId === "connection-heuristic-1"
      ? "connection-heuristic-2-defense"
      : "connection-heuristic-1";
  const isCancelled = options && options.isCancelled || function () { return false; };
  const onProgress = options && options.onProgress || function () {};
  const neuralCandidateGenerator = isNeural
    ? createNeuralCandidateGenerator(settings.seed, checkpoint && checkpoint.randomDraws)
    : null;
  const candidates = isNeural
    ? null
    : createCandidates(settings.trials, settings.seed, baselineWeights).map(function (weights) {
      return {
        weights: weights,
        changedParameters: changedWeights(weights, baselineWeights)
      };
    });
  const results = resume ? resume.candidates.slice(-100) : [];
  let best = checkpoint ? checkpoint.best : null;
  let totalCompletedCandidates = checkpoint ? checkpoint.completedTrials : 0;
  let checkpointDraws = checkpoint ? checkpoint.randomDraws : 0;
  let checkpointGames = checkpoint ? checkpoint.games.slice() : [];
  let checkpointActiveGames = checkpoint && checkpoint.inProgressGames
    ? checkpoint.inProgressGames.slice() : [];
  let checkpointCandidate = checkpoint ? checkpoint.candidate : null;
  let candidateStartedAt = null;
  function reportProgress(progress) {
    progress.checkpoint = {
      version: 1,
      baselineModel: baselineModel,
      baselineWeights: baselineWeights,
      currentBaselineModel: currentBaselineModel,
      baselineCandidateIndex: baselineCandidateIndex,
      completedTrials: totalCompletedCandidates,
      randomDraws: checkpointDraws,
      best: best,
      candidate: checkpointCandidate,
      games: checkpointGames.slice(),
      inProgressGames: checkpointActiveGames.slice(),
      elapsedMs: candidateStartedAt === null ? 0 : Math.max(0, Date.now() - candidateStartedAt)
    };
    onProgress(progress);
  }
  function progressCandidates() {
    return results.map(function (result) {
      return {
        index: result.index,
        baselineCandidateIndex: result.baselineCandidateIndex,
        mutations: result.mutations || 0,
        changedParameters: result.changedParameters,
        score: result.score,
        moves: result.moves,
        gameMoves: result.gameMoves.map(function (game) {
          const summary = {
            pairIndex: game.pairIndex, gameIndex: game.gameIndex,
            moves: game.moves, status: game.status
          };
          if (game.gameState) summary.hasGameState = true;
          return summary;
        }),
        durationMs: result.durationMs,
        gameDurationsMs: result.gameDurationsMs,
        promoted: result.promoted
      };
    });
  }

  let index = totalCompletedCandidates;
  while (!isCancelled() && (settings.trials === null || index < settings.trials)) {
    checkpointDraws = isNeural ? neuralCandidateGenerator.getDrawCount() : 0;
    const candidate = isNeural
      ? neuralCandidateGenerator.next(currentBaselineModel)
      : candidates[index];
    if (checkpointCandidate && JSON.stringify(checkpointCandidate) !== JSON.stringify(candidate)) {
      throw new Error("The saved candidate no longer matches the tuning sequence.");
    }
    checkpointCandidate = candidate;
    const candidateOptions = isNeural
      ? { model: candidate.model }
      : { weights: candidate.weights };
    candidateStartedAt = Date.now() - (checkpoint && index === checkpoint.completedTrials
      ? checkpoint.elapsedMs : 0);
    const candidateMatches = checkpointGames.map(function (entry) { return entry.match; });
    const gameMoves = new Map();
    checkpointGames.forEach(function (entry) {
      const game = {
        pairIndex: entry.pairIndex, gameIndex: entry.gameIndex,
        moves: entry.moves, status: "finished"
      };
      if (entry.match.gameState) game.gameState = entry.match.gameState;
      if (entry.match.decisions) game.decisions = entry.match.decisions;
      gameMoves.set(entry.pairIndex * 2 + entry.gameIndex, game);
    });
    checkpointActiveGames.forEach(function (entry) {
      gameMoves.set(entry.pairIndex * 2 + entry.gameIndex, {
        pairIndex: entry.pairIndex, gameIndex: entry.gameIndex,
        moves: entry.gameState.actions.length, status: "running", gameState: entry.gameState
      });
    });
    let candidateMoves = checkpointGames.reduce(function (total, entry) { return total + entry.moves; }, 0) +
      checkpointActiveGames.reduce(function (total, entry) { return total + entry.gameState.actions.length; }, 0);
    let candidateEliminated = candidateHasLostTooManyGames(candidateMatches, challengerId, settings.pairs * 2);
    let currentGameStartedAt = null;
    const currentCandidateProgress = function (includeDecisions) {
      const candidateDurationMs = Math.max(0, Date.now() - candidateStartedAt);
      return {
        index: index,
        baselineCandidateIndex: baselineCandidateIndex,
        mutations: candidate.mutations || 0,
        changedParameters: candidate.changedParameters,
        completedGames: candidateMatches.length,
        totalGames: settings.pairs * 2,
        moves: candidateMoves,
        gameMoves: Array.from(gameMoves.values()).sort(function (left, right) {
          return left.pairIndex - right.pairIndex || left.gameIndex - right.gameIndex;
        }).map(function (game) {
          const copy = Object.assign({}, game);
          if (!includeDecisions) delete copy.decisions;
          return copy;
        }),
        gameDurationsMs: candidateMatches.map(function (match) {
          return match.durationMs;
        }),
        startedAt: candidateStartedAt,
        durationMs: candidateDurationMs,
        currentGameElapsedMs: candidateMatches.length < settings.pairs * 2
          ? Number.isFinite(currentGameStartedAt)
            ? Math.max(0, Date.now() - currentGameStartedAt)
            : null
          : null,
        currentGameStartedAt: candidateMatches.length < settings.pairs * 2
          ? currentGameStartedAt
          : null,
        score: candidateMatches.length
          ? scoreMatches(candidateMatches, challengerId)
          : {
            wins: 0,
            draws: 0,
            losses: 0,
            winsAsWhite: 0,
            winsAsBlack: 0,
            drawsAsWhite: 0,
            drawsAsBlack: 0,
            lossesAsWhite: 0,
            lossesAsBlack: 0,
            unfinished: 0,
            points: 0,
            games: 0,
            value: 0
          }
      };
    };
    reportProgress({
      phase: "evaluating",
      completedTrials: index,
      totalTrials: settings.trials,
      baselineCandidateIndex: baselineCandidateIndex,
      currentCandidate: currentCandidateProgress(),
      candidates: progressCandidates()
    });
    const tournamentOptions = {
      championId: championId,
      challengerId: challengerId,
      championOptions: isNeural
        ? { model: copyModel(currentBaselineModel) }
        : { weights: baselineWeights },
      challengerOptions: candidateOptions,
      pairs: settings.pairs,
      seed: settings.seed,
      maxPlies: settings.maxPlies,
      completedMatches: checkpointGames,
      inProgressGames: checkpointActiveGames,
      reportGameStates: true,
      isCancelled: function () {
        return isCancelled() || candidateEliminated;
      },
      onMove: function (moves, pairIndex, gameIndex, gameState, timing) {
        const game = gameMoves.get(pairIndex * 2 + gameIndex);
        candidateMoves += moves - game.moves;
        game.moves = moves;
        if (gameState && timing) {
          game.gameState = gameState;
          checkpointActiveGames = checkpointActiveGames.filter(function (entry) {
            return entry.pairIndex !== pairIndex || entry.gameIndex !== gameIndex;
          });
          checkpointActiveGames.push({
            pairIndex: pairIndex, gameIndex: gameIndex, gameState: gameState,
            elapsedMs: timing.elapsedMs, plyDurationsMs: timing.plyDurationsMs,
            decisions: timing.decisions
          });
        }
        reportProgress({
          phase: "evaluating",
          completedTrials: index,
          totalTrials: settings.trials,
          baselineCandidateIndex: baselineCandidateIndex,
          currentCandidate: currentCandidateProgress(),
          candidates: progressCandidates()
        });
      },
      onGameStart: function (startedAt, totalGames, pairIndex, gameIndex) {
        currentGameStartedAt = startedAt;
        const key = pairIndex * 2 + gameIndex;
        if (!gameMoves.has(key)) {
          gameMoves.set(key, { pairIndex: pairIndex, gameIndex: gameIndex, moves: 0, status: "running" });
        }
        reportProgress({
          phase: "evaluating",
          completedTrials: index,
          totalTrials: settings.trials,
          baselineCandidateIndex: baselineCandidateIndex,
          currentCandidate: currentCandidateProgress(),
          candidates: progressCandidates()
        });
      },
      onMatch: function (match, completedGames, totalGames, pairIndex, gameIndex) {
        candidateMatches.push(match);
        const game = gameMoves.get(pairIndex * 2 + gameIndex);
        if (game) game.status = match.interruptedReason === "cancelled" ? "interrupted" : "finished";
        if (match.interruptedReason !== "cancelled") {
          checkpointActiveGames = checkpointActiveGames.filter(function (entry) {
            return entry.pairIndex !== pairIndex || entry.gameIndex !== gameIndex;
          });
          if (game && match.gameState) game.gameState = match.gameState;
          const decisions = match.actions && match.actions.map(function (action) { return action.decision || null; });
          if (game && decisions) game.decisions = decisions;
          const savedMatch = {
            status: match.status,
            interruptedReason: match.interruptedReason || null,
            winnerId: match.winnerId,
            championColor: match.championColor,
            durationMs: match.durationMs,
            plies: match.plies
          };
          if (match.gameState) savedMatch.gameState = match.gameState;
          if (decisions) savedMatch.decisions = decisions;
          checkpointGames.push({
            pairIndex: pairIndex,
            gameIndex: gameIndex,
            moves: game ? game.moves : match.plies || 0,
            match: savedMatch
          });
        }
        currentGameStartedAt = null;
        candidateEliminated = candidateHasLostTooManyGames(
          candidateMatches,
          challengerId,
          settings.pairs * 2
        );
        reportProgress({
          phase: "evaluating",
          completedTrials: index,
          totalTrials: settings.trials,
          baselineCandidateIndex: baselineCandidateIndex,
          currentCandidate: currentCandidateProgress(),
          candidates: progressCandidates()
        });
      }
    };
    const tournament = settings.workerCount === 1
      ? await Tournament.run(tournamentOptions)
      : await runParallelTournament(tournamentOptions, settings.workerCount);
    if (tournament.cancelled && !candidateEliminated && !isCancelled()) {
      throw new Error("A tuning evaluation ended before all color-swapped games completed.");
    }
    if (tournament.matches.length !== settings.pairs * 2 &&
        !candidateEliminated) {
      if (isCancelled()) break;
      throw new Error("A tuning evaluation ended before all color-swapped games completed.");
    }
    const durationMs = Math.max(0, Date.now() - candidateStartedAt);
    const score = scoreMatches(tournament.matches, challengerId);
    const result = {
      index: index,
      baselineCandidateIndex: baselineCandidateIndex,
      score: score,
      moves: candidateMoves,
      gameMoves: currentCandidateProgress(true).gameMoves,
      changedParameters: candidate.changedParameters,
      durationMs: durationMs,
      gameDurationsMs: tournament.matches.map(function (match) {
        return match.durationMs;
      }),
      promoted: false
    };
    if (isNeural) {
      result.model = candidate.model;
      result.mutations = candidate.mutations;
    }
    else result.weights = candidate.weights;
    if (isNeural) {
      if (score.value > 0.5) {
        result.promoted = true;
        best = result;
        currentBaselineModel = copyModel(candidate.model);
        baselineCandidateIndex = index;
        if (typeof options.onImprovement === "function") {
          options.onImprovement({
            playerId: settings.playerId,
            candidateIndex: index,
            score: score,
            model: copyModel(currentBaselineModel)
          });
        }
      }
      if (!best || (!best.promoted && score.value > best.score.value)) best = result;
    } else if (!best || score.value > best.score.value) {
      best = result;
    }
    results.push(result);
    if (results.length > 100) results.shift();
    totalCompletedCandidates += 1;
    checkpointDraws = isNeural ? neuralCandidateGenerator.getDrawCount() : 0;
    checkpointGames = [];
    checkpointActiveGames = [];
    checkpointCandidate = null;
    candidateStartedAt = null;
    reportProgress({
      phase: "evaluating",
      completedTrials: totalCompletedCandidates,
      totalTrials: settings.trials,
      baselineCandidateIndex: baselineCandidateIndex,
      currentCandidate: null,
      candidates: progressCandidates(),
      latestResult: result
    });
    index += 1;
  }

  const result = {
    playerId: settings.playerId,
    opponentId: championId,
    opponentName: isGamePlayer ? "Best AI tuning baseline"
      : isNeural ? "Neural evaluator baseline" : Tournament.PLAYERS[championId].name,
    seed: settings.seed,
    pairsPerCandidate: settings.pairs,
    workerCount: settings.workerCount,
    gamesPerCandidate: settings.pairs * 2,
    maxPlies: settings.maxPlies,
    cancelled: isCancelled(),
    completedTrials: totalCompletedCandidates,
    best: best,
    candidates: results
  };
  if (isNeural) result.baselineModel = baselineModel;
  else result.baselineWeights = baselineWeights;
  return result;
}

async function main(args) {
  const options = parseArgs(args);
  const result = await tune(options);
  const serialized = JSON.stringify(result, null, 2) + "\n";
  if (options.output) {
    const outputPath = path.resolve(options.output);
    fs.writeFileSync(outputPath, serialized, "utf8");
    console.log("Saved tuning results to " + outputPath);
    console.log("Best candidate: " + JSON.stringify(
      result.best.model || result.best.weights
    ));
    console.log("Score: " + result.best.score.wins + " wins, " +
      result.best.score.draws + " draws, " + result.best.score.losses + " losses (" +
      result.best.score.unfinished + " unfinished game(s) counted as draws).");
  } else {
    process.stdout.write(serialized);
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch(function (error) {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_WEIGHTS: DEFAULT_WEIGHTS,
  parseArgs: parseArgs,
  normalizeOptions: normalizeOptions,
  createCandidates: createCandidates,
  createNeuralCandidates: createNeuralCandidates,
  createNeuralCandidateGenerator: createNeuralCandidateGenerator,
  scoreMatches: scoreMatches,
  candidateHasLostTooManyGames: candidateHasLostTooManyGames,
  tune: tune
};
