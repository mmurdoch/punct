"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const Game = require("../game.js");
const ComputerPlayers = require("../computer-players/index.js");
const Feedback = require("../feedback.js");

function createApp(startingPlayer, finishOnMove, live, reducedMotion) {
  const elements = new Map();
  const timers = new Map();
  const intervals = new Map();
  const workers = [];
  const suggestionWorkers = [];
  const records = [];
  const animations = [];
  let clipboard = "";
  let nextTimer = 0;
  let now = 0;
  function element() {
    return {
      hidden: false, value: "", textContent: "", children: [], events: {}, attributes: {}, scrollTop: 0,
      classList: { add: function () {}, toggle: function () {} },
      setAttribute: function (name, value) { this.attributes[name] = value; },
      get nextSibling() {
        if (!this.parentNode) return null;
        const siblings = this.parentNode.children;
        return siblings[siblings.indexOf(this) + 1] || null;
      },
      appendChild: function (child) {
        if (child.parentNode) {
          const siblings = child.parentNode.children;
          siblings.splice(siblings.indexOf(child), 1);
        }
        this.children.push(child);
        child.parentNode = this;
      },
      insertBefore: function (child, next) {
        if (child.parentNode) {
          const siblings = child.parentNode.children;
          siblings.splice(siblings.indexOf(child), 1);
        }
        this.children.splice(this.children.indexOf(next), 0, child);
        child.parentNode = this;
      },
      replaceChildren: function () {
        this.children.forEach(function (child) { child.parentNode = null; });
        this.children = [];
        this.scrollTop = 0;
      },
      getBoundingClientRect: function () {
        const top = this.parentNode ? this.parentNode.children.indexOf(this) * 20 - this.parentNode.scrollTop : 0;
        return { top: top, bottom: top + (this.parentNode ? 20 : 40) };
      },
      contains: function (child) { return this.children.includes(child); },
      focus: function () { this.focused = true; },
      animate: function (frames, options) {
        const effect = { element: this, frames: frames, options: options };
        animations.push(effect);
        return effect;
      },
      addEventListener: function (name, handler) { this.events[name] = handler; }
    };
  }
  const document = {
    events: {},
    body: element(),
    addEventListener: function (name, handler) { this.events[name] = handler; },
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
    },
    applyAction: function (state, action, player) {
      const result = Game.applyAction(state, action, player);
      if (result.valid && finishOnMove) {
        state.winner = player;
        state.result = "White wins";
      }
      return result;
    },
    getOutcome: function (state) {
      if (finishOnMove && state.result) return { winner: state.winner, result: state.result };
      return Game.getOutcome(state);
    }
  });
  const window = {
    PunctGame: game,
    PunctFeedback: Feedback,
    PunctComputerPlayers: ComputerPlayers,
    PunctStorage: {
      migrateLegacyStorage: function () { return Promise.resolve(); },
      saveRecord: function (record) { records.push(record); return Promise.resolve(); },
      request: live && function (url, options) {
        if (url.includes("/annotations")) {
          return live.annotationRequest
            ? live.annotationRequest(url, options)
            : Promise.resolve({ annotations: [] });
        }
        return live.request(url, options);
      }
    },
    location: { search: live ? live.search : "" },
    matchMedia: function () { return { matches: !!reducedMotion }; },
    confirm: function () { return true; },
    navigator: { clipboard: { writeText: async function (text) { clipboard = text; } } },
    sessionStorage: { getItem: function () { return null; }, setItem: function () {} },
    performance: { now: function () { return now; } },
    setTimeout: function (callback) { timers.set(++nextTimer, callback); return nextTimer; },
    clearTimeout: function (id) { timers.delete(id); },
    setInterval: function (callback) { intervals.set(++nextTimer, callback); return nextTimer; },
    clearInterval: function (id) { intervals.delete(id); },
    events: {},
    addEventListener: function (name, handler) { this.events[name] = handler; }
  };
  class Worker {
    constructor(url, options) {
      (options && options.name === "suggested-move" ? suggestionWorkers : workers).push(this);
    }
    postMessage(message) { this.message = message; }
    terminate() { this.terminated = true; }
  }
  document.getElementById("white-player").value = "human";
  document.getElementById("black-player").value = "human";
  document.getElementById("ai-thinking").hidden = true;
  document.getElementById("human-thinking").hidden = true;
  const context = vm.createContext(
    { document: document, window: window, Worker: Worker, URLSearchParams: URLSearchParams });
  ["board.js", "app.js"].forEach(function (file) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), context);
  });
  return {
    window: window,
    elements: elements,
    document: document,
    workers: workers,
    suggestionWorkers: suggestionWorkers,
    records: records,
    animations: animations,
    clipboard: function () { return clipboard; },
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

function chooseBoardSpace(app, cellKey, keyboard) {
  const event = {
    target: { closest: function () { return { getAttribute: function () { return cellKey; } }; } },
    key: "Enter",
    preventDefault: function () {}
  };
  app.elements.get("board").events[keyboard ? "keydown" : "click"](event);
}

test("suggestions search automatically, preview on hover or focus, and make the move", async function () {
  const app = createApp();
  const action = { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 };
  const panel = app.elements.get("suggestion-panel");
  const move = app.elements.get("suggestion-move");
  const board = app.elements.get("board");
  function preview() {
    return board.children.find(function (child) { return child.attributes.class === "piece-preview physical-piece"; });
  }
  const worker = app.suggestionWorkers[0];
  assert.equal(worker.message.player, "white");
  assert.equal(app.elements.get("suggestion-status").textContent, "Thinking...");
  panel.open = true;
  worker.onmessage({ data: { action: action, decision: { summary: { selection: {} } } } });
  assert.equal(worker.terminated, true);
  assert.match(move.textContent, /^Place a straight piece/);
  assert.match(app.elements.get("suggestion-explanation").textContent, /^This move reduces the spaces needed to connect your line/);
  assert.equal(app.elements.get("suggestion-make").hidden, false);
  assert.equal(preview(), undefined);
  move.events.mouseenter();
  assert.ok(preview());
  move.events.mouseleave();
  assert.equal(preview(), undefined);
  move.events.focus();
  assert.ok(preview());
  move.events.blur();
  assert.equal(preview(), undefined);
  assert.equal(app.elements.get("history-count").textContent, "0");
  app.elements.get("suggestion-make").events.click();
  await app.elements.get("copy-game-state").events.click();
  assert.deepEqual(JSON.parse(app.clipboard()).actions, [action]);
  assert.equal(app.elements.get("suggestion-make").hidden, true);
  assert.equal(move.textContent, "");
  assert.equal(app.suggestionWorkers[1].message.player, "black");
});

test("suggestion searches continue when closed, cancel for new positions, and report failures", function () {
  const app = createApp();
  const panel = app.elements.get("suggestion-panel");
  const stale = app.suggestionWorkers[0];
  panel.open = false;
  panel.events.toggle();
  assert.equal(stale.terminated, undefined);
  app.elements.get("new-game-top").events.click();
  assert.equal(stale.terminated, true);
  stale.onmessage({ data: { action: { type: "bad" } } });
  assert.equal(app.elements.get("suggestion-move").textContent, "");
  app.suggestionWorkers[1].onmessage({ data: { error: "model unavailable" } });
  assert.match(app.elements.get("suggestion-status").textContent, /model unavailable/);
  app.elements.get("new-game-top").events.click();
  app.suggestionWorkers[2].onmessage({ data: { action: { type: "bad" } } });
  assert.match(app.elements.get("suggestion-status").textContent, /Suggestion failed/);
  assert.equal(app.elements.get("suggestion-make").hidden, true);
});

test("moving suggestion reports center control and preserves an existing draft while previewing", async function () {
  const app = createApp();
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 }
  ];
  const action = { type: "move", pieceId: "W-line-middle-0", anchor: { q: 0, r: 2 }, orientation: 0 };
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
  app.elements.get("load-game-state").events.click();
  const worker = app.suggestionWorkers[1];
  worker.onmessage({ data: { action: action } });
  assert.match(app.elements.get("suggestion-move").textContent, /^Move a straight piece from PÜNCT/);
  assert.equal(app.elements.get("suggestion-explanation").textContent,
    "This move increases your central-hexagon control from 0 to 2.");
  chooseBoardSpace(app, "-5,2");
  app.elements.get("reserve-list").children[0].events.click();
  assert.equal(app.elements.get("confirm-action").disabled, false);
  app.elements.get("suggestion-panel").open = true;
  app.elements.get("suggestion-move").events.mouseenter();
  app.elements.get("suggestion-move").events.mouseleave();
  assert.equal(app.elements.get("confirm-action").disabled, false);
  app.elements.get("suggestion-make").events.click();
  await app.elements.get("copy-game-state").events.click();
  assert.deepEqual(JSON.parse(app.clipboard()).actions, actions.concat([action]));
});

test("suggestions cannot be played during replay or after game over", function () {
  const app = createApp(null, true);
  const make = app.elements.get("suggestion-make");
  chooseBoardSpace(app, "-5,0");
  app.elements.get("reserve-list").children[0].events.click();
  app.elements.get("confirm-action").events.click();
  assert.equal(app.suggestionWorkers[0].terminated, true);
  assert.equal(make.hidden, true);
  app.elements.get("history-previous").events.click();
  assert.equal(make.hidden, true);
  app.elements.get("new-game-top").events.click();
  app.elements.get("white-player").value = "ai";
  app.elements.get("white-player").events.change();
  assert.equal(make.hidden, true);
  const archive = createApp(null, false, {
    search: "?record=missing",
    request: function () { return Promise.reject(new Error("not found")); }
  });
  assert.equal(archive.elements.get("suggestion-panel").hidden, true);
});

test("suggestions continue searching during replay and restore errors on return", function () {
  const app = createApp();
  chooseBoardSpace(app, "-5,0");
  app.elements.get("reserve-list").children[0].events.click();
  app.elements.get("confirm-action").events.click();
  const worker = app.suggestionWorkers[1];
  app.elements.get("history-previous").events.click();
  assert.equal(worker.terminated, undefined);
  assert.match(app.elements.get("suggestion-status").textContent, /Return to live/);
  worker.onmessage({ data: { error: "model unavailable" } });
  app.elements.get("history-last").events.click();
  assert.match(app.elements.get("suggestion-status").textContent, /model unavailable/);
});

