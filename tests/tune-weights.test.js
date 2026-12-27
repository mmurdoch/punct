"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const Tuner = require("../tune-weights.js");
const Tournament = require("../tournament.js");
const Game = require("../game.js");
const Shared = require("../computer-players/shared.js");
const NeuralPlayer = require("../computer-players/neural.js");
const GAME_PLAYER_ID = "connection-neural-normalized-search-4-6-1000";

function gameMoveSummaries(games) {
  return games.map(function (game) {
    return { pairIndex: game.pairIndex, gameIndex: game.gameIndex, moves: game.moves, status: game.status };
  });
}

test("neural candidates are repeatable, mutated from baseline, and valid models", function () {
  const baseline = NeuralPlayer.createInitialModel();
  const first = Tuner.createNeuralCandidates(8, 5678, baseline);
  const second = Tuner.createNeuralCandidates(8, 5678, baseline);
  const features = Shared.extractPositionFeatures(Game.createInitialState(), "white");
  assert.deepEqual(first, second);
  assert.equal(first.length, 8);
  assert.equal(first.every(function (candidate) {
    return candidate.mutations === 6 &&
      candidate.changedParameters.length === 6 &&
      Number.isFinite(NeuralPlayer.predict(features, candidate.model));
  }), true);
  assert.notDeepEqual(first[0].model, baseline);
});
test("position evaluation weights own paths, exposed-piece mobility, and stack height", function () {
  const weights = { opponentWeight: 1, centralSpaceWeight: 0.08, ownConnectionWeight: 1, mobilityWeight: 0, stackingWeight: 0 };
  const empty = Game.createInitialState();
  const baseScore = Shared.evaluatePosition(empty, "white", weights);
  const strongerOwnPathWeight = Shared.evaluatePosition(empty, "white", Object.assign(
    {},
    weights,
    { ownConnectionWeight: 2 }
  ));
  assert.ok(strongerOwnPathWeight < baseScore);

  const state = Game.createInitialState();
  const placement = Game.applyAction(state, {
    type: "place",
    pieceId: "W-line-middle-0",
    anchor: { q: 5, r: -3 },
    orientation: 0
  }, "white");
  assert.equal(placement.valid, true, placement.reason);
  const mobilityScore = Shared.evaluatePosition(state, "white", Object.assign(
    {},
    weights,
    { mobilityWeight: 1 }
  ));
  assert.equal(mobilityScore - Shared.evaluatePosition(state, "white", weights), 1);

  const stacked = Game.createInitialState();
  stacked.stacks["5,-3"].push({ id: "test-stack", owner: "white", level: 2 });
  const stackingScore = Shared.evaluatePosition(stacked, "white", Object.assign(
    {},
    weights,
    { stackingWeight: 1 }
  ));
  assert.equal(stackingScore - Shared.evaluatePosition(stacked, "white", weights), 2);
});

test("tuner scores unfinished games as draws", function () {
  const score = Tuner.scoreMatches([
    { status: "completed", winnerId: "candidate", championColor: "white" },
    { status: "completed", winnerId: null, championColor: "black" },
    { status: "completed", winnerId: "baseline", championColor: "black" },
    { status: "interrupted", winnerId: null, championColor: "white" }
  ], "candidate");
  assert.deepEqual(score, {
    wins: 1,
    draws: 2,
    losses: 1,
    winsAsWhite: 0,
    winsAsBlack: 1,
    drawsAsWhite: 1,
    drawsAsBlack: 1,
    lossesAsWhite: 1,
    lossesAsBlack: 0,
    unfinished: 1,
    points: 2,
    games: 4,
    value: 0.5
  });
});

test("tuner completes a candidate when games reach the ply limit", async function () {
  const result = await Tuner.tune({
    playerId: "connection-neural-1",
    trials: 1,
    pairs: 1,
    workerCount: 1,
    seed: 54321,
    maxPlies: 1
  });
  assert.equal(result.best.score.games, 2);
  assert.equal(result.best.moves, 2);
  assert.equal(result.best.score.draws, 2);
  assert.equal(result.best.score.unfinished, 2);
  assert.equal(result.best.score.value, 0.5);
  assert.ok(Number.isFinite(result.best.durationMs));
  assert.ok(result.best.durationMs >= 0);
  assert.equal(result.best.gameDurationsMs.length, 2);
  assert.equal(result.best.gameDurationsMs.every(function (duration) {
    return Number.isFinite(duration) && duration >= 0;
  }), true);
});

