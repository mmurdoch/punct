"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const Game = require("../game.js");
const Feedback = require("../feedback.js");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise(function (onResolve, onReject) {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise: promise, resolve: resolve, reject: reject };
}

function createPage() {
  const elements = new Map();
  const requests = [];
  const migration = deferred();
  const events = {};
  function element() {
    return {
      hidden: false, value: "", textContent: "", children: [], events: {},
      setAttribute: function (name, value) { this[name] = value; },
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
  const window = {
    PunctGame: Game,
    PunctFeedback: Feedback,
    location: { protocol: "http:" },
    PunctStorage: {
      migrateLegacyStorage: function () { return migration.promise; },
      request: function (path) {
        const request = deferred();
        const resolve = request.resolve;
        request.resolve = function (result) {
          if (path.startsWith("/records?")) {
            result = Object.assign({ matchingStats: { completed: 0, interrupted: 0 } }, result);
          }
          resolve(result);
        };
        request.path = path;
        requests.push(request);
        return request.promise;
      }
    },
    navigator: { clipboard: { writeText: async function () {} } },
    addEventListener: function (name, handler) { events[name] = handler; },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "records.js"), "utf8"),
    { document: document, window: window, URLSearchParams: URLSearchParams });
  return { elements: elements, requests: requests, migration: migration, events: events, window: window };
}

test("pagination requests bounded filtered pages, resets filters, and clamps a shrinking archive", async function () {
  const page = createPage();
  page.migration.resolve({ imported: false });
  await nextTurn();
  const query = function (index) {
    return new URLSearchParams(page.requests[index].path.split("?")[1]);
  };
  assert.equal(query(0).get("limit"), "25");
  assert.equal(query(0).get("offset"), "0");
  page.requests[0].resolve({ records: [], total: 60, matchingStats: { completed: 40, interrupted: 5 } });
  await nextTurn();
  assert.match(page.elements.get("records-summary").textContent, /40 completed · 5 interrupted/);
  assert.equal(page.elements.get("records-previous").disabled, true);
  assert.equal(page.elements.get("records-next").disabled, false);
  page.elements.get("records-next").events.click();
  assert.equal(query(1).get("offset"), "25");
  page.requests[1].resolve({ records: [], total: 60 });
  await nextTurn();
  assert.equal(page.elements.get("records-page").textContent, "Page 2 of 3");
  page.elements.get("records-next").events.click();
  assert.equal(query(2).get("offset"), "50");
  page.requests[2].resolve({ records: [], total: 26 });
  await nextTurn();
  assert.equal(query(3).get("offset"), "25");
  page.requests[3].resolve({ records: [], total: 26 });
  await nextTurn();
  assert.equal(page.elements.get("records-next").disabled, true);
  page.elements.get("record-mode").value = "human-ai";
  page.elements.get("record-mode").events.change();
  await new Promise(function (resolve) { setTimeout(resolve, 220); });
  assert.equal(query(4).get("offset"), "0");
  assert.equal(query(4).get("mode"), "human-ai");
  page.requests[4].resolve({ records: [], total: 0 });
  await nextTurn();
  assert.equal(page.elements.get("records-pagination").hidden, true);
  assert.match(page.elements.get("records-status").textContent, /No saved games/);
});

test("record titles open an encoded read-only game link with popup fallback", async function () {
  const page = createPage();
  const opened = [];
  page.window.open = function () { opened.push(Array.from(arguments)); return {}; };
  page.migration.resolve({ imported: false });
  await nextTurn();
  page.requests[0].resolve({ records: [{
    id: "game / 1", source: "comparison", mode: "ai-ai", status: "interrupted",
    startedAt: "2026-01-01", actionCount: 0
  }], total: 1 });
  await nextTurn();
  const link = page.elements.get("record-list").children[0].children[0].children[0].children[0];
  assert.equal(link.href, "index.html?record=game%20%2F%201");
  assert.equal(link.target, "_blank");
  assert.equal(link.rel, "noopener");
  let prevented = false;
  link.events.click({ button: 0, preventDefault: function () { prevented = true; } });
  assert.equal(opened[0][0], link.href);
  assert.equal(opened[0][2], "popup,width=1200,height=900");
  assert.equal(prevented, true);
  page.window.open = function () { return null; };
  prevented = false;
  link.events.click({ button: 0, preventDefault: function () { prevented = true; } });
  assert.equal(prevented, false);
});