test("board key highlights the displayed position and follows replay", function () {
  const app = createApp();
  const board = app.elements.get("board");
  const whiteConnection = app.elements.get("white-connection");
  const blackConnection = app.elements.get("black-connection");
  const whitePlaceable = app.elements.get("white-placeable");
  const blackPlaceable = app.elements.get("black-placeable");
  const whiteCenter = app.elements.get("white-center");
  const blackCenter = app.elements.get("black-center");
  function highlights() {
    const group = board.children.find(function (child) { return child.attributes.class === "key-highlights"; });
    return group ? group.children.map(function (child) { return child.attributes["data-cell"]; }) : null;
  }
  assert.equal(whiteConnection.textContent, "17");
  assert.equal(whiteCenter.textContent, "0");
  whiteConnection.events.mouseenter();
  assert.equal(highlights().length, Game.BOARD.length);
  whiteConnection.events.mouseleave();
  assert.equal(highlights(), null);
  blackConnection.events.mouseenter();
  assert.equal(highlights().length, Game.BOARD.length);
  blackConnection.events.mouseleave();
  for (const button of [whitePlaceable, blackPlaceable]) {
    assert.equal(button.textContent, "17");
    button.events.mouseenter();
    assert.ok(highlights().length > 17);
    assert.ok(highlights().every(function (key) { return !Game.CENTER[key]; }));
    button.events.mouseleave();
  }

  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "move", pieceId: "W-line-middle-0", anchor: { q: 0, r: 2 }, orientation: 0 },
    { type: "move", pieceId: "B-line-middle-0", anchor: { q: -2, r: 0 }, orientation: 0 }
  ];
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
  app.elements.get("load-game-state").events.click();
  const state = Game.loadGameState(Game.createGameState(actions));
  const center = Object.keys(Game.CENTER).filter(function (key) { return Game.visibleOwner(state, key) === "white"; });
  const blackCells = Object.keys(Game.CENTER).filter(function (key) { return Game.visibleOwner(state, key) === "black"; });
  const placeable = Game.shortestConnection(state, "white", true);
  assert.ok(center.length > 0);
  assert.ok(blackCells.length > 0);
  assert.equal(whitePlaceable.textContent, String(placeable.count));
  whitePlaceable.events.mouseenter();
  assert.deepEqual(highlights().sort(), placeable.cells.sort());
  whitePlaceable.events.mouseleave();
  assert.equal(whiteCenter.textContent, String(center.length));
  assert.match(whiteCenter.attributes["aria-label"], new RegExp(": " + center.length));
  whiteCenter.events.focus();
  assert.deepEqual(highlights().sort(), center.sort());
  app.elements.get("history-previous").events.click();
  assert.deepEqual(highlights().sort(), center.sort());
  app.elements.get("history-previous").events.click();
  assert.equal(whiteCenter.textContent, "0");
  assert.deepEqual(highlights(), []);
  const replay = Game.loadGameState(Game.createGameState(actions.slice(0, 2)));
  assert.equal(whitePlaceable.textContent, String(Game.shortestConnection(replay, "white", true).count));
  app.elements.get("history-next").events.click();
  assert.deepEqual(highlights().sort(), center.sort());
  app.elements.get("history-next").events.click();
  whiteCenter.events.blur();
  assert.equal(highlights(), null);
  blackCenter.events.mouseenter();
  assert.equal(blackCenter.textContent, String(blackCells.length));
  assert.deepEqual(highlights().sort(), blackCells.sort());
  whiteConnection.events.focus();
  assert.ok(highlights().length >= Number(whiteConnection.textContent));
  whiteConnection.events.blur();
  assert.deepEqual(highlights().sort(), blackCells.sort());
  blackCenter.events.mouseleave();
});

test("reserve placements work in either selection order", async function () {
  for (const boardFirst of [true, false]) {
    const app = createApp();
    if (boardFirst) chooseBoardSpace(app, "-5,0", true);
    app.elements.get("reserve-list").children[0].events.click();
    if (!boardFirst) chooseBoardSpace(app, "-5,0");
    assert.equal(app.elements.get("confirm-action").disabled, false);
    assert.equal(app.elements.get("history-count").textContent, "0");
    app.elements.get("confirm-action").events.click();
    await app.elements.get("copy-game-state").events.click();
    const actions = JSON.parse(app.clipboard()).actions;
    assert.equal(actions.length, 1);
    assert.equal(actions[0].type, "place");
    assert.deepEqual(actions[0].anchor, { q: -5, r: 0 });
  }
});

test("board-first selection validates the space and allows retrying or cancelling", function () {
  const app = createApp();
  chooseBoardSpace(app, "-5,0");
  chooseBoardSpace(app, "0,0");
  app.elements.get("reserve-list").children[0].events.click();
  assert.equal(app.elements.get("confirm-action").disabled, true);
  assert.match(app.elements.get("status-message").textContent, /central hexagon/);
  chooseBoardSpace(app, "-5,0");
  assert.equal(app.elements.get("confirm-action").disabled, false);
  app.elements.get("cancel-action").events.click();
  chooseBoardSpace(app, "-5,0");
  assert.equal(app.elements.get("cancel-action").disabled, false);
  app.elements.get("cancel-action").events.click();
  app.elements.get("reserve-list").children[0].events.click();
  assert.equal(app.elements.get("confirm-action").disabled, true);
});

test("board-first placement finds a legal orientation at the edge", async function () {
  const app = createApp();
  chooseBoardSpace(app, "-8,2");
  app.elements.get("reserve-list").children[0].events.click();
  assert.equal(app.elements.get("confirm-action").disabled, false);
  app.elements.get("confirm-action").events.click();
  await app.elements.get("copy-game-state").events.click();
  const action = JSON.parse(app.clipboard()).actions[0];
  assert.deepEqual(action.anchor, { q: -8, r: 2 });
  assert.notEqual(action.orientation, 0);
  assert.equal(Game.validateAction(Game.createInitialState(), action, "white").valid, true);
});

test("board-first selections do not carry into a new game or history navigation", function () {
  const app = createApp();
  chooseBoardSpace(app, "-5,0");
  app.elements.get("new-game-top").events.click();
  app.elements.get("reserve-list").children[0].events.click();
  assert.equal(app.elements.get("confirm-action").disabled, true);
  chooseBoardSpace(app, "-5,0");
  app.elements.get("confirm-action").events.click();
  chooseBoardSpace(app, "5,0");
  app.elements.get("history-previous").events.click();
  app.elements.get("history-next").events.click();
  app.elements.get("reserve-list").children[0].events.click();
  assert.equal(app.elements.get("confirm-action").disabled, true);
});

test("an empty destination can be chosen before an uncovered board piece", async function () {
  const app = createApp();
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-1", anchor: { q: -5, r: 2 }, orientation: 0 }
  ];
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
  app.elements.get("load-game-state").events.click();
  chooseBoardSpace(app, "-3,5");
  chooseBoardSpace(app, "0,5");
  assert.equal(app.elements.get("confirm-action").disabled, false);
  app.elements.get("confirm-action").events.click();
  await app.elements.get("copy-game-state").events.click();
  const move = JSON.parse(app.clipboard()).actions[4];
  assert.equal(move.type, "move");
  assert.equal(move.pieceId, "W-line-middle-1");
  assert.deepEqual(move.anchor, { q: -3, r: 5 });
});

test("clicking an opponent's piece clears a pending space", function () {
  const app = createApp();
  const action = { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 };
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState([action]));
  app.elements.get("load-game-state").events.click();
  chooseBoardSpace(app, "-5,0");
  chooseBoardSpace(app, "3,2");
  assert.equal(app.elements.get("cancel-action").disabled, true);
  assert.match(app.elements.get("status-message").textContent, /piece of your color/);
  app.elements.get("reserve-list").children[0].events.click();
  assert.equal(app.elements.get("confirm-action").disabled, true);
});

test("saved game links replay records without creating or changing a game", async function () {
  const paths = [];
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", to: { anchor: { q: 3, r: 2 }, orientation: 0 } },
    { type: "place", pieceId: "B-line-middle-0", to: { anchor: { q: -5, r: 0 }, orientation: 0 } },
    { type: "place", pieceId: "W-line-middle-1", to: { anchor: { q: 0, r: 5 }, orientation: 0 } }
  ];
  const record = { id: "game / 1", actions: actions, status: "interrupted" };
  const app = createApp(null, false, {
    search: "?record=game%20%2F%201",
    request: function (url) { paths.push(url); return Promise.resolve(record); }
  });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.deepEqual(paths, ["/records/game%20%2F%201"]);
  assert.equal(app.elements.get("history-count").textContent, "3");
  assert.equal(app.elements.get("history-position").textContent, "Latest");
  assert.equal(app.elements.get("record-storage-status").textContent, "Read-only saved game.");
  assert.equal(app.elements.get("move-history").children[0].children[3].disabled, true);
  assert.equal(app.elements.get("undo-move").hidden, true);
  assert.equal(app.elements.get("continue-from-history").hidden, true);
  app.elements.get("history-previous").events.click();
  assert.equal(app.elements.get("history-position").textContent, "Ply 2 / 3");
  app.elements.get("history-last").events.click();
  assert.equal(app.elements.get("history-position").textContent, "Latest");
  await app.elements.get("copy-live-full-record").events.click();
  assert.deepEqual(JSON.parse(app.clipboard()), record);
  assert.equal(app.records.length, 0);
});

test("saved game viewer reports missing and invalid records", async function () {
  const app = createApp(null, false, {
    search: "?record=missing",
    request: function () { return Promise.reject(new Error("not found")); }
  });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.match(app.elements.get("record-storage-status").textContent, /not found/);
  assert.equal(app.elements.get("copy-live-game-state").disabled, true);
  assert.equal(app.records.length, 0);
  const invalid = createApp(null, false, {
    search: "?record=bad",
    request: function () { return Promise.resolve({ actions: [{ type: "bad" }] }); }
  });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.match(invalid.elements.get("record-storage-status").textContent, /could not be loaded/);
  assert.equal(invalid.records.length, 0);
});