test("tuner stops a candidate after it loses half of its games", async function () {
  const originalRun = Tournament.run;
  let calls = 0;
  let requestedMatches = 0;
  Tournament.run = async function (options) {
    calls += 1;
    const matches = [];
    for (let index = 0; index < options.pairs * 2; index += 1) {
      if (options.isCancelled()) break;
      const match = {
        status: "completed",
        winnerId: "baseline",
        championColor: index % 2 === 0 ? "white" : "black",
        durationMs: 1
      };
      matches.push(match);
      requestedMatches += 1;
      options.onGameStart(Date.now(), options.pairs * 2, Math.floor(index / 2), index % 2);
      options.onMove(1, Math.floor(index / 2), index % 2);
      options.onMatch(match, matches.length, options.pairs * 2, Math.floor(index / 2), index % 2);
    }
    return {
      cancelled: options.isCancelled(),
      matches: matches
    };
  };
  try {
    const result = await Tuner.tune({
      playerId: "connection-neural-1",
      trials: 1,
      pairs: 2,
      workerCount: 1,
      seed: 54321,
      maxPlies: 1
    });
    assert.equal(calls, 1);
    assert.equal(requestedMatches, 2);
    assert.equal(result.best.score.games, 2);
    assert.equal(result.best.moves, 2);
    assert.equal(result.best.score.losses, 2);
  } finally {
    Tournament.run = originalRun;
  }
});

test("neural tuning evaluates a model in color-swapped tournament games", async function () {
  const baselineModel = NeuralPlayer.createInitialModel();
  baselineModel.hiddenWeights[0][0] = 0.75;
  const progressUpdates = [];
  const result = await Tuner.tune({
    playerId: "connection-neural-1",
    trials: 2,
    pairs: 1,
    workerCount: 1,
    seed: 54321,
    maxPlies: 1,
    baselineModel: baselineModel,
    onProgress: function (progress) {
      progressUpdates.push(progress);
    }
  });
  assert.equal(result.playerId, "connection-neural-1");
  assert.equal(result.opponentId, "connection-neural-baseline");
  assert.equal(result.opponentName, "Neural evaluator baseline");
  assert.deepEqual(result.baselineModel, baselineModel);
  assert.equal(Tournament.PLAYERS[result.opponentId].hidden, true);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.best.score.games, 2);
  assert.equal(result.best.score.draws, 2);
  assert.equal(result.best.model.hiddenWeights.length, 12);
  assert.equal(result.candidates[0].mutations, 6);
  assert.equal(result.candidates[0].changedParameters.length, 6);
  assert.notDeepEqual(result.candidates[0].model, baselineModel);
  const inProgressUpdate = progressUpdates.find(function (progress) {
    return progress.currentCandidate &&
      progress.currentCandidate.index === 1 &&
      progress.currentCandidate.completedGames > 0;
  });
  assert.ok(inProgressUpdate);
  assert.equal(inProgressUpdate.currentCandidate.changedParameters.length, 6);
  assert.equal(inProgressUpdate.currentCandidate.score.games, 1);
  assert.equal(inProgressUpdate.currentCandidate.gameDurationsMs.length, 1);
  assert.ok(Number.isFinite(inProgressUpdate.currentCandidate.startedAt));
  assert.ok(Number.isFinite(inProgressUpdate.currentCandidate.durationMs));
  assert.equal(inProgressUpdate.candidates[0].score.games, 2);
  assert.equal(inProgressUpdate.candidates[0].moves, 2);
  assert.deepEqual(gameMoveSummaries(inProgressUpdate.candidates[0].gameMoves), [
    { pairIndex: 0, gameIndex: 0, moves: 1, status: "finished" },
    { pairIndex: 0, gameIndex: 1, moves: 1, status: "finished" }
  ]);
  const firstMove = progressUpdates.find(function (progress) {
    return progress.currentCandidate && progress.currentCandidate.index === 1 &&
      progress.currentCandidate.completedGames === 0 && progress.currentCandidate.moves === 1;
  });
  assert.ok(firstMove, "move progress is reported before the first game ends");
  assert.deepEqual(gameMoveSummaries(firstMove.currentCandidate.gameMoves), [
    { pairIndex: 0, gameIndex: 0, moves: 1, status: "running" }
  ]);
  assert.equal(inProgressUpdate.currentCandidate.moves, 1);
});

