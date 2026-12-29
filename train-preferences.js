"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const Game = require("./game.js");
const Feedback = require("./feedback.js");
const { createFeedbackStore, hash } = require("./feedback-store.js");
const Shared = require("./computer-players/shared.js");
const Neural = require("./computer-players/neural.js");
const BestAi = require("./computer-players/ai.js");
const Tournament = require("./tournament.js");

const SETTINGS = Object.freeze({ seed: 1, epochs: 1000, learningRate: 1, temperature: 10 });
const SCHEMA_VERSION = 1;
const CODE_FILES = [
  "train-preferences.js", "game.js", "feedback.js", "feedback-store.js",
  "computer-players/shared.js", "computer-players/neural.js", "computer-players/ai.js",
  "tournament.js"
];

function codeFingerprint() {
  return hash(CODE_FILES.map(function (file) {
    return [file, fs.readFileSync(path.join(__dirname, file), "utf8")];
  }));
}

function parseArgs(args) {
  const options = { database: null, snapshot: null, output: null };
  const names = { "--database": "database", "--snapshot": "snapshot", "--output": "output" };
  for (let index = 0; index < args.length; index += 1) {
    const key = names[args[index]];
    if (!key || !args[index + 1] || args[index + 1].startsWith("--")) {
      throw new Error("Usage: node train-preferences.js [--database PATH | --snapshot PATH] --output PATH");
    }
    if (options[key] !== null) throw new Error(args[index] + " may only be specified once.");
    options[key] = args[++index];
  }
  if (!options.output || (options.database && options.snapshot)) {
    throw new Error("Provide --output and at most one of --database or --snapshot.");
  }
  if (!options.database && !options.snapshot) options.database = path.join(__dirname, "data", "punct.sqlite");
  return options;
}

function collectInputs(database) {
  const row = database.prepare("SELECT value FROM app_settings WHERE key = 'best_ai_model'").get();
  const model = Neural.validateModel(row ? JSON.parse(row.value) : BestAi.getModel());
  const aiKey = hash([model, BestAi.codeVersion]).slice(0, 16);
  const store = createFeedbackStore({
    database: database,
    getCurrentModel: function () { return model; },
    findTuningDecision: function () { return null; }
  });
  const items = store.list().items.filter(function (item) {
    return item.status === "reviewed" && item.hasAlternative && item.assessment === "questionable";
  });
  const reviews = new Map(database.prepare("SELECT * FROM move_reviews").all().map(function (review) {
    return [review.id, review];
  }));
  const analyses = new Map(database.prepare("SELECT * FROM move_analyses").all().map(function (analysis) {
    return [analysis.id, analysis];
  }));
  const inputs = items.map(function (item) {
    const review = reviews.get(item.id);
    if (!review || !review.alternative_json) throw new Error("Missing review for " + item.id);
    const snapshot = JSON.parse(review.snapshot_json);
    const alternative = JSON.parse(review.alternative_json);
    const analysis = analyses.get(item.id);
    const snapshotKey = hash([snapshot.actions, alternative]).slice(0, 16);
    let unavailable = null;
    if (snapshotKey !== item.analysisKey) unavailable = "review snapshot does not match the current decision";
    else if (!analysis || analysis.input_key !== item.analysisKey || analysis.error || !analysis.result_json) {
      unavailable = "analysis missing, failed, or for different moves";
    } else if (analysis.ai_key !== aiKey) unavailable = "analysis uses an earlier Best AI";
    const result = unavailable ? null : JSON.parse(analysis.result_json);
    return {
      id: item.id, game: item.game, before: snapshot.actions.slice(0, -1),
      preferred: alternative, dispreferred: snapshot.actions[snapshot.actions.length - 1],
      tactic: result && result.comparison.alternative.tactics.result,
      unavailable: unavailable, kind: "preferred-alternative"
    };
  });
  database.prepare(`
    SELECT t.id, t.source_json, t.game_json, t.preference_json, t.result_json,
      b.ai_key
    FROM suggestion_tasks t JOIN suggestion_batches b ON b.id = t.batch_id
    WHERE t.status = 'preferred-original'
  `).all().forEach(function (row) {
    const source = JSON.parse(row.source_json);
    const preference = JSON.parse(row.preference_json);
    let unavailable = null;
    if (!row.result_json) unavailable = "original-move analysis missing";
    else if (row.ai_key !== aiKey) unavailable = "original-move analysis uses an earlier Best AI";
    const result = unavailable ? null : JSON.parse(row.result_json);
    inputs.push({
      id: row.id, game: JSON.parse(row.game_json), before: source.actions.slice(0, -1),
      preferred: source.actions[source.actions.length - 1], dispreferred: preference.alternative,
      tactic: result && result.comparison.played.tactics.result,
      unavailable: unavailable, kind: "preferred-original"
    });
  });
  return { model: model, aiKey: aiKey, inputs: inputs };
}

