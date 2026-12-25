"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const { performance } = require("node:perf_hooks");
const workerStartedAt = performance.now();
const workerEventLoopStartedAt = performance.eventLoopUtilization();
const Game = require("./game.js");
globalThis.PunctGame = Game;
const Tournament = require("./tournament.js");
let cancelled = false;

parentPort.on("message", function (message) {
  if (message && message.type === "cancel") cancelled = true;
});

Tournament.run({
  championId: workerData.championId,
  challengerId: workerData.challengerId,
  championOptions: workerData.championOptions,
  challengerOptions: workerData.challengerOptions,
  pairs: 1,
  gameIndex: workerData.gameIndex,
  seed: workerData.seed,
  maxPlies: workerData.maxPlies,
  completedMatches: workerData.completedMatches,
  inProgressGames: workerData.inProgressGames,
  reportGameStates: workerData.reportMoves,
  isCancelled: function () { return cancelled; },
  onMove: workerData.reportMoves ? function (moves, pairIndex, gameIndex, gameState, timing) {
    parentPort.postMessage({
      type: "move", gameIndex: gameIndex, moves: moves, gameState: gameState, timing: timing
    });
  } : undefined,
  onGameStart: function (startedAt, totalGames, pairIndex, gameIndex) {
    parentPort.postMessage({
      type: "game-start",
      pairIndex: workerData.pairIndex,
      gameIndex: gameIndex,
      totalGames: totalGames,
      startedAt: startedAt
    });
  },
  onMatch: function (match, index, total, pairIndex, gameIndex) {
    parentPort.postMessage({
      type: "match",
      pairIndex: workerData.pairIndex,
      matchIndex: gameIndex,
      match: match
    });
  }
}).then(function (result) {
  const eventLoopUsage = performance.eventLoopUtilization(workerEventLoopStartedAt);
  parentPort.postMessage({
    type: "pair-complete",
    pairIndex: workerData.pairIndex,
    matches: result.matches,
    diagnostics: {
      workerRuntimeMs: performance.now() - workerStartedAt,
      workerEventLoopActiveMs: eventLoopUsage.active,
      workerEventLoopIdleMs: eventLoopUsage.idle
    }
  });
  parentPort.close();
}).catch(function (error) {
  parentPort.postMessage({
    type: "pair-error",
    pairIndex: workerData.pairIndex,
    error: error.message
  });
  parentPort.close();
});