test("Best AI tuning uses its model in real color-swapped tournaments", async function (context) {
  const search = Tournament.PLAYERS["connection-neural-search-1"];
  const calls = context.mock.method(search, "chooseAction", function (state, player, options) {
    return Shared.generateCandidates(state, player, options.random)[0];
  });
  const best = Tournament.PLAYERS[GAME_PLAYER_ID];
  const result = await Tuner.tune({
    playerId: GAME_PLAYER_ID, trials: 1, pairs: 1, workerCount: 1, seed: 1, maxPlies: 1
  });
  assert.deepEqual(result.baselineModel, best.getModel());
  assert.equal(result.opponentId, GAME_PLAYER_ID + "-tuning-baseline");
  assert.equal(result.candidates[0].score.games, 2);
  assert.notDeepEqual(result.candidates[0].model, result.baselineModel);
  assert.equal(calls.mock.calls.length, 2);
  const models = calls.mock.calls.map(function (call) { return call.arguments[2].model; });
  assert.ok(models.some(function (model) { return JSON.stringify(model) === JSON.stringify(result.baselineModel); }));
  assert.ok(models.some(function (model) { return JSON.stringify(model) === JSON.stringify(result.candidates[0].model); }));
});

test("Rust Best AI tuning agrees between direct and worker-thread games", async function () {
  const baseline = Tournament.PLAYERS[GAME_PLAYER_ID].getModel();
  baseline.hiddenWeights[0][7] -= 1;
  const options = {
    playerId: GAME_PLAYER_ID, trials: 1, pairs: 1, seed: 123, maxPlies: 1,
    baselineModel: baseline
  };
  const direct = await Tuner.tune(Object.assign({}, options, { workerCount: 1 }));
  const parallel = await Tuner.tune(Object.assign({}, options, { workerCount: 2 }));
  assert.deepEqual(parallel.candidates[0].score, direct.candidates[0].score);
  const decisions = function (result) {
    return result.candidates[0].gameMoves.map(function (game) {
      return {
        gameState: game.gameState,
        random: game.decisions[0].random,
        summary: game.decisions[0].summary,
        model: game.decisions[0].model
      };
    });
  };
  assert.deepEqual(decisions(parallel), decisions(direct));
  assert.ok(decisions(direct).every(function (game) { return game.summary && game.model; }));
});

test("Best AI tuning improvements become only the next tuning baseline", async function (context) {
  const calls = [];
  context.mock.method(Tournament, "run", async function (options) {
    calls.push(options);
    const matches = [
      { status: "completed", winnerId: options.challengerId, championColor: "white" },
      { status: "completed", winnerId: options.challengerId, championColor: "black" }
    ];
    matches.forEach(function (match) { options.onMatch(match); });
    return { cancelled: false, matches: matches };
  });
  const best = Tournament.PLAYERS[GAME_PLAYER_ID];
  const original = best.getModel();
  const result = await Tuner.tune({
    playerId: GAME_PLAYER_ID, trials: 2, pairs: 1, workerCount: 1, seed: 2, maxPlies: 1
  });
  assert.equal(result.candidates[0].promoted, true);
  assert.deepEqual(calls[1].championOptions.model, calls[0].challengerOptions.model);
  assert.deepEqual(best.getModel(), original);
});

test("tuner evaluates color-swapped pairs using the configured parallel workers", async function () {
  const progressUpdates = [];
  const result = await Tuner.tune({
    playerId: "connection-neural-1",
    trials: 1,
    pairs: 2,
    workerCount: 2,
    seed: 54321,
    maxPlies: 2,
    baselineModel: NeuralPlayer.createInitialModel(),
    onProgress: function (progress) {
      progressUpdates.push(progress);
    }
  });
  assert.equal(result.workerCount, 2);
  assert.equal(result.best.score.games, 4);
  assert.equal(result.best.moves, 8);
  assert.deepEqual(gameMoveSummaries(result.best.gameMoves), [
    { pairIndex: 0, gameIndex: 0, moves: 2, status: "finished" },
    { pairIndex: 0, gameIndex: 1, moves: 2, status: "finished" },
    { pairIndex: 1, gameIndex: 0, moves: 2, status: "finished" },
    { pairIndex: 1, gameIndex: 1, moves: 2, status: "finished" }
  ]);
  assert.equal(result.best.score.draws, 4);
  assert.ok(Number.isFinite(result.best.durationMs));
  assert.equal(result.best.score.games, progressUpdates
    .filter(function (progress) {
      return progress.currentCandidate && progress.currentCandidate.index === 0;
    })
    .reduce(function (maximum, progress) {
      return Math.max(maximum, progress.currentCandidate.completedGames);
    }, 0));
  const moveCounts = progressUpdates.filter(function (progress) {
    return progress.currentCandidate && progress.currentCandidate.index === 0;
  }).map(function (progress) { return progress.currentCandidate.moves; });
  assert.deepEqual(Array.from(new Set(moveCounts)), [0, 1, 2, 3, 4, 5, 6, 7, 8]);
  progressUpdates.filter(function (progress) {
    return progress.currentCandidate;
  }).forEach(function (progress) {
    assert.equal(progress.currentCandidate.moves, progress.currentCandidate.gameMoves.reduce(
      function (total, game) { return total + game.moves; }, 0
    ));
  });
});

