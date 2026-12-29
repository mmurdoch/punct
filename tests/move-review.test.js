"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

async function suggestionPage(played, alternative, player, verdict) {
  const elements = new Map();
  const requests = [];
  function element() {
    return {
      value: "", textContent: "", hidden: false,
      listeners: {},
      addEventListener: function (name, handler) { this.listeners[name] = handler; },
      appendChild: function () {},
      replaceChildren: function () {},
      setAttribute: function () {}
    };
  }
  const document = {
    getElementById: function (id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
    createElement: element,
    querySelectorAll: function () { return []; },
    querySelector: element,
    addEventListener: function () {}
  };
  const move = { type: "place", pieceId: "piece", anchor: { q: 0, r: 0 }, orientation: 0 };
  const suggestion = {
    game: {}, before: player === "black" ? [move] : [], played: move, alternative: move,
    comparison: {
      verdict: verdict || { basis: "proven", favors: "preferred" },
      played: { tactics: { result: played } },
      alternative: { tactics: { result: alternative } }
    }
  };
  const window = {
    PunctGame: { createGameState: function () {}, loadGameState: function () { return { turn: player }; },
      validateAction: function () { return { valid: true }; } },
    PunctBoard: {
      describeAction: function () { return "a move"; },
      draw: function () {},
      nextLegalOrientation: function () { return 0; },
      positionAction: function (position, draft) {
        return { action: Object.assign({}, draft, { anchor: { q: 3, r: -5 } }) };
      },
      groupInventory: function () { return []; },
      renderReadOnlyReserve: function () {}
    },
    PunctFeedback: {
      REASONS: [], readFilters: function () { return {}; },
      gameLabel: function () { return "Game"; }, gameDetail: function () { return "Details"; },
      toAction: function (action) { return action; },
      validateAlternative: function (position, played, action) { return action; }
    },
    PunctStorage: { request: async function (url, options) {
      if (options) {
        requests.push({ url: url, options: options });
        return { saved: true };
      }
      return url === "/suggestions" ? { items: [{ id: "1" }] } : suggestion;
    } },
    location: { search: "?suggestion=1" },
    history: { replaceState: function () {} },
    addEventListener: function () {},
    clearTimeout: function () {}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "move-review.js"), "utf8"),
    { document: document, window: window, URLSearchParams: URLSearchParams });
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(elements.get("review-message").textContent, "");
  elements.requests = requests;
  elements.suggestion = suggestion;
  return elements;
}

test("suggestions explain a proven loss and an unresolved alternative for either player", async function () {
  for (const [player, opponent] of [["black", "White"], ["white", "Black"]]) {
    const elements = await suggestionPage("forced-loss", "unknown", player);
    assert.match(elements.get("suggestion-verdict").textContent, /proven loss.*might avoid it.*hasn't been established/);
    assert.match(elements.get("suggestion-played-evidence").textContent,
      new RegExp(opponent + " can play a threat that " + (player === "black" ? "Black" : "White") +
        " can't stop, then win on the next turn"));
    assert.match(elements.get("suggestion-alternative-evidence").textContent,
      new RegExp("No immediate win was found for " + opponent + ".*only some threats were checked.*may still"));
  }
});

test("other tactical results do not claim a recorded loss or proven safety", async function () {
  const winning = await suggestionPage("forced-win", "unknown", "black");
  assert.doesNotMatch(winning.get("suggestion-verdict").textContent, /recorded move is a proven loss/);
  const safe = await suggestionPage("loses", "safe", "black");
  assert.match(safe.get("suggestion-alternative-evidence").textContent, /doesn't prove the move is safe/);
  assert.doesNotMatch(safe.get("suggestion-verdict").textContent, /might avoid it/);
});

test("prefer original submits the displayed alternative as the dispreferred move", async function () {
  const elements = await suggestionPage("loses", "safe", "black");
  const button = elements.get("suggestion-prefer-original");
  assert.equal(button.hidden, false);
  assert.equal(button.disabled, false);
  elements.get("change-move").listeners.click();
  button.listeners.click();
  assert.match(elements.get("review-save-status").textContent, /Use or cancel/);
  assert.equal(elements.requests.length, 0);
  elements.get("board").listeners.click({
    target: { closest: function () { return { getAttribute: function () { return "3,-5"; } }; } }
  });
  elements.get("use-move").listeners.click();
  button.listeners.click();
  await new Promise(function (resolve) { setImmediate(resolve); });
  assert.equal(elements.requests.length, 1);
  assert.equal(elements.requests[0].url, "/suggestions/1/decision");
  assert.deepEqual(JSON.parse(elements.requests[0].options.body), {
    decision: "prefer-original", alternative: Object.assign({}, elements.suggestion.alternative, {
      anchor: { q: 3, r: -5 }
    })
  });
});
