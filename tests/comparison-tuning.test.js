"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const Game = require("../game.js");

test("player tuning displays live and finished move counts for each game", async function () {
  const elements = new Map();
  const timers = [];
  let clipboard = "";
  function element() {
    return {
      children: [], textContent: "", value: "", className: "", events: {},
      get childElementCount() { return this.children.length; },
      appendChild: function (child) { this.children.push(child); },
      replaceChildren: function () { this.children = []; },
      querySelector: function () { return null; },
      addEventListener: function (name, callback) { this.events[name] = callback; },
      setAttribute: function () {}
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
  const score = {
    games: 1, wins: 1, draws: 0, losses: 0, value: 1, unfinished: 0,
    winsAsWhite: 0, winsAsBlack: 1, drawsAsWhite: 0, drawsAsBlack: 0,
    lossesAsWhite: 0, lossesAsBlack: 0
  };
  const candidate = {
    index: 0, score: score, moves: 5, completedGames: 1, totalGames: 4,
    gameMoves: [
      { pairIndex: 0, gameIndex: 0, moves: 3, status: "finished" },
      { pairIndex: 1, gameIndex: 1, moves: 2, status: "running" }
    ]
  };
  candidate.gameMoves[1].gameState = Game.createGameState([
    { type: "place", pieceId: "W-line-middle-0", anchor: { q: -5, r: 0 }, orientation: 0 },
    { type: "place", pieceId: "B-line-middle-0", anchor: { q: 5, r: 0 }, orientation: 0 }
  ], 42);
  let job = {
    id: "test", status: "running", options: {
      trials: 1, workerCount: 2, playerId: "connection-neural-normalized-search-4-6-1000"
    },
    progress: { completedTrials: 0, totalTrials: 1, candidates: [], currentCandidate: candidate }
  };
  const window = {
    PunctTournament: { PLAYERS: {} },
    PunctStorage: {
      request: async function (url) {
        return url.includes("/candidates?") ? { candidates: [candidate] } : job;
      },
      migrateLegacyStorage: async function () { return { imported: false }; }
    },
    location: { protocol: "file:" },
    navigator: { clipboard: { writeText: async function (text) { clipboard = text; } } },
    sessionStorage: { getItem: function () { return "test"; }, removeItem: function () {} },
    setTimeout: function (callback) { timers.push(callback); },
    requestAnimationFrame: function (callback) { callback(); }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "comparison.js"), "utf8"),
    { document: document, window: window });
  await new Promise(function (resolve) { setImmediate(resolve); });

  function text(node) {
    return [node.textContent].concat(node.children.map(text)).join(" ");
  }
  let rendered = text(elements.get("tuning-results"));
  assert.match(rendered, /5 total/);
  assert.match(rendered, /Pair 1, game 1 \(candidate black\): 3 · finished/);
  assert.match(rendered, /Pair 2, game 2 \(candidate white\): 2 · running/);
  function find(node, textValue) {
    if (node.textContent === textValue) return node;
    for (const child of node.children) {
      const found = find(child, textValue);
      if (found) return found;
    }
    return null;
  }
  const liveLink = find(elements.get("tuning-results"), "Pair 2, game 2 (candidate white): 2 · running");
  assert.equal(liveLink.href, "index.html?tuning=test&candidate=0&pair=1&game=1");
  assert.equal(liveLink.target, "_blank");
  assert.equal(liveLink.rel, "noopener");
  let opened;
  const viewer = {};
  window.open = function (url, target, features) {
    opened = { url: url, target: target, features: features };
    return viewer;
  };
  let prevented = false;
  liveLink.events.click({ button: 0, preventDefault: function () { prevented = true; } });
  assert.equal(opened.url, liveLink.href);
  assert.match(opened.features, /popup/);
  assert.equal(viewer.opener, null);
  assert.equal(prevented, true);
  assert.ok(find(elements.get("tuning-results"), "Pair 1, game 1 (candidate black): 3 · finished").href);
  await find(elements.get("tuning-results"), "Copy game state").events.click();
  assert.deepEqual(JSON.parse(clipboard), candidate.gameMoves[1].gameState);

  candidate.gameMoves[1].status = "finished";
  job = {
    id: "test", status: "running", options: {
      trials: 1, workerCount: 2, playerId: "connection-neural-normalized-search-4-6-1000"
    },
    progress: {
      completedTrials: 1, totalTrials: 1, currentCandidate: null,
      candidates: [Object.assign({}, candidate, {
        gameMoves: candidate.gameMoves.map(function (game) {
          return {
            pairIndex: game.pairIndex, gameIndex: game.gameIndex, moves: game.moves,
            status: game.status, hasGameState: !!game.gameState
          };
        })
      })]
    }
  };
  timers.shift()();
  await new Promise(function (resolve) { setImmediate(resolve); });
  clipboard = "";
  await find(elements.get("tuning-results"), "Copy game state").events.click();
  assert.deepEqual(JSON.parse(clipboard), candidate.gameMoves[1].gameState);
  job = {
    status: "completed", options: {
      trials: 1, workerCount: 2, playerId: "connection-neural-normalized-search-4-6-1000"
    },
    progress: { completedTrials: 1, totalTrials: 1, candidates: [candidate], currentCandidate: null },
    result: {
      candidates: [candidate], best: null,
      playerId: "connection-neural-normalized-search-4-6-1000", modelAutoUpdated: true
    }
  };
  timers.shift()();
  await new Promise(function (resolve) { setImmediate(resolve); });
  rendered = text(elements.get("tuning-results"));
  assert.match(rendered, /Pair 2, game 2 \(candidate white\): 2 · finished/);
  assert.match(rendered, /Best AI was updated/);
  assert.match(elements.get("tuning-status").textContent, /Best AI was updated/);
});