test("both games in one color-swapped pair can run simultaneously", async function () {
  let checkpoint;
  let firstFinishedBeforeBothStarted = false;
  const options = {
    playerId: "connection-neural-1",
    trials: 1,
    pairs: 1,
    workerCount: 2,
    seed: 54321,
    maxPlies: 10
  };
  const result = await Tuner.tune(Object.assign({}, options, {
    isCancelled: function () { return !!checkpoint; },
    onProgress: function (progress) {
      const current = progress.currentCandidate;
      if (!current) return;
      if (!checkpoint && current.completedGames > 0) firstFinishedBeforeBothStarted = true;
      if (!checkpoint && progress.checkpoint.inProgressGames.length === 2) {
        checkpoint = structuredClone(progress.checkpoint);
      }
    }
  }));
  assert.equal(firstFinishedBeforeBothStarted, false);
  assert.ok(checkpoint);
  assert.equal(result.cancelled, true);
  let sawActiveTimer = false;
  const resumed = await Tuner.tune(Object.assign({}, options, {
    resume: { checkpoint: checkpoint, candidates: [] },
    onProgress: function (progress) {
      const current = progress.currentCandidate;
      if (current && current.completedGames === 1 && current.gameMoves.some(function (game) {
        return game.status === "running";
      })) {
        assert.ok(Number.isFinite(current.currentGameStartedAt));
        sawActiveTimer = true;
      }
    }
  }));
  const sequential = await Tuner.tune(Object.assign({}, options, { workerCount: 1 }));
  assert.equal(sawActiveTimer, true);
  assert.deepEqual(resumed.best.gameMoves.map(function (game) { return game.gameState; }),
    sequential.best.gameMoves.map(function (game) { return game.gameState; }));
});

test("parallel games preserve the color-swapped results of a sequential pair", async function () {
  const options = {
    playerId: "connection-neural-1",
    trials: 1,
    pairs: 1,
    seed: 123,
    maxPlies: 3
  };
  const sequential = await Tuner.tune(Object.assign({}, options, { workerCount: 1 }));
  const parallel = await Tuner.tune(Object.assign({}, options, { workerCount: 2 }));
  assert.deepEqual(parallel.best.score, sequential.best.score);
  assert.deepEqual(parallel.best.gameMoves.map(function (game) {
    return game.gameState;
  }), sequential.best.gameMoves.map(function (game) {
    return game.gameState;
  }));
});

test("tuner retains in-progress move counts when cancelled", async function () {
  let cancelled = false;
  const progressUpdates = [];
  const result = await Tuner.tune({
    playerId: "connection-neural-1",
    trials: 1,
    pairs: 1,
    workerCount: 1,
    seed: 1,
    maxPlies: 10,
    isCancelled: function () { return cancelled; },
    onProgress: function (progress) {
      progressUpdates.push(progress);
      if (progress.currentCandidate && progress.currentCandidate.moves === 1) cancelled = true;
    }
  });
  assert.equal(result.cancelled, true);
  assert.equal(result.candidates.length, 0);
  assert.equal(progressUpdates.at(-1).currentCandidate.moves, 1);
  assert.deepEqual(gameMoveSummaries(progressUpdates.at(-1).currentCandidate.gameMoves), [
    { pairIndex: 0, gameIndex: 0, moves: 1, status: "interrupted" }
  ]);
});

