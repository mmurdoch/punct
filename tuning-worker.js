"use strict";

const { parentPort, workerData } = require("node:worker_threads");
const WeightTuner = require("./tune-weights.js");
let cancelled = false;

parentPort.on("message", function (message) {
  if (message && message.type === "cancel") cancelled = true;
});

WeightTuner.tune(Object.assign({}, workerData, {
  isCancelled: function () { return cancelled; },
  onProgress: function (progress) {
    parentPort.postMessage({ type: "progress", progress: progress });
  },
  onImprovement: function (improvement) {
    parentPort.postMessage({ type: "improvement", improvement: improvement });
  }
})).then(function (result) {
  parentPort.postMessage({ type: "complete", result: result });
  parentPort.close();
}).catch(function (error) {
  parentPort.postMessage({ type: "error", error: error.message });
  parentPort.close();
});
