"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const Game = require("./game.js");
const Feedback = require("./feedback.js");
const { hash } = require("./feedback-store.js");
const Neural = require("./computer-players/neural.js");
const AI = require("./computer-players/ai.js");
const Tournament = require("./tournament.js");
const Tuner = require("./tune-weights.js");
const Rust = require("./prototypes/rust-forcing/player.js");
const ForcingGames = require("./tests/fixtures/forcing-games.js");
const TacticalGame = require("./tests/fixtures/tactical-game.js");

const BASELINE = AI.id + "-tuning-baseline";
const CANDIDATE = AI.id + "-tuning-candidate";
const RUNTIME_FILES = [
  "validate-preferences.js", "game.js", "feedback.js", "feedback-store.js", "tournament.js",
  "tournament-worker.js", "tune-weights.js", "computer-players/index.js",
  "computer-players/shared.js", "computer-players/neural.js", "computer-players/neural-search.js",
  "computer-players/ai.js", "prototypes/rust-forcing/player.js", "prototypes/rust-forcing/index.js",
  "prototypes/rust-forcing/punct_player.wasm", "tests/fixtures/forcing-games.js",
  "tests/fixtures/tactical-game.js"
];
const TACTICS = [
  { id: "immediate-win", before: TacticalGame.ACTIONS, expectation: "win immediately" },
  { id: "immediate-defense", before: TacticalGame.ACTIONS.slice(0, 21),
    expectation: "prevent an immediate opposing win" },
  { id: "forced-win", before: ForcingGames.FORCED_WIN, expectation: "win immediately or force a win next turn" }
];

function fingerprint() {
  return hash(RUNTIME_FILES.map(function (file) {
    return [file, fs.readFileSync(path.join(__dirname, file)).toString("base64")];
  }));
}

function integer(value, name, minimum, maximum) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(name + " must be an integer from " + minimum + " to " + maximum + ".");
  }
  return parsed;
}

function parseArgs(args) {
  const mode = args[0];
  if (!["positions", "matches"].includes(mode)) {
    throw new Error("Choose positions or matches. See README for usage.");
  }
  const names = { "--experiment": "experiment", "--output": "output", "--seed": "seed",
    "--pairs": "pairs", "--workers": "workers", "--previous": "previous", "--max-plies": "maxPlies" };
  const result = { mode: mode };
  for (let index = 1; index < args.length; index += 1) {
    const name = args[index];
    const key = names[name];
    if (!key || !args[index + 1] || args[index + 1].startsWith("--")) {
      throw new Error("Invalid option or missing value: " + name);
    }
    if (result[key] !== undefined) throw new Error(name + " may only be specified once.");
    result[key] = args[++index];
  }
  if (!result.experiment || !result.output) throw new Error("--experiment and --output are required.");
  if (mode === "positions" && (result.pairs || result.workers || result.previous || result.maxPlies)) {
    throw new Error("--pairs, --workers, --previous and --max-plies apply only to matches.");
  }
  if (mode === "matches" && !result.pairs) throw new Error("--pairs is required for matches.");
  if (result.seed !== undefined) result.seed = integer(result.seed, "Seed", 0, 4294967295);
  if (result.pairs !== undefined) result.pairs = integer(result.pairs, "Pairs", 1, Tournament.MAX_PAIRS);
  if (result.workers !== undefined) result.workers = integer(result.workers, "Workers", 1, 50);
  if (result.maxPlies !== undefined) {
    result.maxPlies = integer(result.maxPlies, "Max plies", 1, Tournament.DEFAULT_MAX_PLIES);
  }
  return result;
}