test("questionable marks and optional notes persist, export, import, and can be removed", async function () {
  const app = createApp();
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 }
  ];
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
  app.elements.get("load-game-state").events.click();
  const history = app.elements.get("move-history");
  history.children[1].children[3].events.click();
  assert.equal(app.elements.get("history-annotation").hidden, false);
  assert.deepEqual(app.elements.get("history-note").children.map(function (option) { return option.value; }), [
    "", "Does not move towards a win", "Does not hinder opponent"
  ]);
  app.elements.get("history-note-save").events.click();
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(app.records[app.records.length - 1].actions[0].annotation.questionable, true);
  assert.equal(app.records[app.records.length - 1].actions[0].annotation.note, "");
  assert.match(history.children[1].children[2].textContent, /Questionable/);

  history.children[1].children[3].events.click();
  app.elements.get("history-note").value = "Does not move towards a win";
  app.elements.get("history-previous").events.click();
  assert.equal(app.elements.get("history-note").value, "Does not move towards a win");
  app.elements.get("history-note-save").events.click();
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(app.records[app.records.length - 1].actions[0].annotation.note, "Does not move towards a win");
  assert.match(history.children[1].children[2].textContent, /Does not move towards a win/);
  await app.elements.get("copy-full-record").events.click();
  const exported = JSON.parse(app.clipboard());
  assert.equal(exported.actions[0].annotation.note, "Does not move towards a win");
  await app.elements.get("copy-game-state").events.click();
  assert.equal(JSON.parse(app.clipboard()).actions[0].annotation, undefined);

  exported.actions[0].annotation.note = "Why not here?\n<test>";
  app.elements.get("game-state-text").value = JSON.stringify(exported);
  app.elements.get("load-game-state").events.click();
  assert.match(history.children[1].children[2].textContent, /Questionable: Why not here/);
  history.children[1].children[3].events.click();
  assert.equal(app.elements.get("history-note").value, "Why not here?\n<test>");
  assert.equal(app.elements.get("history-note").children[3].textContent, "Existing note: Why not here?\n<test>");
  app.elements.get("history-note-save").events.click();
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(app.records[app.records.length - 1].actions[0].annotation.note, "Why not here?\n<test>");
  history.children[1].children[3].events.click();
  app.elements.get("history-note-remove").events.click();
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(app.records[app.records.length - 1].actions[0].annotation, undefined);
  assert.doesNotMatch(history.children[1].children[2].textContent, /Questionable/);
});

test("good marks have no reason, and marks changed in a review replace older ones on return", async function () {
  const app = createApp();
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState([
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 }
  ]));
  app.elements.get("load-game-state").events.click();
  const history = app.elements.get("move-history");
  history.children[0].children[3].events.click();
  app.elements.get("history-assessment").value = "good";
  app.elements.get("history-assessment").events.change();
  assert.equal(app.elements.get("history-reason").hidden, true);
  app.elements.get("history-note").value = "Does not hinder opponent";
  app.elements.get("history-note-save").events.click();
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.match(history.children[0].children[2].textContent, / — Good move$/);

  const saved = app.records[app.records.length - 1];
  const review = JSON.parse(JSON.stringify(saved));
  review.actions[0].annotation = { assessment: "unsure", note: "" };
  review.actions[0].annotatedAt = "2999-01-01T00:00:00.000Z";
  review.actions[1].annotation = { questionable: true, note: "" };
  review.actions[1].annotatedAt = "2000-01-01T00:00:00.000Z";
  app.window.PunctStorage.request = async function (url) {
    assert.equal(url, "/records/" + saved.id);
    return review;
  };
  await app.window.events.focus();
  assert.match(history.children[1].children[2].textContent, / — Unsure$/);
  assert.match(history.children[0].children[2].textContent, / — Good move$/, "an older saved mark must not win");
});

test("replay highlights previous positions and animates moves in both directions, but not placements", function () {
  const app = createApp();
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-1", anchor: { q: -5, r: 2 }, orientation: 0 },
    { type: "move", pieceId: "W-line-middle-1", anchor: { q: 3, r: 2 }, orientation: 0 }
  ];
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
  app.elements.get("load-game-state").events.click();
  const board = app.elements.get("board");
  const previous = app.elements.get("history-previous");
  const next = app.elements.get("history-next");
  function piece(id) {
    return board.children.find(function (child) { return child.attributes["data-piece"] === id; });
  }
  const finalPath = piece("W-line-middle-1").children[0].attributes.d;
  assert.equal(next.disabled, true);
  previous.events.click();
  const earlierPath = piece("W-line-middle-1").children[0].attributes.d;
  assert.notEqual(earlierPath, finalPath);
  assert.equal(app.elements.get("history-position").textContent, "Ply 4 / 5");
  assert.equal(app.elements.get("turn-title").textContent, "White to move (replay)");
  assert.equal(app.animations.length, 1);
  assert.equal(app.animations[0].element.attributes["data-piece"], "W-line-middle-1");
  assert.match(app.animations[0].frames[0].transform, /translate\(-145\.492[0-9]*px, -84px\)/);
  assert.equal(board.children.find(function (child) {
    return child.attributes.class === "history-highlight";
  }).attributes["data-highlighted-piece"], "B-line-middle-1");
  assert.ok(app.elements.get("reserve-list").children.every(function (entry) { return entry.disabled; }));
  board.events.click({ target: { closest: function () {
    return { getAttribute: function () { return "0,5"; } };
  } } });
  assert.equal(app.elements.get("selected-piece-name").textContent, "");
  previous.events.click();
  assert.equal(piece("B-line-middle-1"), undefined);
  assert.equal(board.children.find(function (child) {
    return child.attributes.class === "history-highlight";
  }).attributes["data-highlighted-piece"], "W-line-middle-1");
  assert.equal(app.animations.length, 1);
  next.events.click();
  assert.equal(app.animations.length, 1);
  assert.equal(board.children.find(function (child) {
    return child.attributes.class === "history-highlight";
  }).attributes["data-highlighted-piece"], "B-line-middle-1");
  next.events.click();
  assert.equal(piece("W-line-middle-1").children[0].attributes.d, finalPath);
  assert.equal(app.animations.length, 3);
  assert.equal(app.animations[2].element.attributes["data-highlighted-piece"], "W-line-middle-1");
  assert.deepEqual(app.animations[1].frames, app.animations[2].frames);
  assert.equal(app.elements.get("history-position").textContent, "Live");
  assert.equal(next.disabled, true);
  app.elements.get("move-history").children[4].children[2].events.click();
  assert.equal(piece("W-line-middle-1"), undefined);
  assert.equal(app.elements.get("history-position").textContent, "Ply 1 / 5");
  previous.events.click();
  assert.equal(previous.disabled, true);
  assert.equal(piece("W-line-middle-0"), undefined);
  assert.equal(board.children.some(function (child) { return child.attributes.class === "history-highlight"; }), false);
  app.elements.get("new-game-top").events.click();
  assert.equal(app.elements.get("history-position").textContent, "Live");
  assert.equal(previous.disabled, true);
});

test("replay navigation reveals the current move and jumps to either end", function () {
  const app = createApp();
  const first = app.elements.get("history-first");
  const previous = app.elements.get("history-previous");
  const next = app.elements.get("history-next");
  const last = app.elements.get("history-last");
  const history = app.elements.get("move-history");
  assert.equal(first.disabled, true);
  assert.equal(last.disabled, true);

  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-1", anchor: { q: -5, r: 2 }, orientation: 0 },
    { type: "move", pieceId: "W-line-middle-1", anchor: { q: 3, r: 2 }, orientation: 0 }
  ];
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
  app.elements.get("load-game-state").events.click();
  previous.events.click();
  previous.events.click();
  assert.equal(history.scrollTop, 20);
  previous.events.click();
  assert.equal(history.scrollTop, 40);
  next.events.click();
  next.events.click();
  assert.equal(history.scrollTop, 20);

  first.events.click();
  assert.equal(app.elements.get("history-position").textContent, "Ply 1 / 5");
  assert.equal(history.scrollTop, 60);
  assert.equal(first.disabled, true);
  previous.events.click();
  assert.equal(app.elements.get("history-position").textContent, "Ply 0 / 5");
  assert.equal(first.disabled, false);
  first.events.click();
  assert.equal(app.elements.get("history-position").textContent, "Ply 1 / 5");
  last.events.click();
  assert.equal(app.elements.get("history-position").textContent, "Live");
  assert.equal(history.scrollTop, 0);
  assert.equal(last.disabled, true);
});

test("undo and continuing from history create a playable timeline and preserve the original record", async function () {
  const app = createApp();
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 }
  ];
  assert.equal(app.elements.get("undo-move").disabled, true);
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions, 123));
  app.elements.get("load-game-state").events.click();
  app.elements.get("move-history").children[2].children[3].events.click();
  app.elements.get("history-assessment").value = "good";
  app.elements.get("history-note-save").events.click();
  await app.elements.get("copy-full-record").events.click();
  const original = JSON.parse(app.clipboard());
  app.elements.get("undo-move").events.click();
  await app.elements.get("copy-full-record").events.click();
  let branch = JSON.parse(app.clipboard());
  assert.notEqual(branch.id, original.id);
  assert.equal(branch.originId, original.id);
  assert.equal(branch.actions.length, 2);
  assert.equal(branch.actions[0].annotation.assessment, "good");
  assert.equal(branch.random, undefined);
  assert.equal(app.elements.get("turn-title").textContent, "White to move");
  assert.equal(app.elements.get("history-position").textContent, "Live");
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.ok(app.records.some(function (record) {
    return record.id === original.id && record.status === "interrupted" && record.actions.length === 3;
  }));
  assert.ok(app.records.some(function (record) {
    return record.id === branch.id && record.status === "in-progress" && record.actions.length === 2;
  }));
  app.elements.get("history-previous").events.click();
  assert.equal(app.elements.get("undo-move").disabled, true);
  app.window.confirm = function () { return false; };
  app.elements.get("continue-from-history").events.click();
  assert.equal(app.elements.get("history-count").textContent, "2");
  assert.equal(app.elements.get("history-position").textContent, "Ply 1 / 2");
  app.elements.get("history-previous").events.click();
  app.window.confirm = function () { return true; };
  app.elements.get("continue-from-history").events.click();
  await app.elements.get("copy-full-record").events.click();
  branch = JSON.parse(app.clipboard());
  assert.equal(branch.actions.length, 0);
  assert.equal(app.elements.get("history-position").textContent, "Live");
  assert.equal(app.elements.get("turn-title").textContent, "White to move");
  app.elements.get("reserve-list").children[0].events.click();
  chooseBoardSpace(app, "-5,0");
  app.elements.get("confirm-action").events.click();
  await app.elements.get("copy-game-state").events.click();
  assert.equal(JSON.parse(app.clipboard()).actions.length, 1);
});