function nextTurn() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

test("loading indicator covers migration, requests, errors, and overlapping refreshes", async function () {
  const page = createPage();
  const loading = page.elements.get("records-loading");
  const status = page.elements.get("records-status");
  assert.equal(loading.hidden, false);
  page.events.focus();
  assert.equal(page.requests.length, 0);
  page.migration.resolve({ imported: false });
  await nextTurn();
  assert.equal(loading.hidden, false);
  assert.match(status.textContent, /Loading records/);

  page.events.focus();
  page.requests[0].resolve({ records: [], total: 0 });
  await nextTurn();
  assert.equal(loading.hidden, false);
  page.requests[1].resolve({ records: [], total: 0 });
  await nextTurn();
  assert.equal(loading.hidden, true);
  assert.match(status.textContent, /No saved games/);

  page.events.focus();
  assert.equal(loading.hidden, false);
  page.requests[2].reject(new Error("request failed"));
  await nextTurn();
  assert.equal(loading.hidden, true);
  assert.match(status.textContent, /request failed/);
});

test("loading indicator hides when migration fails", async function () {
  const page = createPage();
  page.migration.reject(new Error("migration failed"));
  await nextTurn();
  assert.equal(page.elements.get("records-loading").hidden, true);
  assert.match(page.elements.get("records-status").textContent, /migration failed/);
});

test("copy game exports the selected record as a playable game state without opening its moves", async function () {
  const page = createPage();
  const copied = [];
  page.window.navigator.clipboard.writeText = async function (text) { copied.push(text); };
  page.migration.resolve({ imported: false });
  await nextTurn();
  const record = {
    id: "game / 1", mode: "human-ai", status: "completed", startedAt: "2026-01-01",
    actionCount: 1, engineVersion: "1", winMethod: "connection",
    outcome: { winner: "white", result: "White connected." }
  };
  page.requests[0].resolve({ records: [record, { ...record, id: "other", mode: "ai-ai" }], total: 2 });
  await nextTurn();
  const cards = page.elements.get("record-list").children;
  const row = cards[0].children[cards[0].children.length - 1];
  const copy = row.children[0].events.click();
  assert.equal(page.requests[1].path, "/records/game%20%2F%201");
  assert.equal(row.children[0].disabled, true);
  const actions = [
    { type: "place", pieceId: "W-line-middle-0", to: { anchor: { q: 3, r: 2 }, orientation: 0 } },
    { type: "place", pieceId: "B-line-middle-0", to: { anchor: { q: -5, r: 0 }, orientation: 0 } },
    { type: "place", pieceId: "W-line-middle-1", to: { anchor: { q: 0, r: 5 }, orientation: 0 } },
    { type: "place", pieceId: "B-line-middle-1", to: { anchor: { q: -5, r: 2 }, orientation: 0 } },
    { type: "move", pieceId: "W-line-middle-1", to: { anchor: { q: 3, r: 2 }, orientation: 0 } }
  ];
  page.requests[1].resolve({ actions: actions });
  await copy;
  const snapshot = JSON.parse(copied[0]);
  assert.deepEqual(snapshot, Game.createGameState(actions));
  const state = Game.loadGameState(snapshot);
  assert.equal(state.moveCount, 5);
  assert.equal(state.turn, "black");
  assert.equal(state.pieces["W-line-middle-1"].level, 1);
  assert.equal(row.children[1].textContent, "Game copied.");
  assert.equal(row.children[0].disabled, false);
  assert.equal(cards[0].children[4].children.length, 1);
});

