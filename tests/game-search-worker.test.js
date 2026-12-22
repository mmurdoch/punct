"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const bestModel = require("../computer-players/normalized-baseline-search.js").getModel();

function createWorker(fetchModel) {
  const root = path.join(__dirname, "..");
  const messages = [];
  const context = vm.createContext({
    performance: performance,
    fetch: fetchModel || async function () {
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
  worker.context.PunctComputerPlayerModules["connection-neural-search-1"].chooseAction =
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
});

test("the game search worker reports search and model loading failures", async function () {
  const worker = createWorker();
  worker.context.PunctComputerPlayerModules["connection-neural-search-1"].chooseAction = function () {
    throw new Error("search failed");
  };
  await worker.context.onmessage({ data: { state: {}, player: "white" } });
  assert.equal(worker.messages[0].error, "search failed");
  const unavailable = createWorker(async function () { return { ok: false, status: 503 }; });
  await unavailable.context.onmessage({ data: { state: {}, player: "white" } });
  assert.match(unavailable.messages[0].error, /Could not load the Best AI model.*503/);
});

test("the game search worker takes an immediate win without sampled search", async function () {
  const worker = createWorker();
  const game = worker.context.PunctGame;
  const state = game.createInitialState();
  state.turn = "black";
  [
    "-7,7", "-6,7", "-5,6", "-4,5", "-3,4", "-2,3", "-1,2", "0,1",
    "1,0", "2,-1", "3,-2", "4,-3", "5,-4", "6,-5", "7,-6", "8,-7"
  ].forEach(function (cellKey, index) {
    state.stacks[cellKey].push({ id: "black-path-" + index, owner: "black", level: 0 });
  });
  await worker.context.onmessage({ data: { state: state, player: "black" } });
  assert.equal(worker.messages.length, 1);
  assert.equal(worker.messages[0].error, undefined);
  assert.equal(game.applyAction(state, worker.messages[0].action, "black").valid, true);
  assert.equal(state.winner, "black");
});
