"use strict";

importScripts(
  "game.js",
  "computer-players/shared.js",
  "computer-players/neural.js",
  "computer-players/neural-search.js",
  "computer-players/ai.js",
  "prototypes/rust-forcing/index.js",
  "prototypes/rust-forcing/player.js"
);

const PLAYER_ID = "connection-neural-normalized-search-4-6-1000";
let rustReady;

function loadRustPlayer() {
  if (!rustReady) {
    rustReady = (async function () {
      const response = await fetch("/prototypes/rust-forcing/punct_player.wasm", { cache: "no-cache" });
      if (!response.ok) throw new Error("Could not load the Rust player (HTTP " + response.status + ").");
      self.PunctRustPlayer.initialize(await response.arrayBuffer());
    })();
  }
  return rustReady;
}

function createRandom(seed) {
  let state = seed >>> 0;
  function random() {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  }
  random.getState = function () { return state; };
  return random;
}

self.onmessage = async function (event) {
  try {
    const response = await fetch("/api/best-ai-model", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load the Best AI model (HTTP " + response.status + ").");
    const data = await response.json();
    const model = self.PunctComputerPlayerModules["connection-neural-1"].validateModel(data.model);
    await loadRustPlayer();
    const seed = self.crypto && self.crypto.getRandomValues
      ? self.crypto.getRandomValues(new Uint32Array(1))[0]
      : Math.floor(Math.random() * 4294967296);
    const random = createRandom(seed);
    let summary = null;
    const computer = self.PunctComputerPlayerModules[PLAYER_ID];
    const searchParameters = computer.getSearchParameters();
    const started = performance.now();
    const action = self.PunctRustPlayer
      .chooseAction(event.data.state, event.data.player, Object.assign({}, searchParameters, {
        model: model, random: random, onDecision: function (value) { summary = value; }
      }));
    const thinkingTimeMs = performance.now() - started;
    self.postMessage({
      action: action,
      decision: action ? {
        schemaVersion: 1,
        playerId: PLAYER_ID,
        player: event.data.player,
        engineVersion: "2",
        aiCodeVersion: computer.codeVersion,
        model: model,
        searchParameters: searchParameters,
        thinkingTimeMs: thinkingTimeMs,
        random: { algorithm: "mulberry32", before: seed, after: random.getState() },
        summary: summary
      } : null
    });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
