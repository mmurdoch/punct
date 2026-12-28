"use strict";

const crypto = require("node:crypto");
const Neural = require("../../computer-players/neural.js");
const Tournament = require("../../tournament.js");

const base = "connection-neural-normalized-search-4-6-1000-tuning-";

async function compare(args) {
  if (args.length > 3) throw new Error("Usage: node compare-defense.js [pairs] [seed] [server-url]");
  const pairs = args[0] === undefined ? 20 : Number(args[0]);
  const seed = args[1] === undefined ? 1 : Number(args[1]);
  if (!Number.isInteger(pairs) || pairs < 1 || pairs > Tournament.MAX_PAIRS) {
    throw new Error("Pairs must be an integer from 1 to " + Tournament.MAX_PAIRS + ".");
  }
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
    throw new Error("Seed must be an integer from 0 to 4294967295.");
  }
  const server = args[2] || "http://127.0.0.1:4173";
  const modelUrl = new URL("/api/best-ai-model", server).href;
  const response = await fetch(modelUrl);
  if (!response.ok) throw new Error("Could not load Best AI model: HTTP " + response.status);
  const model = Neural.validateModel((await response.json()).model);
  const modelHash = crypto.createHash("sha256").update(JSON.stringify(model)).digest("hex");

  console.error("Running " + pairs + " colour-swapped pairs using the model from " + modelUrl);
  const result = await Tournament.run({
    championId: base + "baseline",
    challengerId: base + "candidate",
    pairs: pairs,
    seed: seed,
    championOptions: { model: model, experimentalFastForcingThreats: false },
    challengerOptions: { model: model, experimentalFastForcingThreats: true },
    onMatch: function (match, count, total) {
      const outcome = match.status !== "completed" ? match.interruptedReason :
        match.winnerId === base + "baseline" ? "baseline win" :
          match.winnerId === base + "candidate" ? "candidate win" : "draw";
      const color = match.status === "completed" && match.winnerId ? " (" + match.winnerColor + ")" : "";
      console.error("Game " + count + "/" + total + ": " + outcome + color + ", " + match.plies + " plies");
    }
  });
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
  const scores = [];
  let excludedPairs = 0;
  for (let index = 0; index < result.matches.length; index += 2) {
    const score = Tournament.scoreCompletedPair(
      result.matches.slice(index, index + 2), result.championId, result.challengerId
    );
    if (score === null) excludedPairs += 1;
    else scores.push(score);
  }
  return {
    pairs: pairs,
    seed: seed,
    modelSource: modelUrl,
    modelSha256: modelHash,
    model: model,
    summary: result.summary,
    comparison: Tournament.analyzeComparison(result.matches, result.championId, result.challengerId),
    sequentialComparison: Tournament.analyzeSequentialScores(scores, {
      excludedPairs: excludedPairs, stopReason: "completed"
    }),
    forcedWinsAllowed: forcedWinsAllowed
  };
}

if (require.main === module) {
  compare(process.argv.slice(2)).then(function (report) {
    console.log(JSON.stringify(report, null, 2));
    if (report.summary.interrupted) process.exitCode = 1;
  }).catch(function (error) {
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { compare: compare };
