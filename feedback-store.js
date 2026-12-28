"use strict";

const crypto = require("node:crypto");
const Game = require("./game.js");
const Feedback = require("./feedback.js");

const MAX_TEXT_LENGTH = 5000;

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== "object") return value;
  return Object.keys(value).sort().reduce(function (sorted, key) {
    sorted[key] = sortKeys(value[key]);
    return sorted;
  }, {});
}

function hash(value) {
  return crypto.createHash("sha256").update(JSON.stringify(sortKeys(value))).digest("hex");
}

function notFound() {
  const error = new Error("This move no longer has a mark to review.");
  error.status = 404;
  return error;
}

/**
 * Collects marked AI moves from saved games and tuning games, and stores their reviews.
 * A mark's assessment and reason live with its game; the review adds the preferred move,
 * the explanation, and whether the move still needs attention.
 */
function createFeedbackStore(dependencies) {
  const database = dependencies.database;
  const getRecord = dependencies.getRecord;
  const saveRecord = dependencies.saveRecord;
  const findTuningDecision = dependencies.findTuningDecision;
  const getCurrentModel = dependencies.getCurrentModel;
  const getTuningGame = dependencies.getTuningGame;

  function decisionId(origin, ply, actions) {
    return hash([origin, ply, actions]).slice(0, 32);
  }

  function tuningOrigin(tuning) {
    return ["tuning", tuning.id, tuning.candidate, tuning.pair, tuning.game];
  }

  function describeModel(model, currentKey) {
    if (!model) return { key: "unknown", label: "Not recorded" };
    const key = hash(model).slice(0, 8);
    return { key: key, label: (key === currentKey ? "Current Best AI" : "Model") + " · " + key };
  }

  function tuningGame(tuning, startedAt) {
    return {
      key: tuningOrigin(tuning).join(":"), type: "tuning", startedAt: startedAt,
      tuningId: tuning.id, candidate: tuning.candidate, pair: tuning.pair, game: tuning.game,
      candidateKey: tuning.id + ":" + tuning.candidate
    };
  }

  function tuningStartedAt(id) {
    const row = database.prepare("SELECT started_at FROM tuning_jobs WHERE id = ?").get(id);
    return row ? row.started_at : null;
  }

  function readTuningMarks() {
    return database.prepare(`
      SELECT a.*, a.rowid AS mark_id, j.started_at FROM tuning_move_annotations a
      JOIN tuning_jobs j ON j.id = a.job_id
    `).all().map(function (row) {
      const actions = JSON.parse(row.actions_json);
      const tuning = { id: row.job_id, candidate: row.candidate_index, pair: row.pair_index, game: row.game_index };
      let decision = row.decision_json ? JSON.parse(row.decision_json) : null;
      if (!decision) {
        decision = findTuningDecision(tuning, row.ply, actions);
        if (decision) {
          database.prepare("UPDATE tuning_move_annotations SET decision_json = ? WHERE rowid = ?")
            .run(JSON.stringify(decision), row.mark_id);
        }
      }
      return {
        id: decisionId(tuningOrigin(tuning), row.ply, actions),
        source: "tuning", markId: row.mark_id, actions: actions, ply: row.ply,
        player: row.ply % 2 ? "white" : "black",
        annotation: Feedback.createAnnotation(row.assessment, row.note),
        annotatedAt: row.updated_at || "", decision: decision, game: tuningGame(tuning, row.started_at)
      };
    });
  }

  function readRecordMarks(ignored) {
    const marks = [];
    database.prepare(
      "SELECT record_json FROM game_records WHERE instr(record_json, '\"annotation\":') > 0"
    ).all().forEach(function (row) {
      const record = JSON.parse(row.record_json);
      const originId = record.originId || record.id;
      record.actions.forEach(function (action, index) {
        if (!Feedback.getAssessment(action.annotation)) return;
        if (action.controller !== "computer") {
          ignored.humanMoves += 1;
          return;
        }
        let actions;
        try {
          actions = Game.createGameState(record.actions.slice(0, index + 1)).actions;
        } catch (error) {
          ignored.unreadable += 1;
          return;
        }
        const tuning = record.tuning;
        marks.push({
          id: decisionId(tuning ? tuningOrigin(tuning) : ["game", originId], index + 1, actions),
          source: "record", recordId: record.id, original: record.id === originId,
          actions: actions, ply: index + 1, player: index % 2 ? "black" : "white",
          annotation: action.annotation, annotatedAt: action.annotatedAt || "",
          decision: action.decision || null,
          game: tuning ? tuningGame(tuning, tuningStartedAt(tuning.id) || record.startedAt) : {
            key: "game:" + originId, type: "game", startedAt: record.startedAt, candidateKey: null,
            description: { "human-ai": "Human vs AI", "ai-ai": "AI vs AI" }[record.mode] || "Saved game"
          }
        });
      });
    });
    return marks;
  }

  // Copies of a game share a decision, so their marks are grouped into one item.
  function collect() {
    const ignored = { humanMoves: 0, unreadable: 0 };
    const groups = new Map();
    readTuningMarks().concat(readRecordMarks(ignored)).forEach(function (mark) {
      if (!groups.has(mark.id)) groups.set(mark.id, []);
      groups.get(mark.id).push(mark);
    });
    const reviews = new Map(database.prepare("SELECT * FROM move_reviews").all().map(function (row) {
      return [row.id, row];
    }));
    const currentModelKey = hash(getCurrentModel()).slice(0, 8);
    const entries = Array.from(groups, function ([id, marks]) {
      const latest = marks.reduce(function (best, mark) {
        return mark.annotatedAt > best.annotatedAt ? mark : best;
      });
      const source = marks.find(function (mark) { return mark.source === "tuning" || mark.original; }) || marks[0];
      const review = reviews.get(id) || null;
      const assessment = Feedback.getAssessment(latest.annotation);
      const changedSinceReview = review && latest.annotatedAt > review.updated_at &&
        assessment !== review.assessment;
      const reviewed = review && !changedSinceReview
        ? review.status === "reviewed" : assessment === "good";
      const decided = marks.find(function (mark) { return mark.decision; });
      const decision = decided ? decided.decision : null;
      const alternative = review && assessment === "questionable" && review.alternative_json
        ? JSON.parse(review.alternative_json) : null;
      return {
        marks: marks, source: source, review: review, decision: decision, alternative: alternative,
        item: {
          id: id, game: source.game, ply: source.ply, player: source.player,
          role: source.game.type === "tuning"
            ? (source.player === (source.game.game === 0 ? "black" : "white") ? "candidate" : "baseline") : null,
          phase: Feedback.getPhase(source.actions.slice(0, -1).filter(function (action) {
            return action.type === "place";
          }).length),
          assessment: assessment,
          reason: assessment === "questionable" ? Feedback.getReason(latest.annotation) : "",
          status: reviewed ? "reviewed" : "needs-review",
          hasAlternative: !!alternative,
          // Changes whenever the analysed moves do. Unreviewed moves have none, so results stay hidden.
          analysisKey: reviewed && alternative ? hash([source.actions, alternative]).slice(0, 16) : null,
          model: describeModel(decision && decision.model, currentModelKey)
        }
      };
    });
    entries.sort(function (left, right) {
      const a = left.item;
      const b = right.item;
      return String(b.game.startedAt).localeCompare(String(a.game.startedAt)) ||
        a.game.key.localeCompare(b.game.key) || a.ply - b.ply;
    });
    return { entries: entries, ignored: ignored };
  }

  function find(id) {
    const entry = collect().entries.find(function (candidate) { return candidate.item.id === id; });
    if (!entry) throw notFound();
    return entry;
  }

  function list() {
    const collected = collect();
    return {
      items: collected.entries.map(function (entry) { return entry.item; }),
      ignored: collected.ignored
    };
  }

  function get(id) {
    const entry = find(id);
    const actions = entry.source.actions;
    let decision = null;
    if (entry.decision) {
      decision = Object.assign({}, entry.decision);
      delete decision.model;
    }
    return {
      item: entry.item, before: actions.slice(0, -1), played: actions[actions.length - 1],
      decision: decision, alternative: entry.alternative,
      explanation: entry.review ? entry.review.explanation : ""
    };
  }

  function getAnalysisInput(id) {
    const entry = find(id);
    const actions = entry.source.actions;
    return {
      key: entry.item.analysisKey, before: actions.slice(0, -1), played: actions[actions.length - 1],
      alternative: entry.alternative, decision: entry.decision
    };
  }

  function transaction(callback) {
    database.exec("BEGIN");
    try {
      callback();
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  function writeMarks(entry, annotation, now) {
    entry.marks.forEach(function (mark) {
      if (mark.source === "tuning") {
        if (annotation) {
          database.prepare(`
            UPDATE tuning_move_annotations SET assessment = ?, note = ?, updated_at = ? WHERE rowid = ?
          `).run(Feedback.getAssessment(annotation), Feedback.getReason(annotation), now, mark.markId);
        } else {
          database.prepare("DELETE FROM tuning_move_annotations WHERE rowid = ?").run(mark.markId);
        }
        return;
      }
      const record = getRecord(mark.recordId);
      const action = record.actions[mark.ply - 1];
      if (annotation) action.annotation = annotation;
      else delete action.annotation;
      action.annotatedAt = now;
      saveRecord(record);
    });
  }

  function writeReview(entry, review, now) {
    const snapshot = {
      actions: entry.source.actions, game: entry.item.game, ply: entry.item.ply,
      player: entry.item.player, decision: entry.decision
    };
    database.prepare(`
      INSERT INTO move_reviews
        (id, assessment, status, alternative_json, explanation, snapshot_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET assessment = excluded.assessment, status = excluded.status,
        alternative_json = excluded.alternative_json, explanation = excluded.explanation,
        snapshot_json = excluded.snapshot_json, updated_at = excluded.updated_at
    `).run(entry.item.id, review.assessment, review.status,
      review.alternative ? JSON.stringify(review.alternative) : null, review.explanation,
      JSON.stringify(snapshot), now, now);
  }

  function readText(value, name) {
    if (value === undefined || value === null) return "";
    if (typeof value !== "string" || value.length > MAX_TEXT_LENGTH) {
      throw new Error("The " + name + " must be text of up to " + MAX_TEXT_LENGTH + " characters.");
    }
    return value.trim();
  }

  function save(id, input) {
    const entry = find(id);
    if (!Feedback.ASSESSMENTS.some(function (assessment) { return assessment.id === input.assessment; })) {
      throw new Error("Choose Good move, Questionable, or Unsure.");
    }
    const reason = readText(input.reason, "reason");
    const explanation = readText(input.explanation, "explanation");
    let alternative = null;
    if (input.alternative) {
      if (input.assessment !== "questionable") {
        throw new Error("Only a questionable move can have a preferred alternative.");
      }
      const actions = entry.source.actions;
      const position = Game.loadGameState(Game.createGameState(actions.slice(0, -1)));
      alternative = Feedback.validateAlternative(position, actions[actions.length - 1], input.alternative);
    }
    const now = new Date().toISOString();
    transaction(function () {
      writeMarks(entry, Feedback.createAnnotation(input.assessment, reason), now);
      writeReview(entry, {
        assessment: input.assessment, status: "reviewed", alternative: alternative, explanation: explanation
      }, now);
    });
    return get(id);
  }

  function acceptSuggestion(source, alternative, complete) {
    const actions = source.actions;
    const ply = actions.length;
    const position = Game.loadGameState(Game.createGameState(actions.slice(0, -1)));
    const preferred = Feedback.validateAlternative(position, actions[ply - 1], alternative);
    const now = new Date().toISOString();
    const tuning = source.tuning;
    let id;
    transaction(function () {
      if (tuning) {
        const game = getTuningGame(tuning.id, tuning.candidate, tuning.pair, tuning.game);
        const current = Game.createGameState(game.gameState.actions.slice(0, ply)).actions;
        if (JSON.stringify(current) !== JSON.stringify(actions)) throw new Error("The source game has changed.");
        const existing = database.prepare(`
          SELECT 1 FROM tuning_move_annotations
          WHERE job_id = ? AND candidate_index = ? AND pair_index = ? AND game_index = ? AND ply = ?
        `).get(tuning.id, tuning.candidate, tuning.pair, tuning.game, ply);
        if (existing) throw new Error("This move already has feedback. Review it in the marked-move queue.");
      } else {
        const record = getRecord(source.recordId);
        if (!record || !record.actions[ply - 1] || record.actions[ply - 1].controller !== "computer" ||
            JSON.stringify(Game.createGameState(record.actions.slice(0, ply)).actions) !== JSON.stringify(actions)) {
          throw new Error("The source game has changed or is no longer available.");
        }
      }

      const records = database.prepare("SELECT record_json FROM game_records").all().map(function (row) {
        return JSON.parse(row.record_json);
      }).filter(function (record) {
        const sameSource = tuning
          ? record.tuning && ["id", "candidate", "pair", "game"].every(function (key) {
            return record.tuning[key] === tuning[key];
          })
          : !record.tuning && (record.originId || record.id) === source.originId;
        return sameSource && record.actions.length >= ply &&
          JSON.stringify(Game.createGameState(record.actions.slice(0, ply)).actions) === JSON.stringify(actions);
      });
      if (records.some(function (record) { return Feedback.getAssessment(record.actions[ply - 1].annotation); })) {
        throw new Error("This move already has feedback. Review it in the marked-move queue.");
      }
      records.forEach(function (record) {
        record.actions[ply - 1].annotation = Feedback.createAnnotation("questionable", "");
        record.actions[ply - 1].annotatedAt = now;
        saveRecord(record);
      });
      if (tuning) {
        const decision = findTuningDecision(tuning, ply, actions);
        database.prepare(`
          INSERT INTO tuning_move_annotations
            (job_id, candidate_index, pair_index, game_index, ply, actions_json, note,
             assessment, updated_at, decision_json)
          VALUES (?, ?, ?, ?, ?, ?, '', 'questionable', ?, ?)
        `).run(tuning.id, tuning.candidate, tuning.pair, tuning.game, ply, JSON.stringify(actions), now,
          decision ? JSON.stringify(decision) : null);
      }
      id = decisionId(tuning ? tuningOrigin(tuning) : ["game", source.originId], ply, actions);
      const entry = find(id);
      writeReview(entry, { assessment: "questionable", status: "reviewed",
        alternative: preferred, explanation: "" }, now);
      complete(id);
    });
    return get(id);
  }

  function reopen(id) {
    const entry = find(id);
    writeReview(entry, {
      assessment: entry.item.assessment, status: "open", alternative: entry.alternative,
      explanation: entry.review ? entry.review.explanation : ""
    }, new Date().toISOString());
    return get(id);
  }

  function remove(id) {
    const entry = find(id);
    transaction(function () {
      writeMarks(entry, null, new Date().toISOString());
      database.prepare("DELETE FROM move_reviews WHERE id = ?").run(id);
    });
  }

  // An open game re-saves its whole record after each move, which must not undo newer marks.
  function keepNewerMarks(record) {
    const row = record && database.prepare(
      "SELECT record_json FROM game_records WHERE id = ? AND instr(record_json, '\"annotatedAt\":') > 0"
    ).get(String(record.id));
    if (!row || !Array.isArray(record.actions)) return;
    const stored = JSON.parse(row.record_json);
    record.actions.forEach(function (action, index) {
      const saved = stored.actions[index];
      if (!action || !saved || !saved.annotatedAt || saved.annotatedAt <= (action.annotatedAt || "")) return;
      action.annotatedAt = saved.annotatedAt;
      if (saved.annotation) action.annotation = saved.annotation;
      else delete action.annotation;
    });
  }

  return { acceptSuggestion: acceptSuggestion, get: get, getAnalysisInput: getAnalysisInput,
    keepNewerMarks: keepNewerMarks, list: list, remove: remove, reopen: reopen, save: save };
}

module.exports = { createFeedbackStore: createFeedbackStore, hash: hash };
