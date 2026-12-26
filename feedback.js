(function (root) {
  "use strict";

  const Game = typeof module !== "undefined" && module.exports ? require("./game.js") : root.PunctGame;

  const ASSESSMENTS = [
    { id: "good", label: "Good move" },
    { id: "questionable", label: "Questionable" },
    { id: "unsure", label: "Unsure" }
  ];
  const REASONS = ["Does not move towards a win", "Does not hinder opponent"];
  // Stages count the pieces both players had placed when the move was chosen.
  const PHASES = [
    { id: "opening", label: "Opening", minimumPieces: 0 },
    { id: "midgame", label: "Midgame", minimumPieces: 12 },
    { id: "endgame", label: "Endgame", minimumPieces: 24 }
  ];
  const FILTERS = ["status", "game", "model", "candidate", "phase", "player", "reason", "finding"];
  const CAUSES = [
    { id: "not-sampled", label: "Never sampled" },
    { id: "ranked-low", label: "Ranked too low" },
    { id: "search-rejected", label: "Rejected by the search" },
    { id: "tactical-override", label: "Overruled by a tactical check" },
    { id: "unknown", label: "Unknown" }
  ];
  const VERDICTS = [
    { id: "preferred", label: "Supports your move" },
    { id: "played", label: "Favors the AI's move" },
    { id: "neither", label: "Inconclusive" }
  ];
  const TRAINING_TARGET = 50;

  function getAssessment(annotation) {
    if (!annotation) return null;
    if (annotation.questionable === true) return "questionable";
    return ASSESSMENTS.some(function (entry) { return entry.id === annotation.assessment; })
      ? annotation.assessment : null;
  }

  function getReason(annotation) {
    return annotation && typeof annotation.note === "string" ? annotation.note : "";
  }

  // Questionable marks keep their original format so older exports and records stay readable.
  function createAnnotation(assessment, note) {
    return assessment === "questionable"
      ? { questionable: true, note: note || "" }
      : { assessment: assessment, note: "" };
  }

  function assessmentLabel(id) {
    const entry = ASSESSMENTS.find(function (candidate) { return candidate.id === id; });
    return entry ? entry.label : "";
  }

  function describeAnnotation(annotation) {
    const assessment = getAssessment(annotation);
    if (!assessment) return "";
    const reason = assessment === "questionable" ? getReason(annotation) : "";
    return assessmentLabel(assessment) + (reason ? ": " + reason : "");
  }

  function getPhase(piecesPlaced) {
    return PHASES.filter(function (phase) { return piecesPlaced >= phase.minimumPieces; }).pop().id;
  }

  function reasonCategory(reason) {
    return !reason ? "none" : REASONS.includes(reason) ? reason : "other";
  }

  function toAction(action) {
    return Game.createGameState([action]).actions[0];
  }

  // Interchangeable pieces and half-turns can describe the same result in different ways.
  function describePosition(state) {
    return Object.keys(state.pieces).map(function (id) {
      const piece = state.pieces[id];
      return [piece.owner, piece.shape, piece.punctIndex, piece.level,
        Game.keyOf(piece.anchor.q, piece.anchor.r), piece.cells.slice().sort().join(" ")].join("|");
    }).sort().join(";");
  }

  function resultOf(position, action) {
    const result = Game.cloneState(position);
    const applied = Game.applyAction(result, action, result.turn);
    if (!applied.valid) throw new Error(applied.reason);
    return result;
  }

  function validateAlternative(position, played, alternative) {
    const action = toAction(alternative);
    const result = resultOf(position, action);
    if (describePosition(result) === describePosition(resultOf(position, played))) {
      throw new Error("That leaves the same position as the AI's move. Choose a different move.");
    }
    return action;
  }

  function filterItems(items, filters) {
    return items.filter(function (item) {
      return (!filters.status || item.status === filters.status) &&
        (!filters.game || item.game.key === filters.game) &&
        (!filters.model || item.model.key === filters.model) &&
        (!filters.candidate || item.game.candidateKey === filters.candidate) &&
        (!filters.phase || item.phase === filters.phase) &&
        (!filters.player || item.player === filters.player) &&
        (!filters.reason ||
          item.assessment === "questionable" && reasonCategory(item.reason) === filters.reason) &&
        (!filters.finding || !!item.analysis && item.analysis.status === "done" &&
          (item.analysis.cause === filters.finding || item.analysis.favors === filters.finding));
    });
  }

  function readFilters(params) {
    const filters = {};
    FILTERS.forEach(function (name) {
      const value = params.get(name);
      if (value) filters[name] = value;
    });
    return filters;
  }

  function summarize(items) {
    function count(predicate) { return items.filter(predicate).length; }
    const questionable = items.filter(function (item) { return item.assessment === "questionable"; });
    const analyses = items.map(function (item) { return item.analysis; }).filter(Boolean);
    const analyzed = analyses.filter(function (analysis) { return analysis.status === "done"; });
    function countBy(entries, property) {
      return entries.map(function (entry) {
        return { id: entry.id, label: entry.label, count: analyzed.filter(function (analysis) {
          return analysis[property] === entry.id;
        }).length };
      });
    }
    const unsampled = analyzed.filter(function (analysis) { return analysis.cause === "not-sampled"; });
    return {
      total: items.length,
      games: new Set(items.map(function (item) { return item.game.key; })).size,
      questionable: questionable.length,
      good: count(function (item) { return item.assessment === "good"; }),
      unsure: count(function (item) { return item.assessment === "unsure"; }),
      alternatives: count(function (item) { return item.hasAlternative; }),
      needsReview: count(function (item) { return item.status === "needs-review"; }),
      reasons: REASONS.concat("none", "other").map(function (reason) {
        return { id: reason, count: questionable.filter(function (item) {
          return reasonCategory(item.reason) === reason;
        }).length };
      }),
      analysis: {
        eligible: analyses.length,
        done: analyzed.length,
        failed: analyses.filter(function (analysis) { return analysis.status === "failed"; }).length,
        outdated: analyzed.filter(function (analysis) { return analysis.outdated; }).length,
        causes: countBy(CAUSES, "cause"),
        verdicts: countBy(VERDICTS, "favors"),
        unsampled: unsampled.length,
        unsampledShortlist: unsampled.filter(function (analysis) {
          return analysis.rankIfSampled <= analysis.rootWidth;
        }).length,
        decided: analyzed.filter(function (analysis) { return analysis.favors !== "neither"; }).length,
        scoringOnly: analyzed.filter(function (analysis) {
          return analysis.favors !== "neither" && analysis.basis === "evaluation";
        }).length,
        missedWins: analyzed.filter(function (analysis) { return analysis.missedWin; }).length,
        nowPreferred: analyzed.filter(function (analysis) { return analysis.now === "preferred"; }).length,
        nowPlayed: analyzed.filter(function (analysis) { return analysis.now === "played"; }).length
      },
      phases: PHASES.map(function (phase) {
        return { id: phase.id, label: phase.label, count: questionable.filter(function (item) {
          return item.phase === phase.id;
        }).length };
      })
    };
  }

  function gameLabel(game) {
    const date = new Date(game.startedAt);
    const when = Number.isNaN(date.getTime()) ? "unknown date"
      : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    return (game.type === "tuning" ? "Tuning run, " : "Game, ") + when;
  }

  function gameDetail(game) {
    return game.type === "tuning"
      ? "Candidate " + (game.candidate + 1) + " · Pair " + (game.pair + 1) + " · Game " + (game.game + 1)
      : game.description;
  }

  const api = {
    ASSESSMENTS: ASSESSMENTS,
    CAUSES: CAUSES,
    VERDICTS: VERDICTS,
    PHASES: PHASES,
    REASONS: REASONS,
    TRAINING_TARGET: TRAINING_TARGET,
    assessmentLabel: assessmentLabel,
    createAnnotation: createAnnotation,
    describeAnnotation: describeAnnotation,
    describePosition: describePosition,
    filterItems: filterItems,
    gameDetail: gameDetail,
    gameLabel: gameLabel,
    getAssessment: getAssessment,
    getPhase: getPhase,
    getReason: getReason,
    readFilters: readFilters,
    resultOf: resultOf,
    summarize: summarize,
    toAction: toAction,
    validateAlternative: validateAlternative
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.PunctFeedback = api;
})(typeof window !== "undefined" ? window : globalThis);
