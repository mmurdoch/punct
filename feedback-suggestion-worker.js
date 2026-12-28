"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const Analysis = require("./decision-analysis.js");

try {
  const current = Analysis.askCurrentAi(workerData);
  const choice = current.runs.find(function (run) { return run.matches === "other"; });
  if (!choice) {
    parentPort.postMessage({ result: null });
  } else {
    const input = Object.assign({}, workerData, { alternative: choice.action });
    const comparison = Analysis.compareMoves(input);
    const losing = ["loses", "forced-loss"].includes(comparison.alternative.tactics.result);
    const provenWorse = comparison.verdict.basis === "proven" && comparison.verdict.favors === "played";
    parentPort.postMessage({ result: losing || provenWorse ? null : { alternative: choice.action, comparison: comparison } });
  }
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
