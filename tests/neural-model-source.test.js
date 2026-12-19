"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");
const NeuralPlayer = require("../computer-players/neural.js");
const NeuralModelSource = require("../computer-players/neural-model-source.js");

test("updates the built-in neural model source atomically", function () {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "punct-neural-model-"));
  const sourcePath = path.join(directory, "neural.js");
  const originalSource = fs.readFileSync(require.resolve("../computer-players/neural.js"), "utf8");
  const model = NeuralPlayer.createInitialModel();
  model.hiddenWeights[0][0] = 0.5;

  try {
    fs.writeFileSync(sourcePath, originalSource, "utf8");
    assert.equal(NeuralModelSource.updateInitialModelFile(sourcePath, model), true);

    const updatedSource = fs.readFileSync(sourcePath, "utf8");
    new vm.Script(updatedSource);
    assert.match(updatedSource, /^\s+0\.5,$/m);
    assert.equal(NeuralModelSource.updateInitialModelFile(sourcePath, model), false);

    model.hiddenBiases[0] = 0.25;
    assert.equal(NeuralModelSource.updateInitialModelFile(sourcePath, model), true);
    const updatedAgain = fs.readFileSync(sourcePath, "utf8");
    new vm.Script(updatedAgain);
    assert.match(updatedAgain, /^\s+0\.25,$/m);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("rejects neural source files without the expected model block", function () {
  assert.throws(function () {
    NeuralModelSource.replaceInitialModel("const INITIAL_MODEL = {};", NeuralPlayer.createInitialModel());
  }, /Could not locate the neural default model/);
});
