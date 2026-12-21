"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise(function (onResolve, onReject) {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise: promise, resolve: resolve, reject: reject };
}

function createPage() {
  const elements = new Map();
  const requests = [];
  const migration = deferred();
  const events = {};
  function element() {
    return {
      hidden: false, value: "", textContent: "", children: [], events: {},
      addEventListener: function (name, handler) { this.events[name] = handler; },
      appendChild: function (child) { this.children.push(child); },
      replaceChildren: function () { this.children = []; }
    };
  }
  const document = {
    getElementById: function (id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    createElement: element
  };
  const window = {
    location: { protocol: "http:" },
    PunctStorage: {
      migrateLegacyStorage: function () { return migration.promise; },
      request: function () {
        const request = deferred();
        requests.push(request);
        return request.promise;
      }
    },
    addEventListener: function (name, handler) { events[name] = handler; },
    setTimeout: setTimeout,
    clearTimeout: clearTimeout
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "records.js"), "utf8"),
    { document: document, window: window, URLSearchParams: URLSearchParams });
  return { elements: elements, requests: requests, migration: migration, events: events };
}

function nextTurn() {
  return new Promise(function (resolve) { setImmediate(resolve); });
}

test("loading indicator covers migration, requests, errors, and overlapping refreshes", async function () {
  const page = createPage();
  const loading = page.elements.get("records-loading");
  const status = page.elements.get("records-status");
  assert.equal(loading.hidden, false);
  page.events.focus();
  assert.equal(page.requests.length, 0);
  page.migration.resolve({ imported: false });
  await nextTurn();
  assert.equal(loading.hidden, false);
  assert.match(status.textContent, /Loading records/);

  page.events.focus();
  page.requests[0].resolve({ records: [], total: 0 });
  await nextTurn();
  assert.equal(loading.hidden, false);
  page.requests[1].resolve({ records: [], total: 0 });
  await nextTurn();
  assert.equal(loading.hidden, true);
  assert.match(status.textContent, /No saved games/);

  page.events.focus();
  assert.equal(loading.hidden, false);
  page.requests[2].reject(new Error("request failed"));
  await nextTurn();
  assert.equal(loading.hidden, true);
  assert.match(status.textContent, /request failed/);
});

test("loading indicator hides when migration fails", async function () {
  const page = createPage();
  page.migration.reject(new Error("migration failed"));
  await nextTurn();
  assert.equal(page.elements.get("records-loading").hidden, true);
  assert.match(page.elements.get("records-status").textContent, /migration failed/);
});
