"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const AI = require("../computer-players/ai.js");
const Tournament = require("../tournament.js");
const { compare } = require("../prototypes/rust-forcing/compare-defense.js");

test("comparison uses the current model for both sides and reports paired results", async function (context) {
  const model = AI.getModel();
  model.outputBias += 1;
  const base = "connection-neural-normalized-search-4-6-1000-tuning-";
  context.mock.method(globalThis, "fetch", async function (url) {
    assert.equal(url, "http://127.0.0.1:1234/api/best-ai-model");
    return { ok: true, json: async function () { return { model: model }; } };
  });
  context.mock.method(Tournament, "run", async function (options) {
    assert.equal(options.pairs, 2);
    assert.equal(options.seed, 42);
    assert.deepEqual(options.championOptions.model, model);
    assert.deepEqual(options.challengerOptions.model, model);
    assert.equal(options.challengerOptions.experimentalFastForcingThreats, true);
    const action = function (player, status) {
      return { decision: { playerId: base + player, summary: { forcedWin: { status: status } } } };
    };
    return {
      championId: base + "baseline", challengerId: base + "candidate",
      summary: { interrupted: 1 },
      matches: [
        { status: "completed", championColor: "white", winnerId: base + "candidate",
          actions: [{}, action("candidate", "found")] },
        { status: "completed", championColor: "black", winnerId: null,
          actions: [{}, action("baseline", "not-found")] },
        { status: "interrupted", championColor: "white", actions: [] },
        { status: "completed", championColor: "black", winnerId: null, actions: [] }
      ]
    };
  });
  context.mock.method(console, "error", function () {});
  const report = await compare(["2", "42", "http://127.0.0.1:1234"]);
  assert.deepEqual(report.model, model);
  assert.match(report.modelSha256, /^[0-9a-f]{64}$/);
  assert.equal(report.comparison.challengerScore, 0.75);
  assert.equal(report.sequentialComparison.completedPairs, 1);
  assert.equal(report.sequentialComparison.excludedPairs, 1);
  assert.deepEqual(report.forcedWinsAllowed, {
    baseline: { checked: 1, found: 1 },
    candidate: { checked: 1, found: 0 }
  });
});

test("comparison defaults to 20 pairs and fails explicitly for invalid inputs or model loading", async function (context) {
  context.mock.method(globalThis, "fetch", async function () { return { ok: false, status: 503 }; });
  await assert.rejects(compare([]), /HTTP 503/);
  await assert.rejects(compare(["0"]), /Pairs must be/);
  await assert.rejects(compare(["20", "-1"]), /Seed must be/);
  context.mock.method(Tournament, "run", async function (options) {
    assert.equal(options.pairs, 20);
    assert.equal(options.seed, 1);
    return { matches: [], summary: { interrupted: 0 },
      championId: options.championId, challengerId: options.challengerId };
  });
  globalThis.fetch.mock.mockImplementation(async function (url) {
    assert.equal(url, "http://127.0.0.1:4173/api/best-ai-model");
    return { ok: true, json: async function () { return { model: AI.getModel() }; } };
  });
  context.mock.method(console, "error", function () {});
  const report = await compare([]);
  assert.equal(report.pairs, 20);
  assert.equal(report.seed, 1);
});