test("undo cancels an active AI search and a human move resumes the computer", async function () {
  const app = createApp();
  app.elements.get("black-player").value = "ai";
  app.elements.get("black-player").events.change();
  app.elements.get("reserve-list").children[0].events.click();
  chooseBoardSpace(app, "-5,0");
  app.elements.get("confirm-action").events.click();
  const turn = app.runTimer();
  const worker = app.workers[0];
  app.elements.get("undo-move").events.click();
  await turn;
  assert.equal(worker.terminated, true);
  worker.onmessage({ data: {
    action: { type: "place", pieceId: "B-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0 }
  } });
  assert.equal(app.elements.get("history-count").textContent, "0");
  assert.equal(app.elements.get("continue-from-history").disabled, false);
  app.elements.get("reserve-list").children[0].events.click();
  chooseBoardSpace(app, "-5,0");
  app.elements.get("confirm-action").events.click();
  assert.equal(app.elements.get("ai-thinking").hidden, false);
  const resumed = app.runTimer();
  assert.equal(app.workers[1].message.player, "black");
  app.workers[1].onmessage({ data: {
    action: { type: "place", pieceId: "B-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0 }
  } });
  await resumed;
  assert.equal(app.elements.get("history-count").textContent, "2");
  app.elements.get("undo-move").events.click();
  assert.equal(app.elements.get("turn-title").textContent, "Black to move");
  assert.equal(app.elements.get("ai-thinking").hidden, true);
  assert.equal(app.elements.get("continue-from-history").disabled, false);
  await app.elements.get("copy-full-record").events.click();
  const recordId = JSON.parse(app.clipboard()).id;
  app.elements.get("continue-from-history").events.click();
  await app.elements.get("copy-full-record").events.click();
  assert.equal(JSON.parse(app.clipboard()).id, recordId);
  assert.equal(app.elements.get("continue-from-history").disabled, true);
  assert.equal(app.elements.get("ai-thinking").hidden, false);
  const replayed = app.runTimer();
  app.workers[1].onmessage({ data: {
    action: { type: "place", pieceId: "B-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0 }
  } });
  await replayed;
  assert.equal(app.elements.get("history-count").textContent, "2");
});

test("a replacement human move resumes the computer after undo or continuing from history", async function () {
  for (const method of ["undo", "history"]) {
    const app = createApp();
    app.elements.get("black-player").value = "ai";
    app.elements.get("black-player").events.change();
    const actions = [
      { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
      { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 }
    ];
    app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
    app.elements.get("load-game-state").events.click();
    if (method === "undo") {
      app.elements.get("undo-move").events.click();
      assert.equal(app.elements.get("ai-thinking").hidden, true);
      app.elements.get("undo-move").events.click();
    } else {
      app.elements.get("history-previous").events.click();
      app.elements.get("history-previous").events.click();
      app.elements.get("continue-from-history").events.click();
    }
    assert.equal(app.elements.get("continue-from-history").disabled, method === "history");
    app.elements.get("reserve-list").children[0].events.click();
    chooseBoardSpace(app, "5,0");
    app.elements.get("confirm-action").events.click();
    assert.equal(app.elements.get("ai-thinking").hidden, false, method);
    const turn = app.runTimer();
    assert.equal(app.workers[0].message.player, "black");
    app.workers[0].onmessage({ data: {
      action: { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 }
    } });
    await turn;
    assert.equal(app.elements.get("history-count").textContent, "2");
    assert.equal(app.elements.get("turn-title").textContent, "White to move");
  }
});

test("continuing from history cancels the old search and starts the computer at the selected position", async function () {
  const app = createApp();
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 }
  ];
  app.elements.get("black-player").value = "ai";
  app.elements.get("black-player").events.change();
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
  app.elements.get("load-game-state").events.click();
  const oldTurn = app.runTimer();
  const oldWorker = app.workers[0];
  app.elements.get("history-previous").events.click();
  app.elements.get("history-previous").events.click();
  app.window.confirm = function () { return false; };
  app.elements.get("continue-from-history").events.click();
  assert.equal(oldWorker.terminated, undefined);
  assert.equal(app.elements.get("history-position").textContent, "Ply 1 / 3");
  app.window.confirm = function () { return true; };
  app.elements.get("continue-from-history").events.click();
  await oldTurn;
  assert.equal(oldWorker.terminated, true);
  assert.equal(app.elements.get("history-position").textContent, "Live");
  assert.equal(app.elements.get("history-count").textContent, "1");
  assert.equal(app.elements.get("ai-thinking").hidden, false);
  assert.equal(app.elements.get("continue-from-history").disabled, true);
  const newTurn = app.runTimer();
  assert.equal(app.workers[1].message.player, "black");
  app.workers[1].onmessage({ data: { action: actions[1] } });
  await newTurn;
  assert.equal(app.elements.get("history-count").textContent, "2");
});

test("undo restores stacked positions and reopens a completed game", async function () {
  const app = createApp();
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-1", anchor: { q: -5, r: 2 }, orientation: 0 },
    { type: "move", pieceId: "W-line-middle-1", anchor: { q: 3, r: 2 }, orientation: 0 }
  ];
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
  app.elements.get("load-game-state").events.click();
  app.elements.get("undo-move").events.click();
  await app.elements.get("copy-game-state").events.click();
  assert.deepEqual(JSON.parse(app.clipboard()).actions, actions.slice(0, -1));
  const piece = app.elements.get("board").children.find(function (child) {
    return child.attributes["data-piece"] === "W-line-middle-1";
  });
  assert.ok(piece);
  assert.equal(app.elements.get("turn-title").textContent, "White to move");

  const finished = createApp("white", true);
  finished.elements.get("reserve-list").children[0].events.click();
  chooseBoardSpace(finished, "-5,0");
  finished.elements.get("confirm-action").events.click();
  assert.equal(finished.elements.get("board-overlay").hidden, false);
  finished.elements.get("close-result").events.click();
  finished.elements.get("undo-move").events.click();
  await finished.elements.get("copy-full-record").events.click();
  const record = JSON.parse(finished.clipboard());
  assert.equal(record.status, "in-progress");
  assert.equal(record.outcome, null);
  assert.equal(record.actions.length, 0);
  assert.equal(finished.elements.get("board-overlay").hidden, true);
  assert.equal(finished.elements.get("turn-title").textContent, "White to move");
});

test("moving pieces render above stacked pieces and return to their normal order", function () {
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-1", anchor: { q: -5, r: 2 }, orientation: 0 },
    { type: "move", pieceId: "W-line-middle-1", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "move", pieceId: "B-line-middle-1", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "move", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 }
  ];
  function load(app) {
    app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
    app.elements.get("load-game-state").events.click();
  }
  function pieceOrder(app) {
    return app.elements.get("board").children.filter(function (child) {
      return child.attributes["data-piece"];
    }).map(function (child) { return child.attributes["data-piece"]; });
  }

  const app = createApp();
  load(app);
  const normalOrder = pieceOrder(app);
  app.elements.get("move-history").children[0].children[2].events.click();
  assert.equal(pieceOrder(app).at(-1), "W-line-middle-1");
  assert.equal(app.animations[0].element.attributes["data-piece"], "W-line-middle-1");
  app.animations[0].onfinish();
  assert.deepEqual(pieceOrder(app), normalOrder);

  app.elements.get("history-previous").events.click();
  assert.equal(pieceOrder(app).at(-1), "W-line-middle-1");
  const reverse = app.animations[2];
  app.elements.get("history-next").events.click();
  const currentOrder = pieceOrder(app);
  reverse.onfinish();
  assert.deepEqual(pieceOrder(app), currentOrder);
  app.animations[3].onfinish();
  assert.deepEqual(pieceOrder(app), normalOrder);

  const reduced = createApp(null, false, null, true);
  load(reduced);
  reduced.elements.get("move-history").children[0].children[2].events.click();
  assert.equal(reduced.animations.length, 0);
  assert.deepEqual(pieceOrder(reduced), normalOrder);
});

test("history clicks and navigation buttons highlight and animate the same selected move", function () {
  const app = createApp();
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-1", anchor: { q: -5, r: 2 }, orientation: 0 },
    { type: "move", pieceId: "W-line-middle-1", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "move", pieceId: "B-line-middle-1", anchor: { q: -7, r: 2 }, orientation: 0 }
  ];
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
  app.elements.get("load-game-state").events.click();
  const board = app.elements.get("board");
  const history = app.elements.get("move-history");
  function clickPly(ply) {
    history.children[actions.length - ply].children[2].events.click();
  }
  function highlighted() {
    return board.children.find(function (child) {
      return child.attributes.class === "history-highlight";
    });
  }
  app.elements.get("history-previous").events.click();
  assert.equal(highlighted().attributes["data-highlighted-piece"], "W-line-middle-1");
  assert.equal(app.animations.length, 1);
  assert.equal(app.animations[0].element.attributes["data-piece"], "B-line-middle-1");
  assert.match(app.animations[0].frames[0].transform, /translate\(0px, 112px\)/);
  clickPly(6);
  app.animations.length = 0;
  clickPly(5);
  assert.equal(highlighted().attributes["data-highlighted-piece"], "W-line-middle-1");
  assert.equal(app.animations.length, 1);
  assert.equal(app.animations[0].element.attributes["data-piece"], "B-line-middle-1");
  assert.match(app.animations[0].frames[0].transform, /translate\(0px, 112px\)/);
  app.animations.length = 0;
  clickPly(1);
  assert.equal(highlighted().attributes["data-highlighted-piece"], "W-line-middle-0");
  assert.equal(app.animations.length, 0);
  clickPly(5);
  assert.equal(highlighted().attributes["data-highlighted-piece"], "W-line-middle-1");
  assert.equal(app.animations.length, 2);
  assert.deepEqual(app.animations[0].frames, app.animations[1].frames);
  const clickedFrames = app.animations[0].frames;
  clickPly(5);
  assert.equal(app.animations.length, 4);
  assert.deepEqual(app.animations[2].frames, clickedFrames);
  app.elements.get("history-previous").events.click();
  assert.equal(highlighted().attributes["data-highlighted-piece"], "B-line-middle-1");
  assert.equal(app.animations.length, 5);
  assert.equal(app.animations[4].element.attributes["data-piece"], "W-line-middle-1");
  app.elements.get("history-next").events.click();
  assert.equal(highlighted().attributes["data-highlighted-piece"], "W-line-middle-1");
  assert.deepEqual(app.animations[5].frames, clickedFrames);
  assert.deepEqual(app.animations[6].frames, clickedFrames);
});

