"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const bestModel = require("../computer-players/ai.js").getModel();
const wasm = fs.readFileSync(path.join(__dirname, "..", "prototypes", "rust-forcing", "punct_player.wasm"));

function createWorker(fetchModel, fetchWasm) {
  const root = path.join(__dirname, "..");
  const messages = [];
  const context = vm.createContext({
    performance: performance,
    ArrayBuffer: ArrayBuffer,
    fetch: async function (url, options) {
      if (url === "/prototypes/rust-forcing/punct_player.wasm") {
        if (fetchWasm) return fetchWasm(url, options);
        return { ok: true, arrayBuffer: async function () {
          return wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
        } };
      }
      if (fetchModel) return fetchModel(url, options);
      return { ok: true, json: async function () { return { model: bestModel }; } };
    },
    postMessage: function (message) { messages.push(message); }
  });
  context.self = context;
  context.importScripts = function (...files) {
    files.forEach(function (file) {
      vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
    });
  };
  vm.runInContext(fs.readFileSync(path.join(root, "game-search-worker.js"), "utf8"), context);
  return { context: context, messages: messages };
}

test("the game search worker dispatches the current Best AI model", async function () {
  const updatedModel = structuredClone(bestModel);
  updatedModel.hiddenWeights[0][7] = -175.17;
  const worker = createWorker(async function (url, options) {
    assert.equal(url, "/api/best-ai-model");
    assert.equal(options.cache, "no-store");
    return { ok: true, json: async function () { return { model: updatedModel }; } };
  });
  const position = { turn: "white" };
  const action = { type: "place" };
  let received;
  worker.context.PunctRustPlayer.chooseAction =
    function (state, player, options) {
      received = { state: state, player: player, options: options };
      return action;
    };
  await worker.context.onmessage({ data: { state: position, player: "white" } });
  assert.equal(received.state, position);
  assert.equal(received.player, "white");
  assert.equal(received.options.searchDepth, 6);
  assert.equal(received.options.nodeLimit, 1000);
  assert.equal(received.options.model.hiddenWeights[0][7], -175.17);
  assert.equal(worker.messages[0].action, action);
  assert.equal(worker.messages[0].decision.model.hiddenWeights[0][7], -175.17);
  assert.equal(worker.messages[0].decision.summary, null);
});

test("decision captures reproducible random state, actual options, model, and unaltered diagnostics", async function () {
  let now = 100;
  const worker = createWorker(async function () {
    now += 1000;
    return { ok: true, json: async function () { return { model: bestModel }; } };
  });
  worker.context.performance = { now: function () { return now; } };
  worker.context.crypto = { getRandomValues: function (array) { array[0] = 123; return array; } };
  const summary = { reason: "search", search: { nodes: 42, completedDepth: 3 },
    immediateSafety: "unknown", forcingThreat: { status: "unknown", checked: 1, total: 3, attack: null } };
  const values = [];
  let actualOptions;
  worker.context.PunctRustPlayer.chooseAction =
    function (state, player, options) {
      actualOptions = options;
      values.push(options.random(), options.random());
      now += 42;
      options.onDecision(summary);
      return { type: "place" };
    };
  await worker.context.onmessage({ data: { state: {}, player: "white" } });
  const decision = worker.messages[0].decision;
  assert.equal(decision.schemaVersion, 1);
  assert.equal(decision.playerId, "connection-neural-normalized-search-4-6-1000");
  assert.equal(decision.aiCodeVersion,
    require("../computer-players/ai.js").codeVersion);
  assert.equal(decision.player, "white");
  assert.equal(decision.summary, summary);
  assert.equal(decision.thinkingTimeMs, 42);
  assert.deepEqual(JSON.parse(JSON.stringify(decision.searchParameters)), {
    rootWidth: 8, rootAll: true, searchWidth: 2, searchDepth: 6, nodeLimit: 1000, timeBudgetMs: 1500,
    nodeBudgetOnly: true, checkImmediateWins: true, checkImmediateDefenses: true,
    checkForcingThreats: true, forcedWinLimit: 64, heuristicWidth: 24,
    heuristicWeights: { earlyElevation: -106, coverableElevation: -5.8, lateCenter: 27 }
  });
  for (const [key, value] of Object.entries(decision.searchParameters)) {
    assert.equal(actualOptions[key], value);
  }
  assert.equal(decision.model, actualOptions.model);
  assert.equal(decision.random.algorithm, "mulberry32");
  assert.equal(decision.random.before, 123);
  assert.equal(decision.random.after, (123 + 2 * 0x6D2B79F5) >>> 0);
  assert.deepEqual(values, [0.7872516233474016, 0.1785435655619949]);
  await worker.context.onmessage({ data: { state: {}, player: "black" } });
  assert.deepEqual(values.slice(2), values.slice(0, 2));
  assert.equal(worker.messages[1].decision.random.after, decision.random.after);
});

