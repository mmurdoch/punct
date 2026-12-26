"use strict";

const path = require("node:path");
const { Worker } = require("node:worker_threads");
const { hash } = require("./feedback-store.js");

/**
 * Analyses reviewed moves in the background, one at a time, and stores the results.
 * A result belongs to the moves it compared, so changing a preferred move starts a new analysis.
 * A new Best AI only marks results as outdated, because tuning can promote models often.
 */
function createFeedbackAnalysis(dependencies) {
  const database = dependencies.database;
  const store = dependencies.store;
  const getCurrentModel = dependencies.getCurrentModel;
  const codeVersion = dependencies.codeVersion;
  let active = null;

  database.exec(`
    CREATE TABLE IF NOT EXISTS move_analyses (
      id TEXT PRIMARY KEY,
      input_key TEXT NOT NULL,
      ai_key TEXT NOT NULL,
      result_json TEXT,
      error TEXT,
      updated_at TEXT NOT NULL
    );
  `);

  function currentAiKey() {
    return hash([getCurrentModel(), codeVersion]).slice(0, 16);
  }

  function readRows() {
    return new Map(database.prepare("SELECT * FROM move_analyses").all().map(function (row) {
      return [row.id, row];
    }));
  }

  function save(id, inputKey, aiKey, result, error) {
    database.prepare(`
      INSERT INTO move_analyses (id, input_key, ai_key, result_json, error, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET input_key = excluded.input_key, ai_key = excluded.ai_key,
        result_json = excluded.result_json, error = excluded.error, updated_at = excluded.updated_at
    `).run(id, inputKey, aiKey, result ? JSON.stringify(result) : null, error, new Date().toISOString());
  }

  // Play-page games ran in a browser, whose sorting can use random numbers differently from Node.
  function needsBrowser(item, result) {
    return item.game.type === "game" && result.decision.status === "not-reproduced" && !result.decision.browser;
  }

  function mostCommonChoice(runs) {
    return ["preferred", "played"].find(function (choice) {
      return runs.filter(function (run) { return run.matches === choice; }).length * 2 > runs.length;
    }) || "other";
  }

  function summarize(item, row, aiKey) {
    if (!item.analysisKey) return null;
    if (active && active.id === item.id) return { status: "running" };
    if (!row || row.input_key !== item.analysisKey) return { status: "waiting" };
    if (row.error) return { status: "failed" };
    const result = JSON.parse(row.result_json);
    return {
      status: "done", outdated: row.ai_key !== aiKey, needsBrowser: needsBrowser(item, result),
      cause: result.decision.cause || "unknown",
      rankIfSampled: result.decision.rankIfSampled || null, rootWidth: result.decision.rootWidth || null,
      favors: result.comparison.verdict.favors, basis: result.comparison.verdict.basis,
      missedWin: ["wins", "forced-win"].includes(result.comparison.alternative.tactics.result) &&
        !["wins", "forced-win"].includes(result.comparison.played.tactics.result),
      now: mostCommonChoice(result.current.runs)
    };
  }

  function addSummaries(items) {
    const rows = readRows();
    const aiKey = currentAiKey();
    items.forEach(function (item) { item.analysis = summarize(item, rows.get(item.id), aiKey); });
    return items;
  }

  function addDetail(detail) {
    addSummaries([detail.item]);
    const row = readRows().get(detail.item.id);
    const status = detail.item.analysis && detail.item.analysis.status;
    detail.analysis = status === "done" ? JSON.parse(row.result_json) : null;
    detail.analysisError = status === "failed" ? row.error : null;
    return detail;
  }

  function finish(job, result, error) {
    if (active !== job) return;
    active = null;
    try {
      // The review may have changed or gone while this ran; its new moves are analysed next.
      if (store.getAnalysisInput(job.id).key === job.key) save(job.id, job.key, job.aiKey, result, error);
    } catch (problem) {
      if (problem.status !== 404) console.error("Move analysis could not be saved: " + problem.message);
    }
    start();
  }

  function start() {
    if (active) return;
    const rows = readRows();
    const item = store.list().items.find(function (candidate) {
      const row = rows.get(candidate.id);
      return candidate.analysisKey && (!row || row.input_key !== candidate.analysisKey);
    });
    if (!item) return;
    const input = store.getAnalysisInput(item.id);
    const job = { id: item.id, key: input.key, aiKey: currentAiKey() };
    active = job;
    input.model = getCurrentModel();
    const worker = new Worker(path.join(__dirname, "feedback-analysis-worker.js"), { workerData: input });
    worker.on("message", function (message) { finish(job, message.result || null, message.error || null); });
    worker.on("error", function (error) { finish(job, null, error.message); });
    worker.on("exit", function (code) { finish(job, null, "The analysis stopped unexpectedly (code " + code + ")."); });
  }

  function forget(ids) {
    ids.forEach(function (id) { database.prepare("DELETE FROM move_analyses WHERE id = ?").run(id); });
    start();
  }

  function saveBrowserReplay(id, key, decision) {
    const row = readRows().get(id);
    if (!row || !row.result_json || row.input_key !== key || store.getAnalysisInput(id).key !== key) {
      throw new Error("This move's analysis has changed. Load it again.");
    }
    if (!decision || !["reproduced", "not-reproduced"].includes(decision.status)) {
      throw new Error("Invalid replay result.");
    }
    const result = JSON.parse(row.result_json);
    result.decision = Object.assign({}, decision, { browser: true });
    save(id, key, row.ai_key, result, null);
  }

  return {
    addDetail: addDetail, addSummaries: addSummaries, forget: forget,
    saveBrowserReplay: saveBrowserReplay, start: start
  };
}

module.exports = { createFeedbackAnalysis: createFeedbackAnalysis };