test("replay uses the shortest visible rotation for symmetric pieces", function () {
  [
    { pieceId: "W-line-middle-0", orientation: 3, rotation: 0 },
    { pieceId: "W-line-middle-0", orientation: 2, rotation: 60 },
    { pieceId: "W-line-end-0", orientation: 3, rotation: -180 },
    { pieceId: "W-angle-middle-0", orientation: 3, rotation: -180 }
  ].forEach(function (example) {
    const app = createApp();
    const actions = [
      { type: "place", pieceId: example.pieceId, anchor: { q: -5, r: 0 }, orientation: 0 },
      { type: "place", pieceId: "B-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0 },
      { type: "move", pieceId: example.pieceId, anchor: { q: -3, r: 0 }, orientation: example.orientation }
    ];
    app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
    app.elements.get("load-game-state").events.click();
    app.elements.get("move-history").children[0].children[2].events.click();
    const forward = app.animations[0];
    assert.equal(forward.element.attributes["data-piece"], example.pieceId);
    assert.match(forward.frames[0].transform, new RegExp("rotate\\(" + example.rotation + "deg\\)"));
    assert.match(forward.frames[0].transform, /translate\(0px, 112px\)/);
    assert.deepEqual(app.animations[1].frames, forward.frames);
    app.elements.get("history-previous").events.click();
    const reverse = app.animations[2];
    assert.equal(reverse.element.attributes["data-piece"], example.pieceId);
    const reverseRotation = example.rotation === 0 ? 0 : -example.rotation;
    assert.match(reverse.frames[0].transform, new RegExp("rotate\\(" + reverseRotation + "deg\\)"));
    assert.match(reverse.frames[0].transform, /translate\(0px, -112px\)/);
    app.elements.get("history-next").events.click();
    assert.deepEqual(app.animations[3].frames, forward.frames);
  });
});

test("AI continues from the live position during replay until the latest move is selected", async function () {
  const app = createApp();
  app.elements.get("black-player").value = "ai";
  app.elements.get("black-player").events.change();
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 }
  ];
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState(actions));
  app.elements.get("load-game-state").events.click();
  app.elements.get("history-previous").events.click();
  const turn = app.runTimer();
  assert.equal(app.workers[0].message.state.moveCount, 1);
  app.workers[0].onmessage({ data: {
    action: { type: "place", pieceId: "B-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0 }
  } });
  await turn;
  assert.equal(app.elements.get("history-count").textContent, "2");
  assert.equal(app.elements.get("history-position").textContent, "Ply 0 / 2");
  assert.match(app.elements.get("status-message").textContent, /Live: White to move/);
  assert.equal(app.elements.get("board").children.some(function (child) { return child.attributes["data-piece"]; }), false);
  await app.elements.get("copy-game-state").events.click();
  assert.equal(JSON.parse(app.clipboard()).actions.length, 2);
  app.elements.get("move-history").children[0].children[2].events.click();
  assert.equal(app.elements.get("history-position").textContent, "Live");
  assert.equal(app.elements.get("board").children.filter(function (child) { return child.attributes["data-piece"]; }).length, 2);
});

test("live tuning updates do not displace a replayed position", async function () {
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0 }
  ];
  const game = { pairIndex: 0, gameIndex: 0, moves: 1, status: "running",
    gameState: Game.createGameState(actions.slice(0, 1)) };
  const app = createApp(null, false, {
    search: "?tuning=test&candidate=0&pair=0&game=0",
    request: async function () {
      return { status: "running", progress: { currentCandidate: { index: 0, gameMoves: [game] } } };
    }
  });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(app.elements.get("move-history").children[0].children.length, 4);
  assert.equal(app.elements.get("white-reserve-count").textContent, "17");
  assert.equal(app.elements.get("opponent-reserve-count").textContent, "18");
  app.elements.get("history-previous").events.click();
  game.gameState = Game.createGameState(actions);
  await app.runTimer();
  assert.equal(app.elements.get("history-position").textContent, "Ply 0 / 2");
  assert.equal(app.elements.get("move-count").textContent, "Move 0");
  assert.equal(app.elements.get("white-reserve-count").textContent, "18");
  assert.equal(app.elements.get("opponent-reserve-count").textContent, "18");
  assert.match(app.elements.get("status-message").textContent, /Viewing ply 0 of 2/);
  assert.equal(app.elements.get("board").children.some(function (child) { return child.attributes["data-piece"]; }), false);
  app.elements.get("move-history").children[1].children[2].events.click();
  assert.equal(app.elements.get("history-position").textContent, "Ply 1 / 2");
  assert.equal(app.elements.get("move-count").textContent, "Move 1");
  app.elements.get("move-history").children[0].children[2].events.click();
  assert.equal(app.elements.get("history-position").textContent, "Live");
  assert.equal(app.elements.get("move-count").textContent, "Move 2");
  assert.equal(app.elements.get("white-reserve-count").textContent, "17");
  assert.equal(app.elements.get("opponent-reserve-count").textContent, "17");
});

test("finished tuning games show the winning color and action number with both reserves", async function () {
  const connection = [[-8, 3], [-5, 3], [-2, 3], [1, 3], [4, 1, 5], [7, -2, 5]];
  const other = [[-5, -3], [-2, -3], [1, -3], [4, -3], [0, -5], [3, -5]];
  for (const winner of ["White", "Black"]) {
    const moves = winner === "White" ? 11 : 12;
    const actions = Array.from({ length: moves }, function (_, index) {
      const color = index % 2 === 0 ? "White" : "Black";
      const turn = Math.floor(index / 2);
      const [q, r, orientation = 0] = (color === winner ? connection : other)[turn];
      const piece = turn < 4 ? "line-end-" + turn : "line-middle-" + (turn - 4);
      return { type: "place", pieceId: color[0] + "-" + piece, anchor: { q, r }, orientation };
    });
    const game = { pairIndex: 0, gameIndex: 0, moves, status: "finished", gameState: Game.createGameState(actions) };
    const app = createApp(null, false, {
      search: "?tuning=test&candidate=0&pair=0&game=0",
      request: async function () {
        return { status: "running", progress: { currentCandidate: { index: 0, gameMoves: [game] } } };
      }
    });
    await new Promise(function (resolve) { setImmediate(resolve); });
    assert.equal(app.elements.get("turn-title").textContent, winner + " won on move " + moves);
    assert.equal(app.elements.get("move-count").textContent, "Move " + moves);
    assert.equal(app.elements.get("opponent-reserve-title").textContent, "Black's reserve");
    for (const id of ["white-reserve-list", "opponent-reserve-list"]) {
      const pieces = app.elements.get(id).children;
      assert.equal(pieces.length, 6);
      assert.ok(pieces.every(function (item) { return !item.events.click; }));
    }
    app.elements.get("history-previous").events.click();
    assert.equal(app.elements.get("turn-title").textContent, winner + " to move (replay)");
    assert.equal(app.elements.get("move-count").textContent, "Move " + (moves - 1));
    app.elements.get("history-next").events.click();
    assert.equal(app.elements.get("turn-title").textContent, winner + " won on move " + moves);
  }
});

test("live tuning moves support persistent annotations without changing the saved position", async function () {
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0 }
  ];
  const game = { pairIndex: 0, gameIndex: 0, moves: 1, status: "running",
    gameState: Game.createGameState(actions.slice(0, 1)) };
  let annotations = [];
  let failSave = false;
  const live = {
    search: "?tuning=test&candidate=0&pair=0&game=0",
    request: async function () {
      return { status: "running", progress: { currentCandidate: { index: 0, gameMoves: [game] } } };
    },
    annotationRequest: async function (url, options) {
      if (!options) return { annotations: JSON.parse(JSON.stringify(annotations)) };
      if (failSave) throw new Error("offline");
      const body = JSON.parse(options.body);
      annotations = annotations.filter(function (entry) { return entry.ply !== body.ply; });
      if (body.annotation) annotations.push({
        ply: body.ply, actions: body.actions, annotation: body.annotation
      });
      return { saved: true };
    }
  };
  const app = createApp(null, false, live);
  await new Promise(function (resolve) { setImmediate(resolve); });
  let history = app.elements.get("move-history");
  assert.equal(history.children[0].children[3].textContent, "Mark");
  history.children[0].children[3].events.click();
  app.elements.get("history-note").value = "Does not hinder opponent";
  failSave = true;
  await app.elements.get("history-note-save").events.click();
  assert.match(app.elements.get("history-note-status").textContent, /offline/);
  assert.equal(app.elements.get("history-annotation").hidden, false);
  failSave = false;
  await app.elements.get("history-note-save").events.click();
  assert.match(history.children[0].children[2].textContent, /Questionable: Does not hinder opponent/);
  await app.elements.get("copy-live-full-record").events.click();
  assert.equal(JSON.parse(app.clipboard()).actions[0].annotation.note, "Does not hinder opponent");
  await app.elements.get("copy-live-game-state").events.click();
  assert.deepEqual(JSON.parse(app.clipboard()), game.gameState);

  game.moves = 2;
  game.gameState = Game.createGameState(actions);
  await app.runTimer();
  assert.match(history.children[1].children[2].textContent, /Questionable/);
  const reopened = createApp(null, false, live);
  await new Promise(function (resolve) { setImmediate(resolve); });
  history = reopened.elements.get("move-history");
  assert.match(history.children[1].children[2].textContent, /Questionable: Does not hinder opponent/);
  history.children[1].children[3].events.click();
  await reopened.elements.get("history-note-remove").events.click();
  assert.equal(annotations.length, 0);
  await app.runTimer();
  assert.doesNotMatch(app.elements.get("move-history").children[1].children[2].textContent, /Questionable/);
  annotations = [{ ply: 1, actions: actions.slice(0, 1),
    annotation: { questionable: true, note: "Old position" } }];
  game.gameState = Game.createGameState([
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 }
  ]);
  await app.runTimer();
  assert.doesNotMatch(app.elements.get("move-history").children[0].children[2].textContent, /Questionable/);
  assert.deepEqual(app.records, []);
});