test("Best AI exposes effective search settings without changing overrides", function () {
  const best = require("../computer-players/ai.js");
  const settings = best.getSearchParameters({
    rootWidth: 99, searchWidth: 3, searchDepth: 2, timeBudgetMs: 42, nodeBudgetOnly: false
  });
  assert.equal(settings.rootWidth, 8);
  assert.equal(settings.searchWidth, 3);
  assert.equal(settings.searchDepth, 6);
  assert.equal(settings.timeBudgetMs, 42);
  assert.equal(settings.nodeBudgetOnly, true);
});

test("the game search worker reports search and model loading failures", async function () {
  const worker = createWorker();
  worker.context.PunctRustPlayer.chooseAction = function () {
    throw new Error("search failed");
  };
  await worker.context.onmessage({ data: { state: {}, player: "white" } });
  assert.equal(worker.messages[0].error, "search failed");
  const unavailable = createWorker(async function () { return { ok: false, status: 503 }; });
  await unavailable.context.onmessage({ data: { state: {}, player: "white" } });
  assert.match(unavailable.messages[0].error, /Could not load the Best AI model.*503/);
  const missingWasm = createWorker(null, async function () { return { ok: false, status: 404 }; });
  await missingWasm.context.onmessage({ data: { state: {}, player: "white" } });
  assert.match(missingWasm.messages[0].error, /Could not load the Rust player.*404/);
  const invalidWasm = createWorker(null, async function () {
    return { ok: true, arrayBuffer: async function () { return new ArrayBuffer(8); } };
  });
  await invalidWasm.context.onmessage({ data: { state: {}, player: "white" } });
  assert.ok(invalidWasm.messages[0].error);
});

test("each decision records the model fetched for that search", async function () {
  let version = 0;
  let wasmLoads = 0;
  const worker = createWorker(async function () {
    const model = structuredClone(bestModel);
    model.hiddenWeights[0][7] = ++version;
    return { ok: true, json: async function () { return { model: model }; } };
  }, async function (url, options) {
    assert.equal(options.cache, "no-cache");
    wasmLoads += 1;
    return { ok: true, arrayBuffer: async function () {
      return wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
    } };
  });
  worker.context.PunctRustPlayer.chooseAction =
    function () { return { type: "place" }; };
  await worker.context.onmessage({ data: { state: {}, player: "white" } });
  await worker.context.onmessage({ data: { state: {}, player: "black" } });
  assert.equal(worker.messages[0].decision.model.hiddenWeights[0][7], 1);
  assert.equal(worker.messages[1].decision.model.hiddenWeights[0][7], 2);
  assert.equal(wasmLoads, 1);
});

test("the browser Rust search matches the Node Rust player with an updated model", async function () {
  const model = structuredClone(bestModel);
  model.hiddenWeights[0][7] = -175.17;
  const worker = createWorker(async function () {
    return { ok: true, json: async function () { return { model: model }; } };
  });
  worker.context.crypto = { getRandomValues: function (array) { array[0] = 123; return array; } };
  const state = worker.context.PunctGame.createInitialState();
  const random = require("../tournament.js").createRandom(123);
  let summary;
  const reference = require("../prototypes/rust-forcing/player.js").chooseAction(state, "white", {
    model: model, random: random, onDecision: function (value) { summary = value; }
  });
  await worker.context.onmessage({ data: { state: state, player: "white" } });
  assert.equal(worker.messages[0].error, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(worker.messages[0].action)), reference);
  assert.deepEqual(JSON.parse(JSON.stringify(worker.messages[0].decision.summary)), summary);
  assert.equal(worker.messages[0].decision.random.after, random.getState());
});

