"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function createWorker() {
  const root = path.join(__dirname, "..");
  const messages = [];
  const context = vm.createContext({
    performance: performance,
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

test("the game search worker dispatches the saved finalist and returns its action", function () {
  const worker = createWorker();
  const position = { turn: "white" };
  const action = { type: "place" };
  let received;
  worker.context.PunctComputerPlayerModules["connection-neural-search-1"].chooseAction =
    function (state, player, options) {
      received = { state: state, player: player, options: options };
      return action;
    };
  worker.context.onmessage({ data: { state: position, player: "white" } });
  assert.equal(received.state, position);
  assert.equal(received.player, "white");
  assert.equal(received.options.searchDepth, 6);
  assert.equal(received.options.nodeLimit, 1000);
  assert.equal(worker.messages[0].action, action);
});

test("the game search worker reports search failures", function () {
  const worker = createWorker();
  worker.context.PunctComputerPlayerModules["connection-neural-search-1"].chooseAction = function () {
    throw new Error("search failed");
  };
  worker.context.onmessage({ data: { state: {}, player: "white" } });
  assert.equal(worker.messages[0].error, "search failed");
});

test("the game search worker takes an immediate win without sampled search", function () {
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
  worker.context.onmessage({ data: { state: state, player: "black" } });
  assert.equal(worker.messages.length, 1);
  assert.equal(worker.messages[0].error, undefined);
  assert.equal(game.applyAction(state, worker.messages[0].action, "black").valid, true);
  assert.equal(state.winner, "black");
});