function loadExperiment(filename) {
  const report = JSON.parse(fs.readFileSync(filename, "utf8"));
  const snapshot = report.snapshot;
  if (!snapshot || snapshot.schemaVersion !== 1 || snapshot.aiCodeVersion !== AI.codeVersion ||
      !Array.isArray(snapshot.examples)) {
    throw new Error("Experiment snapshot is missing or uses a different Best AI code version.");
  }
  const baseline = Neural.validateModel(snapshot.baselineModel);
  const candidate = Neural.validateModel(report.candidateModel);
  if (snapshot.aiKey !== hash([baseline, AI.codeVersion]).slice(0, 16)) {
    throw new Error("Experiment baseline does not match its saved AI key.");
  }
  const games = new Map();
  const positions = new Set();
  const ids = new Set();
  snapshot.examples.forEach(function (example) {
    if (!example.id || ids.has(example.id) || !example.game || !example.game.key ||
        !["training", "held-out"].includes(example.split)) {
      throw new Error("Experiment contains an invalid example or split.");
    }
    ids.add(example.id);
    if (games.has(example.game.key) && games.get(example.game.key) !== example.split) {
      throw new Error("Experiment has a source game in both splits.");
    }
    games.set(example.game.key, example.split);
    const position = Game.loadGameState(Game.createGameState(example.before));
    const key = hash([position.turn, Feedback.describePosition(position)]);
    if (key !== example.positionKey || positions.has(key) || example.player !== position.turn) {
      throw new Error("Experiment contains an inconsistent or duplicate position.");
    }
    positions.add(key);
    Feedback.validateAlternative(position, example.preferred, example.dispreferred);
  });
  if (!snapshot.examples.some(function (example) { return example.split === "held-out"; })) {
    throw new Error("Experiment has no held-out positions.");
  }
  return { snapshot: snapshot, baseline: baseline, candidate: candidate,
    experimentKey: hash([snapshot, candidate]) };
}

function decide(position, model, seed) {
  let summary = null;
  const started = performance.now();
  const action = Rust.chooseAction(Game.cloneState(position), position.turn, {
    model: model, random: Tournament.createRandom(seed),
    onDecision: function (value) { summary = value; }
  });
  if (!action || !Game.validateAction(position, action, position.turn).valid) {
    throw new Error("Full player returned no legal move.");
  }
  return { action: Feedback.toAction(action), thinkingMs: performance.now() - started,
    reason: summary ? summary.reason : null };
}

function tacticalResult(testCase, model, seed) {
  const position = Game.loadGameState(Game.createGameState(testCase.before));
  const choice = decide(position, model, seed);
  const after = Feedback.resultOf(position, choice.action);
  let passed;
  if (testCase.id === "immediate-win") {
    passed = after.winner === position.turn;
  } else if (testCase.id === "immediate-defense") {
    passed = after.result ? after.winner !== after.turn :
      !Rust.findImmediateWinningAction(after, after.turn);
  } else if (testCase.id === "forced-win") {
    passed = after.winner === position.turn ||
      (!after.result && Rust.hasUnavoidableImmediateWin(after, position.turn));
  } else {
    throw new Error("Unknown tactical test: " + testCase.id);
  }
  return Object.assign(choice, { passed: passed });
}

function reviewResult(example, model, seed) {
  const position = Game.loadGameState(Game.createGameState(example.before));
  const choice = decide(position, model, seed);
  const chosen = Feedback.describePosition(Feedback.resultOf(position, choice.action));
  const preferred = Feedback.describePosition(Feedback.resultOf(position, example.preferred));
  const dispreferred = Feedback.describePosition(Feedback.resultOf(position, example.dispreferred));
  return Object.assign(choice, {
    choice: chosen === preferred ? "preferred" : chosen === dispreferred ? "dispreferred" : "other"
  });
}

function positionReport(experiment, seed, runtimeFingerprint) {
  const tactics = TACTICS.map(function (testCase) {
    console.error("Tactical position: " + testCase.id);
    return { id: testCase.id, expectation: testCase.expectation,
      baseline: tacticalResult(testCase, experiment.baseline, seed),
      candidate: tacticalResult(testCase, experiment.candidate, seed) };
  });
  const examples = experiment.snapshot.examples.filter(function (example) { return example.split === "held-out"; });
  const reviews = examples.map(function (example, index) {
    console.error("Held-out position " + (index + 1) + "/" + examples.length);
    return { id: example.id, game: example.game, ply: example.before.length + 1, player: example.player,
      baseline: reviewResult(example, experiment.baseline, seed),
      candidate: reviewResult(example, experiment.candidate, seed) };
  });
  function counts(role) {
    return {
      tacticalPassed: tactics.filter(function (item) { return item[role].passed; }).length,
      tacticalTotal: tactics.length,
      preferred: reviews.filter(function (item) { return item[role].choice === "preferred"; }).length,
      dispreferred: reviews.filter(function (item) { return item[role].choice === "dispreferred"; }).length,
      other: reviews.filter(function (item) { return item[role].choice === "other"; }).length
    };
  }
  return {
    schemaVersion: 1, kind: "preference-position-validation", experimentKey: experiment.experimentKey,
    runtimeFingerprint: runtimeFingerprint, nodeVersion: process.version,
    platform: process.platform, architecture: process.arch, aiCodeVersion: AI.codeVersion,
    searchParameters: AI.getSearchParameters(), seed: seed, createdAt: new Date().toISOString(),
    summary: { baseline: counts("baseline"), candidate: counts("candidate"),
      tacticalRegressions: tactics.filter(function (item) {
        return item.baseline.passed && !item.candidate.passed;
      }).length },
    tactics: tactics, reviews: reviews
  };
}