test("a stale annotation refresh cannot overwrite a newer save", async function () {
  const action = { type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 };
  const game = { pairIndex: 0, gameIndex: 0, moves: 1, status: "running",
    gameState: Game.createGameState([action]) };
  let resolveRefresh;
  let pending = false;
  const app = createApp(null, false, {
    search: "?tuning=test&candidate=0&pair=0&game=0",
    request: async function () {
      return { status: "running", progress: { currentCandidate: { index: 0, gameMoves: [game] } } };
    },
    annotationRequest: function (url, options) {
      if (options) return Promise.resolve({ saved: true });
      if (pending) return new Promise(function (resolve) { resolveRefresh = resolve; });
      return Promise.resolve({ annotations: [] });
    }
  });
  await new Promise(function (resolve) { setImmediate(resolve); });
  pending = true;
  const refresh = app.runTimer();
  await new Promise(function (resolve) { setImmediate(resolve); });
  app.elements.get("move-history").children[0].children[3].events.click();
  app.elements.get("history-note").value = "Does not move towards a win";
  await app.elements.get("history-note-save").events.click();
  resolveRefresh({ annotations: [] });
  await refresh;
  assert.match(app.elements.get("move-history").children[0].children[2].textContent, /Does not move towards a win/);
  await app.elements.get("copy-live-full-record").events.click();
  assert.equal(JSON.parse(app.clipboard()).actions[0].annotation.note, "Does not move towards a win");
  const nextRefresh = app.runTimer();
  await new Promise(function (resolve) { setImmediate(resolve); });
  await app.elements.get("copy-live-full-record").events.click();
  assert.equal(JSON.parse(app.clipboard()).actions[0].annotation.note, "Does not move towards a win");
  resolveRefresh({ annotations: [{ ply: 1, actions: [action],
    annotation: { questionable: true, note: "Does not move towards a win" } }] });
  await nextRefresh;
});

test("live tuning board follows moves and loads completed candidates without saving records", async function () {
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0 }
  ];
  const game = { pairIndex: 1, gameIndex: 0, moves: 1, status: "running",
    gameState: Game.createGameState(actions.slice(0, 1), 123) };
  const candidate = { index: 2, gameMoves: [game] };
  let current = candidate;
  const requests = [];
  const app = createApp(null, false, {
    search: "?tuning=test&candidate=2&pair=1&game=0",
    request: async function (url) {
      requests.push(url);
      if (url.includes("/candidates?")) return { candidates: [candidate] };
      return { status: "running", progress: { currentCandidate: current } };
    }
  });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(app.elements.get("history-count").textContent, "1");
  assert.equal(app.elements.get("turn-title").textContent, "Black to move");
  assert.match(app.elements.get("status-message").textContent, /pair 2, game 1 · running/);
  assert.equal(app.elements.get("live-game-tools").hidden, false);
  assert.equal(app.elements.get("copy-live-game-state").disabled, false);
  assert.equal(app.elements.get("ai-thinking").hidden, false);
  assert.equal(app.elements.get("human-thinking").hidden, true);
  assert.equal(app.activeIntervals(), 1);
  app.advanceClock(2500);
  assert.equal(app.elements.get("ai-thinking-time").textContent, "≥2s");
  await app.elements.get("copy-live-game-state").events.click();
  assert.deepEqual(JSON.parse(app.clipboard()), game.gameState);
  assert.match(app.elements.get("live-game-state-status").textContent, /copied/);
  assert.deepEqual(app.records, []);

  game.moves = 2;
  game.gameState = Game.createGameState(actions, 456);
  await app.runTimer();
  assert.equal(app.elements.get("history-count").textContent, "2");
  assert.equal(app.elements.get("ai-thinking-time").textContent, "≥0s");
  await app.elements.get("copy-live-game-state").events.click();
  assert.deepEqual(JSON.parse(app.clipboard()), game.gameState);
  game.status = "finished";
  current = null;
  await app.runTimer();
  assert.equal(app.elements.get("history-count").textContent, "2");
  assert.equal(app.elements.get("turn-title").textContent, "White to move");
  assert.match(app.elements.get("status-message").textContent, /finished/);
  assert.equal(app.elements.get("ai-thinking").hidden, true);
  assert.equal(app.activeIntervals(), 0);
  assert.ok(requests.includes("/tuning/test/candidates?limit=1&offset=2"));
  assert.deepEqual(app.records, []);
});

test("live tuning exports a loadable full record with checkpoint decisions", async function () {
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 }
  ];
  const decision = { schemaVersion: 1, model: { weight: 1 }, summary: { reason: "search" } };
  const game = { pairIndex: 0, gameIndex: 0, moves: 1, status: "running",
    gameState: Game.createGameState(actions, 123) };
  const candidate = { index: 0, gameMoves: [game] };
  const job = { status: "running", progress: { currentCandidate: candidate, checkpoint: {
    inProgressGames: [{ pairIndex: 0, gameIndex: 0, decisions: [decision] }]
  } } };
  const app = createApp(null, false, {
    search: "?tuning=test&candidate=0&pair=0&game=0",
    request: async function () { return job; }
  });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(app.elements.get("copy-live-full-record").disabled, false);
  await app.elements.get("copy-live-full-record").events.click();
  const full = JSON.parse(app.clipboard());
  assert.deepEqual(full.actions[0].decision, decision);
  assert.equal(full.actions[0].controller, "computer");
  assert.equal(full.random.state, 123);
  const restored = createApp();
  restored.elements.get("game-state-text").value = JSON.stringify(full);
  restored.elements.get("load-game-state").events.click();
  await restored.elements.get("copy-full-record").events.click();
  assert.deepEqual(JSON.parse(restored.clipboard()).actions[0].decision, decision);
  await app.elements.get("copy-live-game-state").events.click();
  assert.deepEqual(JSON.parse(app.clipboard()), game.gameState);
  const completedDecision = { schemaVersion: 1, playerId: "completed-player" };
  game.status = "finished";
  game.decisions = [completedDecision];
  job.status = "completed";
  job.progress.checkpoint.inProgressGames = [];
  await app.runTimer();
  await app.elements.get("copy-live-full-record").events.click();
  assert.deepEqual(JSON.parse(app.clipboard()).actions[0].decision, completedDecision);
});

test("tournament full records load without losing decision provenance", async function () {
  const app = createApp();
  const decision = { schemaVersion: 1, playerId: "connection-neural-1", model: { weight: 1 } };
  const record = { schemaVersion: 1, id: "match-1", ruleset: "standard", mode: "ai-ai",
    status: "interrupted", startedAt: "2026-01-01", tournament: { id: "t-1", pair: 0 },
    actions: [{ ply: 1, player: "white", controller: "computer", type: "place",
      pieceId: "W-line-middle-0", to: { anchor: { q: -5, r: 0 }, orientation: 0 },
      decision: decision }] };
  app.elements.get("game-state-text").value = JSON.stringify(record);
  app.elements.get("load-game-state").events.click();
  await app.elements.get("copy-full-record").events.click();
  const loaded = JSON.parse(app.clipboard());
  assert.notEqual(loaded.id, record.id);
  assert.deepEqual(loaded.actions[0].decision, decision);
  assert.equal(loaded.actions[0].controller, "computer");
  assert.equal(loaded.tournament.id, "t-1");
});

test("live board labels axes outside the playing spaces and describes angular placement", async function () {
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "B-angle-end-a-0", anchor: { q: 5, r: -7 }, orientation: 0 }
  ];
  const game = { pairIndex: 0, gameIndex: 0, status: "finished",
    gameState: Game.createGameState(actions) };
  const app = createApp(null, false, {
    search: "?tuning=test&candidate=0&pair=0&game=0",
    request: async function () {
      return { status: "running", progress: { currentCandidate: { index: 0, gameMoves: [game] } } };
    }
  });
  await new Promise(function (resolve) { setImmediate(resolve); });
  const history = app.elements.get("move-history").children;
  assert.equal(history[0].children[2].textContent,
    "Black placed an angular piece: PÜNCT end A B7; bend B8; other end C9; orientation 1/6");
  const board = app.elements.get("board");
  const labels = board.children.find(function (child) { return child.attributes.class === "board-coordinates"; });
  assert.equal(labels.children.length, 34);
  const letters = labels.children.filter(function (child) { return child.attributes["data-axis"] === "column"; });
  const numbers = labels.children.filter(function (child) { return child.attributes["data-axis"] === "row"; });
  assert.equal(letters.slice().sort(function (a, b) { return a.attributes.x - b.attributes.x; })
    .map(function (child) { return child.textContent; }).join(""), "ABCDEFGHIJKLMNOPQ");  assert.deepEqual(numbers.map(function (child) { return Number(child.textContent); }),
    Array.from({ length: 17 }, function (_, index) { return index + 1; }));
  letters.concat(numbers).forEach(function (label) {
    const x = Number(label.attributes.x);
    const y = Number(label.attributes.y);
    assert.ok(Math.abs(x) < 475 && Math.abs(y) < 475);
    Game.BOARD.forEach(function (cell) {
      const cellX = cell.r * Math.sqrt(3) / 2 * 56;
      const cellY = -(cell.q + cell.r / 2) * 56;
      assert.ok(Math.hypot(x - cellX, y - cellY) >= 38);
    });
  });
});
test("move history identifies the original and destination PÜNCT spaces", async function () {
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: 3, r: 2 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "W-line-middle-1", anchor: { q: 0, r: 5 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-1", anchor: { q: -5, r: 2 }, orientation: 0 },
    { type: "move", pieceId: "W-line-middle-1", anchor: { q: 3, r: 2 }, orientation: 0 }
  ];
  const game = { pairIndex: 0, gameIndex: 0, status: "finished",
    gameState: Game.createGameState(actions) };
  const app = createApp(null, false, {
    search: "?tuning=test&candidate=0&pair=0&game=0",
    request: async function () {
      return { status: "running", progress: { currentCandidate: { index: 0, gameMoves: [game] } } };
    }
  });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(app.elements.get("move-history").children[0].children[2].textContent,
    "White moved a straight piece from PÜNCT N14: PÜNCT K14; other dots K13 and K15; orientation 1/6");
  const history = app.elements.get("move-history").children;
  const board = app.elements.get("board");
  history[2].children[2].events.click();
  let highlight = board.children.find(function (child) { return child.attributes.class === "history-highlight"; });
  assert.equal(highlight.attributes["data-highlighted-piece"], "W-line-middle-1");
  const piece = board.children.find(function (child) { return child.attributes["data-piece"] === "W-line-middle-1"; });
  assert.equal(highlight.children[1].attributes.d, piece.children[0].attributes.d);
  app.document.events.click();
  history[4].children[2].events.click();
  highlight = board.children.find(function (child) { return child.attributes.class === "history-highlight"; });
  assert.equal(highlight.attributes["data-highlighted-piece"], "W-line-middle-0");
  assert.ok(board.children.indexOf(highlight) > board.children.findIndex(function (child) {
    return child.attributes["data-piece"] === "W-line-middle-1";
  }));
  app.document.events.click();
  assert.equal(board.children.some(function (child) { return child.attributes.class === "history-highlight"; }), false);
});

