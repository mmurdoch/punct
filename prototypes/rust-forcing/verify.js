"use strict";

const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const Game = require("../../game.js");
const Shared = require("../../computer-players/shared.js");
const Fixtures = require("../../tests/fixtures/forcing-games.js");
const Rust = require("./index.js");

function referenceRanking(state) {
  const player = state.turn;
  return Shared.generateCandidates(state, player, null, true).map(function (action) {
    const trial = Game.cloneState(state);
    const applied = Game.applyAction(trial, action, player);
    if (!applied.valid) throw new Error("Generated invalid attack: " + applied.reason);
    if (trial.result && trial.winner !== player) return null;
    const features = trial.result ? null : Shared.extractPositionFeatures(trial, player);
    return {
      action: action,
      bestRoute: features ? features.ownBestRoute * 40 : -1,
      connection: features ? features.ownConnection * 40 : -1
    };
  }).filter(Boolean).sort(function (a, b) {
    return a.bestRoute - b.bestRoute || a.connection - b.connection;
  });
}

function position(actions) {
  return Game.loadGameState(Game.createGameState(actions));
}

const finalDraw = Game.createInitialState();
finalDraw.inventory.white = [finalDraw.inventory.white[0]];
const finalLoss = position(Fixtures.RACE);
finalLoss.inventory.white = [finalLoss.inventory.white[0]];
const finalWin = position(Fixtures.RACE);
finalWin.turn = "black";
finalWin.inventory.black = [finalWin.inventory.black[0]];
const cases = [
  ["opening", position([])],
  ["middle", position(Fixtures.RACE.slice(0, 10))],
  ["late", position(Fixtures.RACE)],
  ["forced-win position", position(Fixtures.FORCED_WIN)],
  ["last-reserve draw", finalDraw],
  ["last-reserve loss", finalLoss],
  ["last-reserve win", finalWin]
];

const runs = process.argv.includes("--benchmark") ? 5 : 1;
function median(values) {
  values.sort(function (a, b) { return a - b; });
  return Math.round(values[Math.floor(values.length / 2)]);
}

for (const [name, state] of cases) {
  const expected = referenceRanking(state);
  const actual = Rust.rankAttacks(state, state.turn);
  assert.equal(actual.length, expected.length, name + " candidate count");
  for (let index = 0; index < expected.length; index += 1) {
    assert.deepEqual(actual[index].action, expected[index].action, name + " ranking at " + index);
    assert.ok(Math.abs(actual[index].bestRoute - expected[index].bestRoute) < 1e-9, name + " best route");
    assert.ok(Math.abs(actual[index].connection - expected[index].connection) < 1e-9, name + " connection");
  }
  assert.deepEqual(
    Rust.analyzeForcingWinningAction(state, state.turn, 1),
    Shared.analyzeForcingWinningAction(state, state.turn, 1),
    name + " one-candidate forcing analysis"
  );
  const referenceTimes = [];
  const prototypeTimes = [];
  let reference;
  for (let run = 0; run < runs; run += 1) {
    const referenceStart = performance.now();
    reference = Shared.analyzeForcingWinningAction(state, state.turn, 16);
    referenceTimes.push(performance.now() - referenceStart);
    const rustStart = performance.now();
    const prototype = Rust.analyzeForcingWinningAction(state, state.turn, 16);
    prototypeTimes.push(performance.now() - rustStart);
    assert.deepEqual(prototype, reference, name + " forcing analysis");
  }
  console.log(name + ": " + actual.length + " ranked attacks; reference " +
    median(referenceTimes) + " ms; Rust prototype " + median(prototypeTimes) +
    " ms; result " + reference.status + " (" + runs + " run" + (runs === 1 ? "" : "s, median") + ")");
}
