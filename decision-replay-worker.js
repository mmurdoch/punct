"use strict";

importScripts(
  "game.js",
  "feedback.js",
  "computer-players/shared.js",
  "computer-players/neural.js",
  "computer-players/neural-search.js",
  "computer-players/ai.js",
  "prototypes/rust-forcing/index.js",
  "prototypes/rust-forcing/player.js",
  "decision-analysis.js"
);

let rustReady;

self.onmessage = async function (event) {
  try {
    const decision = event.data.decision;
    if (decision && ["best-ai-implementation-6", "best-ai-implementation-7"].includes(decision.aiCodeVersion) &&
        (decision.implementationId || decision.playerId) ===
          self.PunctComputerPlayerModules["connection-neural-normalized-search-4-6-1000"].id) {
      if (!rustReady) {
        rustReady = (async function () {
          const response = await fetch("/prototypes/rust-forcing/punct_player.wasm", { cache: "no-cache" });
          if (!response.ok) throw new Error("Could not load the Rust player (HTTP " + response.status + ").");
          self.PunctRustPlayer.initialize(await response.arrayBuffer());
        })();
      }
      await rustReady;
    }
    self.postMessage({ result: self.PunctDecisionAnalysis.replayDecision(event.data) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