test("resuming preserves completed games, candidate sequence, and promoted baseline", async function (context) {
  const calls = [];
  context.mock.method(Tournament, "run", async function (options) {
    const saved = options.completedMatches || [];
    const matches = saved.map(function (entry) { return entry.match; });
    const started = [];
    calls.push({ champion: options.championOptions.model, candidate: options.challengerOptions.model, started: started });
    for (let gameIndex = 0; gameIndex < 2; gameIndex += 1) {
      if (options.isCancelled()) break;
      if (saved.some(function (entry) { return entry.gameIndex === gameIndex; })) continue;
      started.push(gameIndex);
      options.onGameStart(Date.now(), 2, 0, gameIndex);
      options.onMove(1, 0, gameIndex);
      const match = {
        status: "completed", winnerId: options.challengerId,
        championColor: gameIndex === 0 ? "white" : "black", durationMs: 1, plies: 1
      };
      matches.push(match);
      options.onMatch(match, matches.length, 2, 0, gameIndex);
    }
    return { cancelled: options.isCancelled(), matches: matches };
  });
  let cancelled = false;
  let savedCheckpoint;
  const options = {
    playerId: GAME_PLAYER_ID, trials: 3, pairs: 1, workerCount: 1, seed: 2, maxPlies: 1
  };
  const partial = await Tuner.tune(Object.assign({}, options, {
    isCancelled: function () { return cancelled; },
    onProgress: function (progress) {
      if (progress.currentCandidate && progress.currentCandidate.index === 1 &&
          progress.currentCandidate.completedGames === 1) {
        savedCheckpoint = structuredClone(progress.checkpoint);
        cancelled = true;
      }
    }
  }));
  assert.equal(partial.completedTrials, 1);
  assert.equal(savedCheckpoint.games.length, 1);
  assert.equal(savedCheckpoint.baselineCandidateIndex, 0);
  const resumed = await Tuner.tune(Object.assign({}, options, {
    resume: { checkpoint: savedCheckpoint, candidates: partial.candidates }
  }));
  assert.equal(resumed.completedTrials, 3);
  assert.deepEqual(calls[2].started, [1]);
  assert.deepEqual(calls[2].champion, partial.candidates[0].model);
  const expected = await Tuner.tune(options);
  assert.deepEqual(resumed.candidates.map(function (candidate) { return candidate.model; }),
    expected.candidates.map(function (candidate) { return candidate.model; }));
  assert.deepEqual(resumed.candidates.map(function (candidate) { return candidate.score; }),
    expected.candidates.map(function (candidate) { return candidate.score; }));
  assert.equal(resumed.candidates[1].moves, 2);
});

test("parallel tuning resumes a saved game without replaying it", async function () {
  let checkpoint;
  let cancelled = false;
  const options = {
    playerId: "connection-neural-1", trials: 1, pairs: 2,
    workerCount: 2, seed: 7, maxPlies: 1
  };
  await Tuner.tune(Object.assign({}, options, {
    isCancelled: function () { return cancelled; },
    onProgress: function (progress) {
      if (!checkpoint && progress.checkpoint.games.length === 1) {
        checkpoint = structuredClone(progress.checkpoint);
        cancelled = true;
      }
    }
  }));
  assert.ok(checkpoint);
  const saved = checkpoint.games[0];
  const progressUpdates = [];
  const result = await Tuner.tune(Object.assign({}, options, {
    resume: { checkpoint: checkpoint, candidates: [] },
    onProgress: function (progress) {
      if (progress.currentCandidate) progressUpdates.push(progress.currentCandidate);
    }
  }));
  assert.equal(result.candidates[0].score.games, 4);
  assert.equal(result.candidates[0].moves, 4);
  assert.ok(progressUpdates.every(function (progress) {
    const game = progress.gameMoves.find(function (entry) {
      return entry.pairIndex === saved.pairIndex && entry.gameIndex === saved.gameIndex;
    });
    return game && game.status === "finished" && game.moves === saved.moves;
  }));
});