function summarizeGame(match) {
  if (!Array.isArray(match.actions)) throw new Error("Tournament game is missing decision records.");
  const times = { baseline: [], candidate: [] };
  match.actions.forEach(function (entry) {
    const decision = entry.decision;
    if (!decision || ![BASELINE, CANDIDATE].includes(decision.playerId) ||
        !Number.isFinite(decision.thinkingTimeMs) || decision.thinkingTimeMs < 0) {
      throw new Error("Tournament game contains an invalid decision or timing.");
    }
    times[decision.playerId === BASELINE ? "baseline" : "candidate"].push(decision.thinkingTimeMs);
  });
  return { seed: match.seed, championColor: match.championColor, status: match.status,
    interruptedReason: match.interruptedReason, winnerId: match.winnerId,
    winnerColor: match.winnerColor, plies: match.plies, durationMs: match.durationMs, times: times };
}

function validatePair(pair, expectedSeed) {
  if (!Array.isArray(pair) || pair.length !== 2 ||
      new Set(pair.map(function (game) { return game.championColor; })).size !== 2) {
    throw new Error("A recorded pair must contain both colours.");
  }
  pair.forEach(function (game) {
    if (game.seed !== expectedSeed || !["white", "black"].includes(game.championColor) ||
        !["completed", "interrupted"].includes(game.status) ||
        ![null, BASELINE, CANDIDATE].includes(game.winnerId) ||
        (game.status === "interrupted" && game.winnerId !== null) ||
        !Number.isInteger(game.plies) || game.plies < 0 ||
        !game.times || !Array.isArray(game.times.baseline) || !Array.isArray(game.times.candidate) ||
        game.times.baseline.length + game.times.candidate.length !== game.plies ||
        !game.times.baseline.concat(game.times.candidate).every(function (time) {
          return Number.isFinite(time) && time >= 0;
        })) {
      throw new Error("A recorded game has inconsistent seed, result, or timing.");
    }
  });
}

function matchSummary(pairs) {
  const matches = pairs.flat();
  let excluded = 0;
  const scores = [];
  pairs.forEach(function (pair) {
    const score = Tournament.scoreCompletedPair(pair, BASELINE, CANDIDATE);
    if (score === null) excluded += 1;
    else scores.push(score);
  });
  const sequential = Tournament.analyzeSequentialScores(scores, {
    excludedPairs: excluded, stopReason: "completed"
  });
  function timing(role) {
    const values = matches.flatMap(function (game) { return game.times[role]; })
      .sort(function (a, b) { return a - b; });
    const middle = Math.floor(values.length / 2);
    return { decisions: values.length,
      meanMs: values.length ? values.reduce(function (a, b) { return a + b; }, 0) / values.length : null,
      medianMs: values.length ? (values[Math.floor((values.length - 1) / 2)] + values[middle]) / 2 : null,
      p95Ms: values.length ? values[Math.ceil(values.length * 0.95) - 1] : null };
  }
  return {
    games: Tournament.summarize(matches, BASELINE, CANDIDATE),
    sequential: sequential,
    assessment: excluded ? "inconclusive: incomplete pairs can bias the comparison" : sequential.status,
    thinkingTime: { baseline: timing("baseline"), candidate: timing("candidate") }
  };
}