test("played and loaded moves highlight their pieces and clear on the next click", function () {
  const app = createApp();
  const board = app.elements.get("board");
  function highlighted() {
    return board.children.find(function (child) { return child.attributes.class === "history-highlight"; });
  }
  app.elements.get("reserve-list").children[0].events.click();
  board.events.click({
    target: { closest: function () { return { getAttribute: function () { return "-5,0"; } }; } }
  });
  app.elements.get("confirm-action").events.click();
  const playedPiece = board.children.find(function (child) { return child.attributes["data-piece"]; });
  app.elements.get("move-history").children[0].children[2].events.click();
  assert.equal(highlighted().attributes["data-highlighted-piece"], playedPiece.attributes["data-piece"]);
  app.document.events.click();
  assert.equal(highlighted(), undefined);

  const action = { type: "place", pieceId: "W-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0 };
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState([action]));
  app.elements.get("load-game-state").events.click();
  app.elements.get("move-history").children[0].children[2].events.click();
  assert.equal(highlighted().attributes["data-highlighted-piece"], action.pieceId);
  app.elements.get("new-game-top").events.click();
  assert.equal(highlighted(), undefined);
});

test("history highlights follow the outline of each piece shape", function () {
  ["W-line-middle-0", "W-angle-end-a-0", "W-triangle-0"].forEach(function (pieceId) {
    const app = createApp();
    const action = { type: "place", pieceId: pieceId, anchor: { q: 5, r: 0 }, orientation: 0 };
    app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState([action]));
    app.elements.get("load-game-state").events.click();
    app.elements.get("move-history").children[0].children[2].events.click();
    const board = app.elements.get("board");
    const piece = board.children.find(function (child) { return child.attributes["data-piece"] === pieceId; });
    const highlight = board.children.find(function (child) { return child.attributes.class === "history-highlight"; });
    const outline = highlight.children[1];
    const maskPath = highlight.children[0].children[1];
    assert.equal(outline.attributes.d, piece.children[0].attributes.d);
    assert.equal(maskPath.attributes.d, outline.attributes.d);
    assert.equal(maskPath.attributes.fill, pieceId.includes("triangle") ? "black" : "none");
    assert.equal(outline.attributes.mask, "url(#history-highlight-mask)");
  });
});

test("live tuning board reports an unavailable older position and recovers when saved", async function () {
  const game = { pairIndex: 0, gameIndex: 0, moves: 1, status: "running" };
  const app = createApp(null, false, {
    search: "?tuning=test&candidate=0&pair=0&game=0",
    request: async function () {
      return { status: "running", progress: { currentCandidate: { index: 0, gameMoves: [game] } } };
    }
  });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.match(app.elements.get("record-storage-status").textContent, /No saved position/);
  assert.equal(app.elements.get("ai-thinking").hidden, true);
  await app.elements.get("copy-live-game-state").events.click();
  assert.match(app.elements.get("live-game-state-status").textContent, /No saved position/);
  game.gameState = Game.createGameState([
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 }
  ]);
  await app.runTimer();
  assert.equal(app.elements.get("history-count").textContent, "1");
  assert.match(app.elements.get("record-storage-status").textContent, /Read-only board/);
  assert.equal(app.elements.get("ai-thinking").hidden, false);
});

test("live thinking stops on interruption or connection failure and resumes on recovery", async function () {
  const game = { pairIndex: 0, gameIndex: 0, moves: 0, status: "running" };
  let status = "running";
  let disconnected = false;
  const app = createApp(null, false, {
    search: "?tuning=test&candidate=0&pair=0&game=0",
    request: async function () {
      if (disconnected) throw new Error("offline");
      return { status: status, progress: { currentCandidate: { index: 0, gameMoves: [game] } } };
    }
  });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(app.elements.get("ai-thinking").hidden, false);
  app.advanceClock(2000);
  await app.runTimer();
  assert.equal(app.elements.get("ai-thinking-time").textContent, "≥2s");
  status = "interrupted";
  await app.runTimer();
  assert.equal(app.elements.get("ai-thinking").hidden, true);
  assert.equal(app.activeIntervals(), 0);
  status = "running";
  await app.runTimer();
  assert.equal(app.elements.get("ai-thinking").hidden, false);
  assert.equal(app.elements.get("ai-thinking-time").textContent, "≥0s");
  disconnected = true;
  await app.runTimer();
  assert.equal(app.elements.get("ai-thinking").hidden, true);
  assert.match(app.elements.get("record-storage-status").textContent, /offline/);
  disconnected = false;
  await app.runTimer();
  assert.equal(app.elements.get("ai-thinking").hidden, false);
});

test("shared game states load on the playable board and can be copied", async function () {
  const app = createApp();
  const action = {
    type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0
  };
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState([action], 123));
  app.elements.get("load-game-state").events.click();
  assert.equal(app.elements.get("turn-title").textContent, "Black to move");
  assert.equal(app.elements.get("history-count").textContent, "1");
  assert.ok(app.elements.get("board").children.some(function (child) {
    return child.attributes["data-piece"] === action.pieceId;
  }));
  await app.elements.get("copy-game-state").events.click();
  assert.deepEqual(JSON.parse(app.clipboard()).random, { algorithm: "mulberry32", state: 123 });
  await app.elements.get("copy-full-record").events.click();
  assert.deepEqual(JSON.parse(app.clipboard()).random, { algorithm: "mulberry32", state: 123 });
  app.elements.get("game-state-text").value = "{\"version\":99}";
  app.elements.get("load-game-state").events.click();
  assert.match(app.elements.get("game-state-status").textContent, /could not be loaded/);
  assert.equal(app.elements.get("history-count").textContent, "1");
  app.elements.get("reserve-list").children[0].events.click();
  app.elements.get("board").events.click({
    target: { closest: function () { return { getAttribute: function () { return "5,0"; } }; } }
  });
  app.elements.get("confirm-action").events.click();
  assert.equal(app.elements.get("history-count").textContent, "2");
  await app.elements.get("copy-game-state").events.click();
  const copied = JSON.parse(app.clipboard());
  assert.equal(Game.loadGameState(copied).moveCount, 2);
  assert.equal(copied.random, undefined);
});

test("loading keeps selected players and schedules the AI from the imported position", async function () {
  const app = createApp();
  const black = app.elements.get("black-player");
  black.value = "ai";
  black.events.change();
  const action = {
    type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0
  };
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState([action]));
  app.elements.get("load-game-state").events.click();
  assert.equal(app.elements.get("white-player").value, "human");
  assert.equal(black.value, "ai");
  assert.equal(app.elements.get("history-count").textContent, "1");
  assert.equal(app.elements.get("ai-thinking").hidden, false);
  const turn = app.runTimer();
  assert.equal(app.workers[0].message.player, "black");
  assert.equal(app.workers[0].message.state.moveCount, 1);
  const reply = {
    type: "place", pieceId: "B-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0
  };
  const decision = { schemaVersion: 1, model: { weights: [1] }, summary: { reason: "search" } };
  app.workers[0].onmessage({ data: { action: reply, decision: decision } });
  await turn;
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(app.elements.get("history-count").textContent, "2");
  assert.equal(app.elements.get("turn-title").textContent, "White to move");
  const record = app.records[app.records.length - 1];
  assert.equal(record.mode, "human-ai");
  assert.match(record.players.black, /Best AI/);
  assert.equal(record.actions[1].controller, "computer");
  assert.deepEqual(JSON.parse(JSON.stringify(record.actions[1].decision)), decision);
  await app.elements.get("copy-full-record").events.click();
  const full = JSON.parse(app.clipboard());
  assert.deepEqual(full.actions[1].decision, decision);
  const restored = createApp();
  restored.elements.get("game-state-text").value = JSON.stringify(full);
  restored.elements.get("load-game-state").events.click();
  await restored.elements.get("copy-full-record").events.click();
  const copied = JSON.parse(restored.clipboard());
  assert.deepEqual(copied.actions[1].decision, decision);
  assert.equal(copied.actions[1].controller, "computer");
  assert.notEqual(copied.id, full.id);
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.deepEqual(JSON.parse(JSON.stringify(restored.records[0].actions[1].decision)), decision);
  await restored.elements.get("copy-game-state").events.click();
  assert.equal(JSON.parse(restored.clipboard()).actions[1].decision, undefined);
});

