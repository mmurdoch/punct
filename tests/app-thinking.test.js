"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const Game = require("../game.js");
const ComputerPlayers = require("../computer-players/index.js");

function createApp(startingPlayer) {
  const elements = new Map();
  const timers = new Map();
  const intervals = new Map();
  const workers = [];
  const records = [];
  let nextTimer = 0;
  let now = 0;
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
      saveRecord: function (record) { records.push(record); return Promise.resolve(); }
    },
    sessionStorage: { getItem: function () { return null; }, setItem: function () {} },
    performance: { now: function () { return now; } },
    setTimeout: function (callback) { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout: function (id) { timers.delete(id); },
    setInterval: function (callback) { intervals.set(++nextTimer, callback); return nextTimer; },
    clearInterval: function (id) { intervals.delete(id); }
  };
  class Worker {
    constructor() { workers.push(this); }
    postMessage(message) { this.message = message; }
    terminate() { this.terminated = true; }
  }
  document.getElementById("white-player").value = "human";
  document.getElementById("black-player").value = "human";
  document.getElementById("ai-thinking").hidden = true;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8"),
    { document: document, window: window, Worker: Worker });
  return {
    elements: elements,
    workers: workers,
    records: records,
    advanceClock: function (milliseconds) {
      now += milliseconds;
      for (const callback of intervals.values()) callback();
    },
    activeIntervals: function () { return intervals.size; },
    runTimer: function () {
      const [id, callback] = timers.entries().next().value;
      timers.delete(id);
      return callback();
    }
  };
}

test("thinking indicator follows pause, resume, and worker errors", async function () {
  const app = createApp();
  const white = app.elements.get("white-player");
  const black = app.elements.get("black-player");
  const thinking = app.elements.get("ai-thinking");
  const control = app.elements.get("ai-control");
  assert.equal(thinking.hidden, true);
  black.value = "ai";
  black.events.change();
  white.value = "ai";
  white.events.change();
  assert.equal(thinking.hidden, false);
  assert.equal(app.elements.get("ai-thinking-time").textContent, "0s");
  const firstTurn = app.runTimer();
  app.advanceClock(2500);
  assert.equal(app.elements.get("ai-thinking-time").textContent, "2s");
  control.events.click();
  await firstTurn;
  assert.equal(app.workers[0].terminated, true);
  assert.equal(thinking.hidden, true);
  assert.equal(app.activeIntervals(), 0);
  control.events.click();
  assert.equal(thinking.hidden, false);
  assert.equal(app.elements.get("ai-thinking-time").textContent, "0s");
  const secondTurn = app.runTimer();
  app.advanceClock(5100);
  assert.equal(app.elements.get("ai-thinking-time").textContent, "5s");
  app.workers[1].onmessage({ data: { error: "search failed" } });
  await secondTurn;
  assert.equal(thinking.hidden, true);
  assert.equal(app.activeIntervals(), 0);
  assert.match(app.elements.get("status-message").textContent, /search failed/);
});

test("thinking indicator hides after an AI move and on a new human game", async function () {
  const app = createApp("black");
  const white = app.elements.get("white-player");
  const black = app.elements.get("black-player");
  const thinking = app.elements.get("ai-thinking");
  black.value = "ai";
  black.events.change();
  const turn = app.runTimer();
  const position = Game.createInitialState();
  position.turn = "black";
  const action = { type: "place", pieceId: position.inventory.black[0], anchor: { q: -5, r: 0 }, orientation: 0 };
  assert.equal(Game.validateAction(position, action, "black").valid, true);
  app.workers[0].onmessage({ data: { action: action } });
  await turn;
  assert.equal(thinking.hidden, true);
  assert.equal(app.activeIntervals(), 0);
  white.value = "ai";
  white.events.change();
  assert.equal(thinking.hidden, false);
  black.value = "human";
  white.value = "human";
  white.events.change();
  assert.equal(thinking.hidden, true);
  assert.equal(app.activeIntervals(), 0);
});

test("thinking time resets for consecutive computer turns", async function () {
  const app = createApp();
  app.elements.get("black-player").value = "ai";
  app.elements.get("white-player").value = "ai";
  app.elements.get("white-player").events.change();
  const turn = app.runTimer();
  app.advanceClock(4200);
  assert.equal(app.elements.get("ai-thinking-time").textContent, "4s");
  const position = Game.createInitialState();
  const action = { type: "place", pieceId: position.inventory.white[0], anchor: { q: -5, r: 0 }, orientation: 0 };
  app.workers[0].onmessage({ data: { action: action } });
  await turn;
  assert.equal(app.elements.get("ai-thinking").hidden, false);
  assert.equal(app.elements.get("ai-thinking-time").textContent, "0s");
  assert.equal(app.activeIntervals(), 1);
  app.advanceClock(1000);
  assert.equal(app.elements.get("ai-thinking-time").textContent, "1s");
});

test("changing players cancels an active search and starts the new game", async function () {
  const app = createApp();
  const white = app.elements.get("white-player");
  const thinking = app.elements.get("ai-thinking");
  white.value = "ai";
  white.events.change();
  const oldTurn = app.runTimer();
  white.value = "human";
  white.events.change();
  await oldTurn;
  assert.equal(app.workers[0].terminated, true);
  assert.equal(thinking.hidden, true);
});

test("either color can use the saved finalist and records identify the AI side", async function () {
  for (const color of ["white", "black"]) {
    const app = createApp(color);
    const select = app.elements.get(color + "-player");
    select.value = "ai";
    select.events.change();
    assert.equal(app.elements.get("ai-control").hidden, true);
    const turn = app.runTimer();
    assert.equal(app.workers[0].message.player, color);
    const position = Game.createInitialState();
    position.turn = color;
    const action = { type: "place", pieceId: position.inventory[color][0], anchor: { q: -5, r: 0 }, orientation: 0 };
    app.workers[0].onmessage({ data: { action: action } });
    await turn;
    await new Promise(function (resolve) { setImmediate(resolve); });
    assert.equal(app.records[0].mode, "human-ai");
    assert.equal(app.records[0].aiVersion, color + ":connection-neural-normalized-search-4-6-1000");
    assert.match(app.records[0].players[color], /Best AI/);
    assert.equal(app.records[0].players[color === "white" ? "black" : "white"], "human");
    assert.equal(app.records[0].actions[0].controller, "computer");
  }
});