function prepareExamples(inputs) {
  const exclusions = [];
  const byPosition = new Map();
  inputs.slice().sort(function (a, b) { return a.id.localeCompare(b.id); }).forEach(function (input) {
    if (input.unavailable) {
      exclusions.push({ id: input.id, reason: input.unavailable });
      return;
    }
    if (["loses", "forced-loss"].includes(input.tactic)) {
      exclusions.push({ id: input.id, reason: "preferred move is proven to lose" });
      return;
    }
    const before = Game.createGameState(input.before).actions;
    const position = Game.loadGameState(Game.createGameState(before));
    const preferred = Feedback.toAction(input.preferred);
    const dispreferred = Feedback.validateAlternative(position, preferred, input.dispreferred);
    const preferredResult = Feedback.resultOf(position, preferred);
    const dispreferredResult = Feedback.resultOf(position, dispreferred);
    if (preferredResult.result || dispreferredResult.result) {
      exclusions.push({ id: input.id, reason: "terminal moves are decided by game rules, not the network" });
      return;
    }
    const positionKey = hash([position.turn, Feedback.describePosition(position)]);
    const example = {
      id: input.id, kind: input.kind, game: input.game, player: position.turn, before: before,
      preferred: preferred, dispreferred: dispreferred, positionKey: positionKey,
      preferredResult: Feedback.describePosition(preferredResult),
      dispreferredResult: Feedback.describePosition(dispreferredResult),
      tactic: input.tactic,
      preferredFeatures: Shared.extractPositionFeatures(preferredResult, position.turn),
      dispreferredFeatures: Shared.extractPositionFeatures(dispreferredResult, position.turn)
    };
    if (!byPosition.has(positionKey)) byPosition.set(positionKey, []);
    byPosition.get(positionKey).push(example);
  });
  const examples = [];
  byPosition.forEach(function (group) {
    const first = group[0];
    const same = group.every(function (entry) {
      return entry.preferredResult === first.preferredResult &&
        entry.dispreferredResult === first.dispreferredResult;
    });
    if (!same) {
      group.forEach(function (entry) {
        exclusions.push({ id: entry.id, reason: "duplicate position with different preference pairs" });
      });
      return;
    }
    examples.push(first);
    group.slice(1).forEach(function (entry) {
      exclusions.push({ id: entry.id, reason: "duplicate position and preference pair" });
    });
  });
  return { examples: examples, exclusions: exclusions };
}

function splitExamples(examples, seed) {
  const groups = new Map();
  examples.forEach(function (example) {
    if (!groups.has(example.game.key)) groups.set(example.game.key, []);
    groups.get(example.game.key).push(example);
  });
  const keys = Array.from(groups.keys()).sort();
  if (keys.length < 2) throw new Error("At least two distinct source games are required.");
  const random = Tournament.createRandom(seed);
  for (let i = keys.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [keys[i], keys[j]] = [keys[j], keys[i]];
  }
  const heldOut = new Set();
  let count = 0;
  while (heldOut.size < keys.length - 1 && (count < examples.length * 0.2 || !heldOut.size)) {
    const key = keys[heldOut.size];
    heldOut.add(key);
    count += groups.get(key).length;
  }
  return examples.map(function (example) {
    return Object.assign({}, example, { split: heldOut.has(example.game.key) ? "held-out" : "training" });
  });
}

function activations(features, model) {
  let values = Neural.getInputNames().map(function (name) {
    if (!Number.isFinite(features[name])) throw new Error("Non-finite or missing feature: " + name);
    return features[name];
  });
  const layers = [{ weights: model.hiddenWeights, biases: model.hiddenBiases }]
    .concat(model.extraHiddenLayers || []);
  layers.forEach(function (layer) {
    values = layer.weights.map(function (weights, unit) {
      return Math.max(0, weights.reduce(function (sum, weight, index) {
        return sum + weight * values[index];
      }, layer.biases[unit]));
    });
  });
  return values;
}

function preferenceRows(examples, model) {
  return examples.map(function (example) {
    const preferred = activations(example.preferredFeatures, model);
    const dispreferred = activations(example.dispreferredFeatures, model);
    return preferred.map(function (value, index) { return value - dispreferred[index]; });
  });
}

function dot(weights, values) {
  return weights.reduce(function (sum, weight, index) { return sum + weight * values[index]; }, 0);
}

