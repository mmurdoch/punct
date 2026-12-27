"use strict";

const Tournament = require("../../tournament.js");

const pairs = process.argv[2] === undefined ? 1 : Number(process.argv[2]);
const seed = process.argv[3] === undefined ? 1 : Number(process.argv[3]);
const base = "connection-neural-normalized-search-4-6-1000-tuning-";

Tournament.run({
  championId: base + "baseline",
  challengerId: base + "candidate",
  pairs: pairs,
  seed: seed,
  challengerOptions: { experimentalFastForcingThreats: true },
  onMatch: function (match, count) {
    console.error("Game " + count + ": " + match.status + ", winner " +
      (match.winnerColor || "draw") + ", " + match.plies + " plies");
  }
}).then(function (result) {
  const forcedWinsAllowed = {
    baseline: { checked: 0, found: 0 },
    candidate: { checked: 0, found: 0 }
  };
  result.matches.filter(function (match) { return match.status === "completed"; })
    .forEach(function (match) {
      match.actions.slice(1).forEach(function (action) {
        const decision = action.decision;
        if (!decision || !decision.summary || !decision.summary.forcedWin) return;
        const defender = decision.playerId === base + "baseline" ? "candidate" : "baseline";
        forcedWinsAllowed[defender].checked += 1;
        if (decision.summary.forcedWin.status === "found") forcedWinsAllowed[defender].found += 1;
      });
    });
  console.log(JSON.stringify({
    pairs: pairs,
    seed: seed,
    summary: result.summary,
    comparison: Tournament.analyzeComparison(result.matches, result.championId, result.challengerId),
    forcedWinsAllowed: forcedWinsAllowed
  }, null, 2));
  if (result.matches.some(function (match) { return match.status !== "completed"; })) {
    process.exitCode = 1;
  }
}).catch(function (error) {
  console.error(error);
  process.exitCode = 1;
});