test("promoted Best AI decisions replay in Node and the browser worker", async function () {
  const Game = require("../game.js");
  const BestAi = require("../computer-players/ai.js");
  const Rust = require("../prototypes/rust-forcing/player.js");
  const before = require("./fixtures/forcing-games.js").FORCED_WIN.slice(0, 28);
  const state = Game.loadGameState(Game.createGameState(before));
  const random = require("../tournament.js").createRandom(1);
  let summary;
  const action = Rust.chooseAction(state, state.turn, {
    model: bestModel, random: random, onDecision: function (value) { summary = value; }
  });
  assert.equal(summary.forcingThreat.status, "confirmed");
  const input = {
    before: before, played: action,
    decision: {
      playerId: BestAi.id, aiCodeVersion: BestAi.codeVersion, model: bestModel,
      searchParameters: BestAi.getSearchParameters(), summary: summary,
      random: { before: 1, after: random.getState() }
    }
  };
  assert.equal(require("../decision-analysis.js").replayDecision(input).status, "reproduced");

  const root = path.join(__dirname, "..");
  const messages = [];
  let wasmLoads = 0;
  const context = vm.createContext({
    performance: performance, ArrayBuffer: ArrayBuffer,
    fetch: async function (url) {
      assert.equal(url, "/prototypes/rust-forcing/punct_player.wasm");
      wasmLoads += 1;
      return { ok: true, arrayBuffer: async function () {
        return wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength);
      } };
    },
    postMessage: function (message) { messages.push(message); }
  });
  context.self = context;
  context.importScripts = function (...files) {
    files.forEach(function (file) {
      vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), context, { filename: file });
    });
  };
  vm.runInContext(fs.readFileSync(path.join(root, "decision-replay-worker.js"), "utf8"), context);
  await context.onmessage({ data: input });
  assert.equal(messages[0].error, undefined);
  assert.equal(messages[0].result.status, "reproduced");
  assert.equal(wasmLoads, 1);
  const oldRandom = require("../tournament.js").createRandom(1);
  let oldSummary;
  const oldOptions = { experimentalRootAll: false, experimentalRootWidth: 4 };
  const oldAction = Rust.chooseAction(state, state.turn, Object.assign({}, oldOptions, {
    model: bestModel, random: oldRandom, onDecision: function (value) { oldSummary = value; }
  }));
  const oldSettings = BestAi.getSearchParameters(oldOptions);
  delete oldSettings.rootAll;
  const oldInput = {
    before: before, played: oldAction,
    decision: {
      playerId: BestAi.id, aiCodeVersion: "best-ai-implementation-6", model: bestModel,
      searchParameters: oldSettings, summary: oldSummary,
      random: { before: 1, after: oldRandom.getState() }
    }
  };
  await context.onmessage({ data: oldInput });
  assert.equal(messages[1].error, undefined);
  assert.equal(messages[1].result.status, "reproduced");
  assert.equal(wasmLoads, 1);
});

test("the game search worker takes an immediate win without sampled search", async function () {
  const worker = createWorker();
  const game = worker.context.PunctGame;
  const actions = require("./fixtures/forcing-games.js").RACE;
  const state = game.loadGameState(game.createGameState(actions));
  const player = state.turn;
  worker.context.crypto = { getRandomValues: function (array) { array[0] = 123; return array; } };
  const random = require("../tournament.js").createRandom(123);
  let summary;
  const reference = require("../computer-players/ai.js").chooseAction(state, player, {
    random: random, onDecision: function (value) { summary = value; }
  });
  await worker.context.onmessage({ data: { state: state, player: player } });
  assert.equal(worker.messages.length, 1);
  assert.equal(worker.messages[0].error, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(worker.messages[0].action)), reference);
  assert.deepEqual(JSON.parse(JSON.stringify(worker.messages[0].decision.summary)), summary);
  assert.equal(worker.messages[0].decision.random.after, random.getState());
  assert.equal(worker.messages[0].decision.summary.selection.neuralRank, null);
  assert.equal(worker.messages[0].decision.summary.selection.inOriginalShortlist, null);
  assert.equal(worker.messages[0].decision.summary.selection.tacticalOverride, "immediate-win");
  assert.equal(game.applyAction(state, worker.messages[0].action, player).valid, true);
  assert.equal(state.winner, player);
});
