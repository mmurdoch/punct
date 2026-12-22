"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("connection weights appear in line tooltips rather than diagram labels", async function () {
  const elements = new Map();
  function element(tag) {
    return {
      tag: tag, attributes: {}, children: [], textContent: "",
      setAttribute: function (name, value) { this.attributes[name] = value; },
      appendChild: function (child) { this.children.push(child); },
      replaceChildren: function (child) { this.children = [child]; },
      addEventListener: function () {}
    };
  }
  const document = {
    getElementById: function (id) {
      if (!elements.has(id)) elements.set(id, element("div"));
      return elements.get(id);
    },
    createElementNS: function (namespace, tag) { return element(tag); }
  };
  const weights = Array(14).fill(0);
  weights[7] = -0.35787783171981574;
  const model = {
    hiddenWeights: [weights], hiddenBiases: [0.25],
    extraHiddenLayers: [{ weights: [[0.5]], biases: [0] }],
    outputWeights: [-0.75], outputBias: 0
  };
  const window = {
    PunctComputerPlayerModules: {
      "connection-neural-1": { validateModel: function (value) { return value; } }
    },
    PunctStorage: { request: async function (url) {
      assert.equal(url, "/best-ai-model");
      return { model: model };
    } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "neural-network.js"), "utf8"),
    { document: document, window: window });
  await new Promise(function (resolve) { setImmediate(resolve); });

  const svg = elements.get("network-diagram").children[0];
  const edges = svg.children.find(function (child) { return child.tag === "g"; }).children;
  assert.equal(edges.length, 16);
  assert.equal(edges[7].children[0].textContent, "Own best route to H1.1: -0.35787783171981574");
  assert.equal(edges[0].children[0].textContent, "Opponent connection (sum) to H1.1: 0");
  assert.equal(edges[14].children[0].textContent, "H1.1 to H2.1: 0.5");
  assert.equal(edges[15].children[0].textContent, "H2.1 to evaluation output: -0.75");
  assert.equal(svg.children.filter(function (child) { return child.tag === "g"; }).length, 1);
  assert.ok(svg.children.some(function (child) { return child.textContent === "bias 0.25"; }));
});
