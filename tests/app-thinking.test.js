"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const Game = require("../game.js");
const ComputerPlayers = require("../computer-players/index.js");

function createApp(startingPlayer, request) {
  const elements = new Map();
  const timers = new Map();
  const workers = [];
  let nextTimer = 0;
  function element() {
    return {
      hidden: false, value: "", textContent: "", children: [], events: {},
      classList: { add: function () {}, toggle: function () {} },
      setAttribute: function () {},
      appendChild: function (child) { this.children.push(child); },
      replaceChildren: function () { this.children = []; },
      addEventListener: function (name, handler) { this.events[name] = handler; }
    };
  }
  const document = {
    getElementById: function (id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    createElement: element,
    createElementNS: element
  };
  const game = Object.assign({}, Game, {
    createInitialState: function () {
      const state = Game.createInitialState();
      state.turn = startingPlayer || "white";
      return state;
    }
  });
  const window = {
    PunctGame: game,
    PunctComputerPlayers: ComputerPlayers,
    PunctStorage: {
      migrateLegacyStorage: function () { return Promise.resolve(); },
      saveRecord: function () { return Promise.resolve(); },
      request: request
    },
    sessionStorage: { getItem: function () { return null; }, setItem: function () {} },
    setTimeout: function (callback) { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout: function (id) { timers.delete(id); }
  };
  class Worker {
    constructor() { workers.push(this); }
    postMessage() {}
    terminate() { this.terminated = true; }
  }
  document.getElementById("game-mode").value = "human-human";
  document.getElementById("ai-thinking").hidden = true;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"),
    { document: document, window: window, Worker: Worker });
  return {
    elements: elements,
    workers: workers,
    runTimer: function () {
      const [id, callback] = timers.entries().next().value;
      timers.delete(id);
      return callback();
    }
  };
}

test("thinking indicator follows pause, resume, and worker errors", async function () {
  const app = createApp();
  const mode = app.elements.get("game-mode");
  const thinking = app.elements.get("ai-thinking");
  const control = app.elements.get("ai-control");
  assert.equal(thinking.hidden, true);
  app.elements.get("white-computer-player").value = "connection-neural-normalized-search-4-6-1000";
  mode.value = "ai-ai";
  mode.events.change();
  assert.equal(thinking.hidden, false);
  const firstTurn = app.runTimer();
  control.events.click();
  await firstTurn;
  assert.equal(app.workers[0].terminated, true);
  assert.equal(thinking.hidden, true);
  control.events.click();
  assert.equal(thinking.hidden, false);
  const secondTurn = app.runTimer();
  app.workers[1].onmessage({ data: { error: "search failed" } });
  await secondTurn;
  assert.equal(thinking.hidden, true);
  assert.match(app.elements.get("status-message").textContent, /search failed/);
});

test("thinking indicator hides after an AI move and on a new human game", async function () {
  const app = createApp("black");
  const mode = app.elements.get("game-mode");
  const thinking = app.elements.get("ai-thinking");
  app.elements.get("black-computer-player").value = "connection-neural-normalized-search-4-6-1000";
  mode.value = "human-ai";
  mode.events.change();
  const turn = app.runTimer();
  const position = Game.createInitialState();
  position.turn = "black";
  const action = { type: "place", pieceId: position.inventory.black[0], anchor: { q: -5, r: 0 }, orientation: 0 };
  assert.equal(Game.validateAction(position, action, "black").valid, true);
  app.workers[0].onmessage({ data: { action: action } });
  await turn;
  assert.equal(thinking.hidden, true);
  mode.value = "ai-ai";
  mode.events.change();
  assert.equal(thinking.hidden, false);
  mode.value = "human-human";
  mode.events.change();
  assert.equal(thinking.hidden, true);
});

test("an obsolete model request cannot hide a new game's thinking indicator", async function () {
  let rejectRequest;
  const app = createApp("white", function () {
    return new Promise(function (resolve, reject) { rejectRequest = reject; });
  });
  const mode = app.elements.get("game-mode");
  const white = app.elements.get("white-computer-player");
  const thinking = app.elements.get("ai-thinking");
  white.value = "connection-neural-1";
  mode.value = "ai-ai";
  mode.events.change();
  const oldTurn = app.runTimer();
  white.value = "connection-neural-normalized-search-4-6-1000";
  white.events.change();
  assert.equal(thinking.hidden, false);
  rejectRequest(new Error("obsolete request"));
  await oldTurn;
  assert.equal(thinking.hidden, false);
  assert.doesNotMatch(app.elements.get("status-message").textContent, /obsolete request/);
});