function metrics(rows, model, temperature) {
  let correct = 0;
  let tied = 0;
  let loss = 0;
  rows.forEach(function (row) {
    const score = dot(model.outputWeights, row);
    if (score > 0) correct += 1;
    else if (score === 0) tied += 1;
    const margin = score / temperature;
    loss += Math.max(0, -margin) + Math.log1p(Math.exp(-Math.abs(margin)));
  });
  return { examples: rows.length, correct: correct, tied: tied,
    incorrect: rows.length - correct - tied, meanLoss: loss / rows.length };
}

function train(examples, baseline, settings) {
  const model = JSON.parse(JSON.stringify(Neural.validateModel(baseline)));
  const training = preferenceRows(examples.filter(function (example) { return example.split === "training"; }), model);
  const heldOut = preferenceRows(examples.filter(function (example) { return example.split === "held-out"; }), model);
  if (!training.length || !heldOut.length) throw new Error("Both training and held-out examples are required.");
  const before = { training: metrics(training, model, settings.temperature),
    heldOut: metrics(heldOut, model, settings.temperature) };
  for (let epoch = 0; epoch < settings.epochs; epoch += 1) {
    const gradient = new Array(model.outputWeights.length).fill(0);
    training.forEach(function (row) {
      const margin = dot(model.outputWeights, row) / settings.temperature;
      const probability = margin >= 0
        ? Math.exp(-margin) / (1 + Math.exp(-margin)) : 1 / (1 + Math.exp(margin));
      row.forEach(function (value, index) { gradient[index] += probability * value / settings.temperature; });
    });
    model.outputWeights = model.outputWeights.map(function (weight, index) {
      return weight + settings.learningRate * gradient[index] / training.length;
    });
    Neural.validateModel(model);
  }
  return {
    candidate: model, baseline: before,
    candidateMetrics: { training: metrics(training, model, settings.temperature),
      heldOut: metrics(heldOut, model, settings.temperature) }
  };
}

function validateSnapshot(snapshot) {
  if (!snapshot || snapshot.schemaVersion !== SCHEMA_VERSION || snapshot.codeFingerprint !== codeFingerprint() ||
      JSON.stringify(snapshot.settings) !== JSON.stringify(SETTINGS) || !Array.isArray(snapshot.examples)) {
    throw new Error("Snapshot schema, code, or training settings do not match this script.");
  }
  Neural.validateModel(snapshot.baselineModel);
  const positions = new Set();
  const games = new Map();
  snapshot.examples.forEach(function (example) {
    if (!["training", "held-out"].includes(example.split) || !example.game || !example.game.key ||
        !example.positionKey || positions.has(example.positionKey)) {
      throw new Error("Snapshot has an invalid split or duplicate position.");
    }
    positions.add(example.positionKey);
    if (games.has(example.game.key) && games.get(example.game.key) !== example.split) {
      throw new Error("A source game appears in both splits.");
    }
    games.set(example.game.key, example.split);
  });
}

function run(options) {
  let snapshot;
  if (options.snapshot) {
    snapshot = JSON.parse(fs.readFileSync(options.snapshot, "utf8")).snapshot;
    validateSnapshot(snapshot);
  } else {
    const database = new DatabaseSync(options.database, { readOnly: true });
    try {
      database.exec("BEGIN");
      const collected = collectInputs(database);
      const prepared = prepareExamples(collected.inputs);
      snapshot = {
        schemaVersion: SCHEMA_VERSION, codeFingerprint: codeFingerprint(), nodeVersion: process.version,
        aiCodeVersion: BestAi.codeVersion, aiKey: collected.aiKey, settings: SETTINGS,
        baselineModel: collected.model, capturedAt: new Date().toISOString(),
        inputCount: collected.inputs.length, exclusions: prepared.exclusions,
        examples: splitExamples(prepared.examples, SETTINGS.seed)
      };
      validateSnapshot(snapshot);
      database.exec("COMMIT");
    } finally {
      database.close();
    }
  }
  const result = train(snapshot.examples, snapshot.baselineModel, snapshot.settings);
  const report = { snapshot: snapshot, candidateModel: result.candidate,
    baselineMetrics: result.baseline, candidateMetrics: result.candidateMetrics };
  fs.writeFileSync(options.output, JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
  return report;
}

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const report = run(options);
    console.log("Saved experiment to " + options.output);
    console.log("Examples: " + report.snapshot.examples.length + "; excluded: " + report.snapshot.exclusions.length);
    for (const split of ["training", "heldOut"]) {
      const baseline = report.baselineMetrics[split];
      const candidate = report.candidateMetrics[split];
      console.log(split + ": " + baseline.correct + "/" + baseline.examples + " baseline; " +
        candidate.correct + "/" + candidate.examples + " candidate (ties: " +
        baseline.tied + " / " + candidate.tied + ")");
    }
    console.log("Neural preference ranking only; playing strength has not been tested. Best AI was not changed.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { collectInputs, prepareExamples, splitExamples, train, run };
