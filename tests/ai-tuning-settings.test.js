"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

test("AI tuning loads, validates, and saves the worker preference", async function () {
  const elements = new Map();
  function element() {
    return {
      value: "", max: "", textContent: "", children: [], events: {}, style: {},
      classList: { toggle: function () {} },
      addEventListener: function (name, callback) { this.events[name] = callback; },
      appendChild: function (child) { this.children.push(child); },
      append: function (...children) { this.children.push(...children); },
      replaceChildren: function () { this.children = []; },
      setAttribute: function () {}
    };
  }
  const document = {
    getElementById: function (id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    createElement: element,
    querySelector: function () { return null; }
  };
  const requests = [];
  const window = {
    PunctStorage: { request: async function (url, options) {
      requests.push({ url: url, options: options });
      if (url === "/experiment-workflow") return { workflow: null };
      if (options && options.method === "PUT") return { workerCount: JSON.parse(options.body).workerCount };
      return { workerCount: 10, maxWorkerCount: 50 };
    } },
    clearTimeout: function () {},
    setTimeout: function () {}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "ai-tuning.js"), "utf8"),
    { document: document, window: window });
  await new Promise(function (resolve) { setImmediate(resolve); });
  const input = elements.get("workflow-worker-preference");
  const save = elements.get("save-workflow-workers");
  assert.equal(input.value, "10");
  assert.equal(input.max, "50");
  assert.equal(save.disabled, false);
  input.value = "51";
  await save.events.click();
  assert.match(elements.get("workflow-worker-status").textContent, /Choose 1 to 50/);
  assert.equal(requests.filter(function (request) { return request.options && request.options.method === "PUT"; }).length, 0);
  input.value = "7";
  await save.events.click();
  assert.equal(JSON.parse(requests.at(-1).options.body).workerCount, 7);
  assert.match(elements.get("workflow-worker-status").textContent, /Saved preference: 7/);
});
