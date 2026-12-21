"use strict";

importScripts(
  "game.js",
  "computer-players/shared.js",
  "computer-players/neural.js",
  "computer-players/neural-search.js",
  "computer-players/normalized-baseline-search.js"
);

self.onmessage = function (event) {
  try {
    const action = self.PunctComputerPlayerModules["connection-neural-normalized-search-4-6-1000"]
      .chooseAction(event.data.state, event.data.player);
    self.postMessage({ action: action });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
