"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("input and output weights appear in hover tooltips rather than diagram labels", async function () {
  const elements = new Map();
  function element(tag) {
    return {
      tag: tag, attributes: {}, children: [], textContent: "", events: {}, style: {},
      offsetWidth: 200, offsetHeight: 20,
      setAttribute: function (name, value) { this.attributes[name] = value; },
      appendChild: function (child) { this.children.push(child); },
      replaceChildren: function (child) { this.children = [child]; },
      addEventListener: function (name, callback) { this.events[name] = callback; }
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
    innerWidth: 800, innerHeight: 600,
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
  const hitTargets = svg.children.filter(function (child) { return child.tag === "g"; })[1].children;
  assert.equal(hitTargets.length, 16);
  const tooltip = elements.get("network-tooltip");
  hitTargets[15].events.mouseenter({ clientX: 790, clientY: 590 });
  assert.equal(tooltip.hidden, false);
  assert.equal(tooltip.textContent, "H2.1 to evaluation output: -0.75");
  assert.equal(tooltip.style.left, "592px");
  assert.equal(tooltip.style.top, "572px");
  hitTargets[15].events.mouseleave();
  assert.equal(tooltip.hidden, true);
  hitTargets[0].events.mouseenter({ clientX: 10, clientY: 20 });
  assert.equal(tooltip.textContent, "Opponent connection (sum) to H1.1: 0");
  hitTargets[0].events.mouseleave();
  assert.ok(svg.children.some(function (child) { return child.textContent === "bias 0.25"; }));
});
