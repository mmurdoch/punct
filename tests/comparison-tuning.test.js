"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("player tuning displays live and finished move counts for each game", async function () {
  const elements = new Map();
  const timers = [];
  function element() {
    return {
      children: [], textContent: "", value: "", className: "",
      get childElementCount() { return this.children.length; },
      appendChild: function (child) { this.children.push(child); },
      replaceChildren: function () { this.children = []; },
      querySelector: function () { return null; },
      addEventListener: function () {},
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
  let job = {
    status: "running", options: { trials: 1, workerCount: 2 },
    progress: { completedTrials: 0, totalTrials: 1, candidates: [], currentCandidate: candidate }
  };
  const window = {
    PunctTournament: { PLAYERS: {} },
    PunctStorage: {
      request: async function () { return job; },
      migrateLegacyStorage: async function () { return { imported: false }; }
    },
    location: { protocol: "file:" },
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

  candidate.gameMoves[1].status = "finished";
  job = {
    status: "completed", options: { trials: 1, workerCount: 2 },
    progress: { completedTrials: 1, totalTrials: 1, candidates: [candidate], currentCandidate: null },
    result: { candidates: [candidate], best: null }
  };
  timers.shift()();
  await new Promise(function (resolve) { setImmediate(resolve); });
  rendered = text(elements.get("tuning-results"));
  assert.match(rendered, /Pair 2, game 2 \(candidate white\): 2 · finished/);
});

test("player tuning restores the latest interrupted run", async function () {
  const elements = new Map();
  function element() {
    return {
      children: [], textContent: "", value: "",
      get childElementCount() { return this.children.length; },
      appendChild: function (child) { this.children.push(child); },
      replaceChildren: function () { this.children = []; },
      querySelector: function () { return null; },
      addEventListener: function () {},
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
      request: async function (url) {
        if (url === "/tuning?limit=1") {
          return { jobs: [{
            id: "saved", status: "interrupted", options: { trials: 1 },
            progress: { completedTrials: 0, totalTrials: 1, candidates: [], currentCandidate: {
              index: 0, completedGames: 0, totalGames: 2, moves: 1,
              gameMoves: [{ pairIndex: 0, gameIndex: 0, moves: 1, status: "running" }],
              score: { wins: 0, draws: 0, losses: 0, value: 0 }
            } },
            result: null
          }] };
        }
        if (url === "/settings/worker-count") return { workerCount: 1, availableCpuCount: 1 };
        if (url === "/tournaments?limit=1") return { tournaments: [] };
        throw new Error("Unexpected request: " + url);
      },
      migrateLegacyStorage: async function () { return { imported: false }; }
    },
    location: { protocol: "http:" },
    sessionStorage: { getItem: function () { return "outdated"; }, removeItem: function () {} },
    setTimeout: function () {},
    requestAnimationFrame: function (callback) { callback(); }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "comparison.js"), "utf8"),
    { document: document, window: window });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.match(elements.get("tuning-status").textContent, /interrupted by a server restart/);
  function text(node) { return [node.textContent].concat(node.children.map(text)).join(" "); }
  assert.match(text(elements.get("tuning-results")), /1 · interrupted/);
  assert.equal(elements.get("run-tuning").disabled, false);
});
