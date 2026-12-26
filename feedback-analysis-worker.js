"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const DecisionAnalysis = require("./decision-analysis.js");

try {
  parentPort.postMessage({ result: {
    decision: DecisionAnalysis.replayDecision(workerData),
    current: DecisionAnalysis.askCurrentAi(workerData),
    comparison: DecisionAnalysis.compareMoves(workerData)
  } });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