test("player tuning restores the latest interrupted run", async function () {
  const elements = new Map();
  const requests = [];
  function element() {
    return {
      children: [], textContent: "", value: "", listeners: {},
      get childElementCount() { return this.children.length; },
      appendChild: function (child) { this.children.push(child); },
      replaceChildren: function () { this.children = []; },
      querySelector: function () { return null; },
      addEventListener: function (name, callback) { this.listeners[name] = callback; },
      setAttribute: function () {}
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
  const window = {
    PunctTournament: { PLAYERS: {} },
    PunctStorage: {
      request: async function (url, options) {
        requests.push({ url: url, options: options });
        if (url === "/tuning?limit=1&playerId=connection-neural-normalized-search-4-6-1000") {
          return { jobs: [{
            id: "saved", status: "interrupted", canResume: true,
            options: { trials: 1, playerId: "connection-neural-normalized-search-4-6-1000" },
            progress: { completedTrials: 0, totalTrials: 1, candidates: [], currentCandidate: {
              index: 0, completedGames: 0, totalGames: 2, moves: 1,
              gameMoves: [{ pairIndex: 0, gameIndex: 0, moves: 1, status: "running" }],
              score: { wins: 0, draws: 0, losses: 0, value: 0 }
            } },
            result: null
          }] };
        }
        if (url === "/tuning/saved/resume") return {
          id: "saved", status: "running",
          options: { playerId: "connection-neural-normalized-search-4-6-1000", trials: 1, pairs: 2, workerCount: 1, seed: 3 }
        };
        if (url === "/tuning/saved") {
          return {
            id: "saved", status: "running",
            options: { trials: 1, workerCount: 1, playerId: "connection-neural-normalized-search-4-6-1000" },
            progress: { completedTrials: 0, totalTrials: 1, candidates: [], currentCandidate: null }
          };
        }
        if (url === "/settings/worker-count") return { workerCount: 1, availableCpuCount: 1 };
        if (url === "/tournaments?limit=1") return { tournaments: [] };
        throw new Error("Unexpected request: " + url);
      },
      migrateLegacyStorage: async function () { return { imported: false }; }
    },
    location: { protocol: "http:" },
    sessionStorage: {
      getItem: function () { return "outdated"; },
      setItem: function () {},
      removeItem: function () {}
    },
    setTimeout: function () {},
    requestAnimationFrame: function (callback) { callback(); }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "comparison.js"), "utf8"),
    { document: document, window: window });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.match(elements.get("tuning-status").textContent, /interrupted by a server restart/);
  assert.equal(elements.get("resume-tuning").hidden, false);
  function text(node) { return [node.textContent].concat(node.children.map(text)).join(" "); }
  assert.match(text(elements.get("tuning-results")), /1 · interrupted/);
  assert.equal(elements.get("run-tuning").disabled, false);
  await elements.get("resume-tuning").listeners.click();
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.ok(requests.some(function (request) {
    return request.url === "/tuning/saved/resume" && request.options.method === "POST";
  }));
  assert.equal(elements.get("resume-tuning").hidden, true);
  assert.equal(elements.get("run-tuning").disabled, true);
  assert.equal(elements.get("tuning-pairs").value, "2");
  assert.equal(elements.get("tuning-workers").disabled, true);
});