async function playPairs(experiment, options, previousPairs) {
  const seeds = Tournament.createPairSeeds(options.seed, options.pairs);
  const pairs = previousPairs.slice();
  pairs.forEach(function (pair, index) { validatePair(pair, seeds[index]); });
  let next = pairs.length;
  let aborted = false;
  async function worker() {
    while (!aborted && next < seeds.length) {
      const index = next++;
      const pairSeed = seeds[index];
      try {
        const result = await Tuner.runParallelTournament({
          championId: BASELINE, challengerId: CANDIDATE, pairs: 1, seed: pairSeed,
          maxPlies: options.maxPlies,
          championOptions: { model: experiment.baseline },
          challengerOptions: { model: experiment.candidate },
          isCancelled: function () { return aborted; },
          onGameStart: function () {}, onMove: function () {}, reportMoves: false,
          onMatch: function (match, count) {
            console.error("Pair " + (index + 1) + "/" + seeds.length + ", game " + count +
              "/2: " + match.status + (match.interruptedReason ? " (" + match.interruptedReason + ")" : ""));
          }
        }, 1);
        if (result.cancelled || result.matches.length !== 2) throw new Error("A match pair did not finish.");
        const pair = result.matches.map(summarizeGame);
        validatePair(pair, pairSeed);
        pairs[index] = pair;
      } catch (error) {
        aborted = true;
        throw error;
      }
    }
  }
  const results = await Promise.allSettled(Array.from(
    { length: Math.min(options.workers, seeds.length - pairs.length) }, worker));
  const failed = results.find(function (result) { return result.status === "rejected"; });
  if (failed) throw failed.reason;
  return pairs;
}

function previousMatches(filename, experiment, options, runtimeFingerprint) {
  if (!filename) return [];
  const previous = JSON.parse(fs.readFileSync(filename, "utf8"));
  if (previous.kind !== "preference-match-validation" || previous.schemaVersion !== 1 ||
      previous.experimentKey !== experiment.experimentKey || previous.runtimeFingerprint !== runtimeFingerprint ||
      previous.nodeVersion !== process.version || previous.platform !== process.platform ||
      previous.architecture !== process.arch ||
      previous.maxPlies !== options.maxPlies || !Array.isArray(previous.pairs) ||
      previous.pairs.length >= options.pairs) {
    throw new Error("Previous report is incompatible or already has the requested number of pairs.");
  }
  if (options.seed !== undefined && options.seed !== previous.seed) {
    throw new Error("Seed does not match the previous report.");
  }
  options.seed = previous.seed;
  return previous.pairs;
}

async function run(options) {
  if (fs.existsSync(options.output)) throw new Error("Output already exists: " + options.output);
  const experiment = loadExperiment(options.experiment);
  const runtimeFingerprint = fingerprint();
  let report;
  if (options.mode === "positions") {
    report = positionReport(experiment, options.seed === undefined ? 1 : options.seed, runtimeFingerprint);
  } else {
    options.workers = options.workers === undefined ? 1 : options.workers;
    options.maxPlies = options.maxPlies === undefined ? Tournament.DEFAULT_MAX_PLIES : options.maxPlies;
    const previous = previousMatches(options.previous, experiment, options, runtimeFingerprint);
    if (options.seed === undefined) options.seed = crypto.randomBytes(4).readUInt32LE();
    console.error("Match master seed: " + options.seed);
    const pairs = await playPairs(experiment, options, previous);
    report = {
      schemaVersion: 1, kind: "preference-match-validation", experimentKey: experiment.experimentKey,
      runtimeFingerprint: runtimeFingerprint, nodeVersion: process.version, platform: process.platform,
      architecture: process.arch, aiCodeVersion: AI.codeVersion, engineVersion: Tournament.ENGINE_VERSION,
      searchParameters: AI.getSearchParameters(), seed: options.seed, maxPlies: options.maxPlies,
      workers: options.workers, createdAt: new Date().toISOString(), pairs: pairs, summary: matchSummary(pairs)
    };
  }
  if (fingerprint() !== runtimeFingerprint) throw new Error("Validation code changed during the run; rerun it.");
  fs.writeFileSync(options.output, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  return report;
}

if (require.main === module) {
  Promise.resolve().then(function () { return run(parseArgs(process.argv.slice(2))); }).then(function (report) {
    console.log("Saved " + report.kind + " report.");
    console.log(JSON.stringify(report.summary, null, 2));
    console.log("Best AI was not changed; results do not automatically promote a model.");
  }).catch(function (error) {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, loadExperiment, tacticalResult, reviewResult, positionReport,
  summarizeGame, validatePair, matchSummary, playPairs, previousMatches, run };
