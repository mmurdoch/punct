"use strict";

importScripts(
  "game.js",
  "feedback.js",
  "computer-players/shared.js",
  "computer-players/neural.js",
  "computer-players/neural-search.js",
  "computer-players/ai.js",
  "decision-analysis.js"
);

self.onmessage = function (event) {
  try {
    self.postMessage({ result: self.PunctDecisionAnalysis.replayDecision(event.data) });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