test("invalid AI moves never persist their decision", async function () {
  const app = createApp();
  app.elements.get("white-player").value = "ai";
  app.elements.get("white-player").events.change();
  const turn = app.runTimer();
  app.workers[0].onmessage({ data: {
    action: { type: "place", pieceId: "W-line-middle-0", anchor: { q: 0, r: 0 }, orientation: 0 },
    decision: { summary: { reason: "test" } }
  } });
  await turn;
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(app.records.length, 0);
  await app.elements.get("copy-full-record").events.click();
  assert.equal(JSON.parse(app.clipboard()).actions.length, 0);
});

test("changing players after loading preserves the game and cancels stale AI moves", async function () {
  const app = createApp();
  const black = app.elements.get("black-player");
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState([{
    type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0
  }], 123));
  app.elements.get("load-game-state").events.click();
  black.value = "ai";
  black.events.change();
  assert.equal(app.elements.get("history-count").textContent, "1");
  assert.equal(app.elements.get("ai-thinking").hidden, false);
  const turn = app.runTimer();
  const reply = {
    type: "place", pieceId: "B-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0
  };
  app.workers[0].onmessage({ data: { action: reply, decision: { summary: { reason: "stale" } } } });
  black.value = "human";
  black.events.change();
  await turn;
  assert.equal(app.elements.get("history-count").textContent, "1");
  assert.equal(app.elements.get("human-thinking").hidden, false);
  assert.equal(app.elements.get("turn-title").textContent, "Black to move");
  await app.elements.get("copy-game-state").events.click();
  assert.equal(Game.loadGameState(JSON.parse(app.clipboard())).moveCount, 1);
  assert.equal(JSON.parse(app.clipboard()).random.state, 123);
  await new Promise(function (resolve) { setImmediate(resolve); });
  const record = app.records[app.records.length - 1];
  assert.equal(record.mode, "human-human");
  assert.equal(record.aiVersion, null);
  assert.equal(record.players.black, "human");
  assert.equal(record.actions.length, 1);
  app.elements.get("new-game-top").events.click();
  assert.equal(app.elements.get("history-count").textContent, "0");
  app.elements.get("reserve-list").children[0].events.click();
  app.elements.get("board").events.click({
    target: { closest: function () { return { getAttribute: function () { return "-5,0"; } }; } }
  });
  app.elements.get("confirm-action").events.click();
  assert.equal(app.elements.get("history-count").textContent, "1");
  black.value = "ai";
  black.events.change();
  assert.equal(app.elements.get("history-count").textContent, "0");
  assert.equal(app.elements.get("turn-title").textContent, "White to move");
});

test("changing a loaded game's player terminates an active AI search", async function () {
  const app = createApp();
  app.elements.get("game-state-text").value = JSON.stringify(Game.createGameState([]));
  app.elements.get("load-game-state").events.click();
  const white = app.elements.get("white-player");
  white.value = "ai";
  white.events.change();
  const turn = app.runTimer();
  white.value = "human";
  white.events.change();
  await turn;
  assert.equal(app.workers[0].terminated, true);
  assert.equal(app.elements.get("human-thinking").hidden, false);
  assert.equal(app.elements.get("history-count").textContent, "0");
  assert.doesNotMatch(app.elements.get("status-message").textContent, /No legal action/);
});

test("a game copied from history loads on the playable board", async function () {
  const elements = new Map();
  function element() {
    return {
      value: "", children: [], events: {},
      setAttribute: function () {},
      addEventListener: function (name, handler) { this.events[name] = handler; },
      appendChild: function (child) { this.children.push(child); },
      replaceChildren: function () { this.children = []; }
    };
  }
  const document = {
    getElementById: function (id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    createElement: element
  };
  const record = {
    id: "history-game", mode: "ai-ai", status: "interrupted",
    startedAt: "2026-01-01", actionCount: 1,
    actions: [{
      type: "place", pieceId: "W-line-middle-0",
      to: { anchor: { q: -5, r: 0 }, orientation: 0 }
    }]
  };
  let clipboard = "";
  const window = {
    PunctGame: Game,
    PunctStorage: {
      migrateLegacyStorage: async function () { return {}; },
      request: async function (url) {
        return url.startsWith("/records?")
          ? { records: [record], total: 1, matchingStats: { completed: 0, interrupted: 1 } } : record;
      }
    },
    location: { protocol: "http:" },
    navigator: { clipboard: { writeText: async function (text) { clipboard = text; } } },
    addEventListener: function () {},
    setTimeout: setTimeout,
    clearTimeout: clearTimeout
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "records.js"), "utf8"),
    { document: document, window: window, URLSearchParams: URLSearchParams });
  await new Promise(function (resolve) { setImmediate(resolve); });
  const card = elements.get("record-list").children[0];
  await card.children[card.children.length - 1].children[0].events.click();

  const app = createApp();
  app.elements.get("game-state-text").value = clipboard;
  app.elements.get("load-game-state").events.click();
  assert.match(app.elements.get("game-state-status").textContent, /Game state loaded/);
  assert.equal(app.elements.get("history-count").textContent, "1");
  assert.equal(app.elements.get("turn-title").textContent, "Black to move");
  assert.ok(app.elements.get("board").children.some(function (child) {
    return child.attributes["data-piece"] === "W-line-middle-0";
  }));
});

test("thinking indicator follows undo, continuation, and worker errors", async function () {
  const app = createApp();
  const white = app.elements.get("white-player");
  const black = app.elements.get("black-player");
  const thinking = app.elements.get("ai-thinking");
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
  app.workers[0].onmessage({ data: {
    action: { type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 }
  } });
  await firstTurn;
  const interruptedTurn = app.runTimer();
  app.elements.get("undo-move").events.click();
  await interruptedTurn;
  assert.equal(app.workers[0].terminated, true);
  assert.equal(thinking.hidden, true);
  assert.equal(app.activeIntervals(), 0);
  assert.equal(app.elements.get("continue-from-history").disabled, false);
  app.elements.get("continue-from-history").events.click();
  assert.equal(app.elements.get("continue-from-history").disabled, true);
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

test("game-over message can be dismissed without changing the finished game", async function () {
  const app = createApp("white", true);
  const white = app.elements.get("white-player");
  const overlay = app.elements.get("board-overlay");
  const action = {
    type: "place", pieceId: Game.createInitialState().inventory.white[0],
    anchor: { q: -5, r: 0 }, orientation: 0
  };
  async function finishGame() {
    white.value = "ai";
    white.events.change();
    const turn = app.runTimer();
    app.workers[app.workers.length - 1].onmessage({ data: { action: action } });
    await turn;
  }

  await finishGame();
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(overlay.hidden, false);
  assert.equal(app.elements.get("result-text").textContent, "White wins");
  assert.equal(app.records[0].status, "completed");
  assert.equal(app.records[0].actions.length, 1);
  app.document.events.keydown({ key: "Enter" });
  assert.equal(overlay.hidden, false);
  overlay.appendChild(app.elements.get("close-result"));
  app.document.activeElement = app.elements.get("close-result");
  app.elements.get("close-result").events.click();
  assert.equal(overlay.hidden, true);
  assert.equal(app.elements.get("new-game-top").focused, true);
  app.elements.get("board").events.click({
    target: { closest: function () { return { getAttribute: function () { return "-5,0"; } }; } }
  });
  assert.equal(overlay.hidden, true);
  assert.equal(app.elements.get("turn-title").textContent, "Game complete");
  assert.equal(app.elements.get("history-count").textContent, "1");
  assert.ok(app.elements.get("reserve-list").children.every(function (piece) { return piece.disabled; }));

  await finishGame();
  assert.equal(overlay.hidden, false);
  app.document.events.keydown({ key: "Escape" });
  assert.equal(overlay.hidden, true);
  assert.equal(app.elements.get("history-count").textContent, "1");
});

test("thinking indicator switches to the human after an AI move and on a new human game", async function () {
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
  assert.equal(app.elements.get("human-thinking").hidden, false);
  assert.equal(app.activeIntervals(), 1);
  white.value = "ai";
  white.events.change();
  assert.equal(thinking.hidden, false);
  black.value = "human";
  white.value = "human";
  white.events.change();
  assert.equal(thinking.hidden, true);
  assert.equal(app.elements.get("human-thinking").hidden, false);
  assert.equal(app.activeIntervals(), 1);
});

test("human thinking time starts on load, continues during selection, and resets each turn", function () {
  const app = createApp();
  const human = app.elements.get("human-thinking");
  const time = app.elements.get("human-thinking-time");
  assert.equal(human.hidden, false);
  assert.equal(time.textContent, "0s");
  app.advanceClock(2500);
  assert.equal(time.textContent, "2s");
  app.elements.get("reserve-list").children[0].events.click();
  app.advanceClock(1200);
  assert.equal(time.textContent, "3s");
  app.elements.get("board").events.click({
    target: { closest: function () { return { getAttribute: function () { return "-5,0"; } }; } }
  });
  app.elements.get("confirm-action").events.click();
  assert.equal(human.hidden, false);
  assert.equal(time.textContent, "0s");
  assert.equal(app.activeIntervals(), 1);
  app.advanceClock(2000);
  assert.equal(time.textContent, "2s");
  app.elements.get("new-game-top").events.click();
  assert.equal(time.textContent, "0s");
  assert.equal(app.activeIntervals(), 1);
});

test("human thinking switches to AI and stops when a human move ends the game", function () {
  for (const finishOnMove of [false, true]) {
    const app = createApp("white", finishOnMove);
    app.elements.get("black-player").value = "ai";
    app.elements.get("black-player").events.change();
    app.elements.get("reserve-list").children[0].events.click();
    app.elements.get("board").events.click({
      target: { closest: function () { return { getAttribute: function () { return "-5,0"; } }; } }
    });
    app.elements.get("confirm-action").events.click();
    assert.equal(app.elements.get("human-thinking").hidden, true);
    assert.equal(app.elements.get("ai-thinking").hidden, finishOnMove);
    assert.equal(app.activeIntervals(), finishOnMove ? 0 : 1);
  }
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
  const secondTurn = app.runTimer();
  assert.equal(app.workers.length, 1);
  assert.equal(app.workers[0].terminated, undefined);
  assert.equal(app.workers[0].message.player, "black");
  app.workers[0].onmessage({ data: { error: "search failed" } });
  await secondTurn;
  assert.equal(app.workers[0].terminated, true);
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