test("copy reports missing or illegal moves without writing to the clipboard", async function () {
  const page = createPage();
  const copied = [];
  page.window.navigator.clipboard.writeText = async function (text) { copied.push(text); };
  page.migration.resolve({ imported: false });
  await nextTurn();
  page.requests[0].resolve({ records: [{
    id: "1", mode: "human-human", status: "interrupted", startedAt: "2026-01-01", actionCount: 1
  }], total: 1 });
  await nextTurn();
  const card = page.elements.get("record-list").children[0];
  const row = card.children[card.children.length - 1];
  let copy = row.children[0].events.click();
  page.requests[1].resolve({});
  await copy;
  assert.match(row.children[1].textContent, /could not be copied/);
  copy = row.children[0].events.click();
  page.requests[2].resolve({ actions: [{
    type: "place", pieceId: "W-line-middle-0",
    to: { anchor: { q: 0, r: 0 }, orientation: 0 }
  }] });
  await copy;
  assert.match(row.children[1].textContent, /Invalid move 1/);
  assert.equal(row.children[0].disabled, false);
  assert.deepEqual(copied, []);
});

test("full record copy and move details retain decision provenance independently of game-state export", async function () {
  const page = createPage();
  let copied;
  page.window.navigator.clipboard.writeText = async function (text) { copied = text; };
  page.migration.resolve({ imported: false });
  await nextTurn();
  page.requests[0].resolve({ records: [{
    id: "1", mode: "human-ai", status: "interrupted", startedAt: "2026-01-01", actionCount: 1
  }], total: 1 });
  await nextTurn();
  const card = page.elements.get("record-list").children[0];
  const row = card.children[card.children.length - 1];
  const full = { schemaVersion: 1, id: "1", ruleset: "standard", actions: [{
    ply: 1, player: "white", controller: "computer", type: "place", pieceId: "W-line-middle-0",
    to: { anchor: { q: -5, r: 0 }, orientation: 0 },
    decision: { model: { weights: [1] }, summary: { forcingThreat: { status: "unknown" } } }
  }] };
  const copy = row.children[2].events.click();
  page.requests[1].resolve(full);
  await copy;
  assert.deepEqual(JSON.parse(copied), full);
  assert.equal(row.children[1].textContent, "Full record copied.");
  const details = card.children.find(function (child) { return child.events.toggle; });
  details.open = true;
  details.events.toggle();
  page.requests[2].resolve(full);
  await nextTurn();
  const decision = details.children[1].children[0].children[0];
  assert.equal(decision.children[0].textContent, "AI decision details");
  assert.deepEqual(JSON.parse(decision.children[1].textContent), full.actions[0].decision);
});

test("saved questionable marks and notes appear in the recorded move list", async function () {
  const page = createPage();
  page.migration.resolve({ imported: false });
  await nextTurn();
  page.requests[0].resolve({ records: [{
    id: "1", mode: "human-human", status: "interrupted", startedAt: "2026-01-01", actionCount: 2
  }], total: 1 });
  await nextTurn();
  const details = page.elements.get("record-list").children[0].children.find(function (child) {
    return child.events.toggle;
  });
  details.open = true;
  details.events.toggle();
  const action = {
    ply: 1, player: "white", type: "place", pieceId: "W-line-middle-0",
    to: { anchor: { q: -5, r: 0 }, orientation: 0 }
  };
  page.requests[1].resolve({ actions: [
    { ...action, annotation: { questionable: true, note: "<consider>" } },
    { ...action, annotation: { questionable: true, note: "" } }
  ] });
  await nextTurn();
  const moves = details.children[1].children;
  assert.equal(moves[0].children[0].textContent, "Questionable: <consider>");
  assert.equal(moves[1].children[0].textContent, "Questionable");
});

test("copy failures are reported and can be retried", async function () {
  const page = createPage();
  page.migration.resolve({ imported: false });
  await nextTurn();
  page.requests[0].resolve({ records: [{
    id: "1", mode: "human-human", status: "interrupted", startedAt: "2026-01-01", actionCount: 0
  }], total: 1 });
  await nextTurn();
  const card = page.elements.get("record-list").children[0];
  const row = card.children[card.children.length - 1];
  let copy = row.children[0].events.click();
  page.requests[1].reject(new Error("load failed"));
  await copy;
  assert.match(row.children[1].textContent, /load failed/);
  assert.equal(row.children[0].disabled, false);

  page.window.navigator.clipboard.writeText = async function () { throw new Error("permission denied"); };
  copy = row.children[0].events.click();
  page.requests[2].resolve({ actions: [] });
  await copy;
  assert.match(row.children[1].textContent, /permission denied/);
  assert.equal(row.children[0].disabled, false);
});