test("player tuning pauses, resumes, and can finish while paused", async function () {
  const elements = new Map();
  const timers = [];
  const requests = [];
  function element() {
    return {
      children: [], textContent: "", value: "", listeners: {},
      get childElementCount() { return this.children.length; },
      appendChild: function (child) { this.children.push(child); },
      replaceChildren: function () { this.children = []; },
      querySelector: function () { return null; },
      addEventListener: function (name, callback) { this.listeners[name] = callback; },
      setAttribute: function () {}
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
  const job = {
    id: "run", status: "running", canResume: true,
    options: { playerId: "connection-neural-normalized-search-4-6-1000", trials: null, pairs: 1, workerCount: 1, seed: 3 },
    progress: { completedTrials: 0, totalTrials: null, candidates: [], currentCandidate: null },
    result: null
  };
  const window = {
    PunctStorage: {
      request: async function (url, options) {
        requests.push({ url: url, method: options && options.method });
        if (url.startsWith("/tuning?")) return { jobs: [Object.assign({}, job)] };
        if (url.endsWith("/pause")) { job.status = "pausing"; return {}; }
        if (url.endsWith("/resume")) { job.status = "running"; return Object.assign({}, job); }
        if (options && options.method === "DELETE") { job.status = "cancelled"; return {}; }
        return Object.assign({}, job);
      },
      migrateLegacyStorage: async function () {}
    },
    location: { protocol: "http:" },
    sessionStorage: { getItem: function () {}, setItem: function () {}, removeItem: function () {} },
    setTimeout: function (callback) { timers.push(callback); },
    requestAnimationFrame: function (callback) { callback(); }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "comparison.js"), "utf8"),
    { document: document, window: window });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(elements.get("pause-tuning").hidden, false);
  assert.equal(elements.get("resume-tuning").hidden, true);
  await elements.get("pause-tuning").listeners.click();
  assert.equal(elements.get("pause-tuning").disabled, true);
  job.status = "paused";
  timers.shift()();
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.match(elements.get("tuning-status").textContent, /Tuning paused/);
  assert.equal(elements.get("pause-tuning").hidden, true);
  assert.equal(elements.get("resume-tuning").hidden, false);
  assert.equal(elements.get("run-tuning").disabled, true);
  assert.equal(elements.get("cancel-tuning").hidden, false);
  assert.equal(elements.get("tuning-pairs").value, "1");
  assert.equal(elements.get("tuning-pairs").disabled, true);
  await elements.get("resume-tuning").listeners.click();
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(elements.get("pause-tuning").hidden, false);
  assert.equal(elements.get("resume-tuning").hidden, true);
  await elements.get("pause-tuning").listeners.click();
  job.status = "paused";
  timers.shift()();
  await new Promise(function (resolve) { setImmediate(resolve); });
  await elements.get("cancel-tuning").listeners.click();
  assert.equal(elements.get("resume-tuning").hidden, true);
  assert.equal(elements.get("cancel-tuning").hidden, true);
  assert.equal(elements.get("run-tuning").disabled, false);
  assert.ok(requests.some(function (request) {
    return request.url === "/tuning/run" && request.method === "DELETE";
  }));
});

test("player tuning starts only Best AI without tournament controls", async function () {
  const ids = [
    "tuning-trials", "tuning-pairs", "tuning-workers", "tuning-seed", "run-tuning",
    "pause-tuning", "resume-tuning", "cancel-tuning", "tuning-progress", "tuning-status", "tuning-results"
  ];
  const elements = new Map(ids.map(function (id) {
    return [id, {
      value: "", children: [], events: {},
      get childElementCount() { return this.children.length; },
      appendChild: function (child) { this.children.push(child); },
      replaceChildren: function () { this.children = []; },
      querySelector: function () { return null; },
      addEventListener: function (name, callback) { this.events[name] = callback; },
      setAttribute: function () {}
    }];
  }));
  const document = {
    getElementById: function (id) { return elements.get(id) || null; },
    createElement: function () { throw new Error("Unexpected element"); }
  };
  let submitted;
  const window = {
    location: { protocol: "http:" },
    sessionStorage: { getItem: function () { return null; }, setItem: function () {}, removeItem: function () {} },
    PunctStorage: {
      migrateLegacyStorage: async function () {},
      request: async function (url, options) {
        if (url.startsWith("/tuning?")) return { jobs: [] };
        if (url === "/tuning") { submitted = JSON.parse(options.body); return { id: "started" }; }
        return {
          id: "started", status: "running",
          options: { playerId: "connection-neural-normalized-search-4-6-1000", trials: null, workerCount: 1 },
          progress: { completedTrials: 0, totalTrials: null, candidates: [], currentCandidate: null }
        };
      }
    },
    setTimeout: function () {},
    requestAnimationFrame: function (callback) { callback(); }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "comparison.js"), "utf8"),
    { document: document, window: window });
  await new Promise(function (resolve) { setImmediate(resolve); });
  elements.get("tuning-pairs").value = "1";
  elements.get("tuning-workers").value = "1";
  elements.get("tuning-seed").value = "42";
  await elements.get("run-tuning").events.click();
  assert.equal(submitted.playerId, "connection-neural-normalized-search-4-6-1000");
  assert.equal(submitted.trials, null);
});