test("in-progress tuning games resume from saved moves and random state", async function () {
  for (const workerCount of [1, 2]) {
    let checkpoint;
    let cancelled = false;
    const options = {
      playerId: "connection-neural-1", trials: 1, pairs: workerCount,
      workerCount: workerCount, seed: 19, maxPlies: 3
    };
    await Tuner.tune(Object.assign({}, options, {
      isCancelled: function () { return cancelled; },
      onProgress: function (progress) {
        const active = progress.checkpoint.inProgressGames;
        if (!checkpoint && active.length && active[0].gameState.actions.length === 1) {
          checkpoint = structuredClone(progress.checkpoint);
          cancelled = true;
        }
      }
    }));
    assert.ok(checkpoint);
    const saved = checkpoint.inProgressGames[0];
    assert.equal(Game.loadGameState(saved.gameState).moveCount, 1);
    assert.equal(saved.decisions.length, 1);
    assert.ok(saved.decisions[0].model);
    assert.equal(saved.decisions[0].random.algorithm, "mulberry32");
    const resumed = await Tuner.tune(Object.assign({}, options, {
      resume: { checkpoint: checkpoint, candidates: [] }
    }));
    const uninterrupted = await Tuner.tune(options);
    const actual = resumed.candidates[0].gameMoves.map(function (game) { return game.gameState; });
    const expected = uninterrupted.candidates[0].gameMoves.map(function (game) { return game.gameState; });
    assert.deepEqual(actual, expected);
    assert.deepEqual(actual.find(function (game) {
      return JSON.stringify(game.actions.slice(0, 1)) === JSON.stringify(saved.gameState.actions);
    }).actions.slice(0, 1), saved.gameState.actions);
    const continued = resumed.candidates[0].gameMoves.find(function (game) {
      return game.pairIndex === saved.pairIndex && game.gameIndex === saved.gameIndex;
    });
    assert.deepEqual(continued.decisions.slice(0, 1), saved.decisions);
    assert.equal(continued.decisions.length, 3);
    assert.equal(continued.decisions[1].random.before, saved.gameState.random.state);

    const legacy = structuredClone(checkpoint);
    delete legacy.inProgressGames[0].decisions;
    const legacyResumed = await Tuner.tune(Object.assign({}, options, {
      resume: { checkpoint: legacy, candidates: [] }
    }));
    const legacyGame = legacyResumed.candidates[0].gameMoves.find(function (game) {
      return game.pairIndex === saved.pairIndex && game.gameIndex === saved.gameIndex;
    });
    assert.equal(legacyGame.decisions[0], null);
    assert.ok(legacyGame.decisions[1]);
  }
});

test("in-progress game recovery rejects incomplete checkpoint data", async function () {
  await assert.rejects(Tournament.run({
    pairs: 1, seed: 1, maxPlies: 3,
    inProgressGames: [{ pairIndex: 0, gameIndex: 0, elapsedMs: 1, plyDurationsMs: [] }]
  }), /invalid state or timing/);
  const gameState = Game.createGameState([{
    type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0
  }], 1);
  await assert.rejects(Tournament.run({
    pairs: 1, seed: 1, maxPlies: 3,
    inProgressGames: [{ pairIndex: 0, gameIndex: 0, gameState: gameState,
      elapsedMs: 1, plyDurationsMs: [1], decisions: [] }]
  }), /inconsistent decision provenance/);
});

test("tournament records Best AI model, actual options, random state, and diagnostics", async function () {
  const search = require("../computer-players/neural-search.js");
  const best = require("../computer-players/ai.js");
  const original = search.chooseAction;
  const model = best.getModel();
  model.hiddenWeights[0][0] += 1;
  const summary = { reason: "search", search: { nodes: 1, completedDepth: 0 },
    immediateSafety: "unknown", forcingThreat: { status: "not-checked", checked: 0, total: 0, attack: null },
    selection: { neuralRank: 2, inOriginalShortlist: true, tacticalOverride: null } };
  search.chooseAction = function (state, player, options) {
    options.random();
    options.onDecision(summary);
    return { type: "place", pieceId: state.inventory[player][0],
      anchor: { q: -5, r: 0 }, orientation: 0 };
  };
  try {
    const result = await Tournament.run({
      championId: best.id, challengerId: "connection-neural-1", pairs: 1, maxPlies: 1,
      championOptions: { model: model, rootWidth: 99, searchWidth: 3 }
    });
    const decision = result.matches[0].actions[0].decision;
    assert.equal(decision.playerId, best.id);
    assert.equal(decision.aiCodeVersion, best.codeVersion);
    assert.deepEqual(decision.model, model);
    assert.deepEqual(decision.searchParameters, best.getSearchParameters({ searchWidth: 3 }));
    assert.equal(decision.random.before, 1);
    assert.equal(decision.random.after, (1 + 0x6D2B79F5) >>> 0);
    assert.deepEqual(decision.summary, summary);
    assert.ok(Number.isFinite(decision.thinkingTimeMs) && decision.thinkingTimeMs >= 0);
    assert.ok(decision.thinkingTimeMs <= result.matches[0].plyDurationsMs[0]);
    const neural = result.matches[1].actions[0].decision;
    assert.ok(neural.model);
    assert.equal(neural.summary, null);
    const tuning = await Tuner.tune({
      playerId: best.id, trials: 1, pairs: 1, workerCount: 1, seed: 1, maxPlies: 1
    });
    for (const game of tuning.candidates[0].gameMoves) {
      assert.deepEqual(game.decisions[0].summary.selection, summary.selection);
      assert.ok(Number.isFinite(game.decisions[0].thinkingTimeMs));
    }
  } finally {
    search.chooseAction = original;
  }
});

