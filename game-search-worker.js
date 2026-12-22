"use strict";

importScripts(
  "game.js",
  "computer-players/shared.js",
  "computer-players/neural.js",
  "computer-players/neural-search.js",
  "computer-players/normalized-baseline-search.js"
);

self.onmessage = async function (event) {
  try {
    const response = await fetch("/api/best-ai-model", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load the Best AI model (HTTP " + response.status + ").");
    const data = await response.json();
    const model = self.PunctComputerPlayerModules["connection-neural-1"].validateModel(data.model);
    const action = self.PunctComputerPlayerModules["connection-neural-normalized-search-4-6-1000"]
      .chooseAction(event.data.state, event.data.player, { model: model });
    self.postMessage({ action: action });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