test("continuous neural tuning promotes improvements and mutates from the new baseline", async function () {
  const originalRun = Tournament.run;
  const calls = [];
  const improvements = [];
  let shouldCancel = false;
  Tournament.run = async function (options) {
    calls.push(options);
    const winnerId = calls.length === 1
      ? null
      : calls.length === 2 ? options.challengerId : options.championId;
    const matches = [
      { status: "completed", winnerId: winnerId, championColor: "white" },
      { status: "completed", winnerId: winnerId, championColor: "black" }
    ];
    matches.forEach(function (match, index) {
      options.onMatch(match, index + 1, matches.length);
    });
    return { cancelled: false, matches: matches };
  };
  try {
    const result = await Tuner.tune({
      playerId: "connection-neural-1",
      trials: null,
      pairs: 1,
      workerCount: 1,
      seed: 6789,
      maxPlies: 1,
      isCancelled: function () { return shouldCancel; },
      onProgress: function (progress) {
        if (progress.completedTrials >= 3 && progress.currentCandidate === null) {
          shouldCancel = true;
        }
      },
      onImprovement: function (improvement) {
        improvements.push(improvement);
      }
    });
    assert.equal(result.cancelled, true);
    assert.equal(result.completedTrials, 3);
    assert.equal(result.candidates[0].mutations, 6);
    assert.notDeepEqual(result.candidates[0].model, result.baselineModel);
    assert.equal(result.best.index, 1);
    assert.equal(result.candidates[1].promoted, true);
    assert.equal(result.candidates[1].score.winsAsWhite, 1);
    assert.equal(result.candidates[1].score.winsAsBlack, 1);
    assert.equal(calls.length, 3);
    assert.deepEqual(
      calls[2].championOptions.model,
      calls[1].challengerOptions.model
    );
    assert.equal(improvements.length, 1);
    assert.deepEqual(improvements[0].model, calls[1].challengerOptions.model);
  } finally {
    Tournament.run = originalRun;
  }
});

test("tuner argument parsing rejects invalid trials and unknown options", function () {
  assert.throws(function () {
    Tuner.parseArgs(["--trials", "0"]);
  }, /--trials must be an integer/);
  assert.throws(function () {
    Tuner.parseArgs(["--workers", "51"]);
  }, /--workers must be an integer/);
  assert.throws(function () {
    Tuner.parseArgs(["--unknown"]);
  }, /Unknown option/);
  assert.throws(function () {
    Tuner.normalizeOptions({ playerId: "connection-search-1" });
  }, /neural evaluator or Best AI/);
  assert.equal(Tuner.normalizeOptions({
    playerId: "connection-neural-1"
  }).playerId, "connection-neural-1");
  assert.equal(Tuner.normalizeOptions({
    playerId: "connection-neural-1",
    trials: null
  }).trials, null);
  assert.equal(Tuner.normalizeOptions({
    playerId: "connection-neural-1"
  }).workerCount, 10);
  assert.equal(Tuner.normalizeOptions({
    playerId: "connection-neural-1",
    workerCount: 2
  }).workerCount, 2);
  assert.throws(function () {
    Tuner.normalizeOptions({ workerCount: 0 });
  }, /workerCount must be an integer from 1 to 50/);
  assert.throws(function () {
    Tuner.normalizeOptions({
      playerId: "connection-heuristic-1",
      trials: null
    });
  }, /neural evaluator or Best AI/);
  assert.equal(Tuner.normalizeOptions({}).playerId, "connection-neural-normalized-search-4-6-1000");
});
