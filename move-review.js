(function () {
  "use strict";

  const Game = window.PunctGame;
  const Board = window.PunctBoard;
  const Feedback = window.PunctFeedback;
  const Storage = window.PunctStorage;
  const Replay = window.PunctReplay;
  const ANALYSIS_POLL_MS = 3000;
  const byId = function (id) { return document.getElementById(id); };
  const params = new URLSearchParams(window.location.search);
  const suggestionMode = params.get("suggestion") === "1";
  const filters = params.size ? Feedback.readFilters(params) : { status: "needs-review" };
  const viewButtons = Array.from(document.querySelectorAll("[data-view]"));
  const assessmentInputs = Array.from(document.querySelectorAll("[name=assessment]"));

  let queue = [];
  let currentId = null;
  let review = null;
  let position = null;
  let view = "ai";
  let draft = null;
  let alternative = null;
  let savedForm = "";
  let busy = false;
  let loadSequence = 0;
  let analysisTimer = null;
  let shownReply = null;
  const replayed = new Set();

  function playerName(player) { return player === "white" ? "White" : "Black"; }

  function assessment() {
    const selected = assessmentInputs.find(function (input) { return input.checked; });
    return selected ? selected.value : null;
  }

  function setAssessment(value) {
    assessmentInputs.forEach(function (input) { input.checked = input.value === value; });
    renderForm();
  }

  function formValue() {
    const questionable = assessment() === "questionable";
    return {
      assessment: assessment(),
      reason: questionable ? byId("review-reason").value : "",
      explanation: byId("review-explanation").value.trim(),
      alternative: questionable ? alternative : null
    };
  }

  function hasUnsavedChanges() {
    return !!review && (!!(draft && draft.anchor) || JSON.stringify(formValue()) !== savedForm);
  }

  function confirmLeaving() {
    return !hasUnsavedChanges() || window.confirm("Leave without saving your changes to this move?");
  }

  function draftAction() {
    return draft && draft.anchor ? Feedback.toAction(draft) : null;
  }

  function draftValidation() {
    const action = draftAction();
    return action ? Game.validateAction(position, action, position.turn) : { valid: false, reason: "" };
  }

  function animationFor(action, result) {
    return action.type === "move" ? {
      pieceId: action.pieceId, from: position.pieces[action.pieceId], to: result.pieces[action.pieceId]
    } : null;
  }

  function movedPieces(actions) {
    return actions.filter(function (action) { return action.type === "move"; })
      .map(function (action) { return action.pieceId; });
  }

  function renderBoard(animate) {
    const board = byId("board");
    const own = playerName(position.turn);
    let status = "";
    if (view === "before") {
      Board.draw(board, position, { interactive: true });
      status = "The position " + own + " faced. Pick a piece to try a different move.";
    } else if (view === "ai") {
      const result = Feedback.resultOf(position, review.played);
      Board.draw(board, result, {
        highlightedPieceId: review.played.pieceId,
        animation: animate ? animationFor(review.played, result) : null
      });
      status = own + " " + Board.describeAction(review.played, position) + ".";
    } else if (view === "reply") {
      const result = Feedback.resultOf(position, shownReply.action);
      Board.draw(board, Feedback.resultOf(result, shownReply.reply), { highlightedPieceId: shownReply.reply.pieceId });
      status = "After " + (shownReply.preferred ? "your move" : "the AI's move") + ", " +
        playerName(result.turn) + (shownReply.wins ? "'s winning reply: " : "'s likely reply: ") +
        Board.describeAction(shownReply.reply, result) + ".";
    } else if (view === "compare") {
      const alternatives = [{ action: review.played, kind: "ai", label: "AI move" }];
      if (alternative) alternatives.push({ action: alternative, kind: "preferred",
        label: suggestionMode ? "Suggested move" : "Your move" });
      Board.draw(board, position, {
        alternatives: alternatives,
        fadedPieceIds: movedPieces(alternatives.map(function (entry) { return entry.action; }))
      });
      status = alternative ? "Two alternatives from the same position, not two moves played together."
        : "Choose your own move to compare it with the AI's.";
    } else if (draft) {
      const action = draftAction();
      Board.draw(board, position, {
        fadedPieceIds: draft.type === "move" ? [draft.pieceId] : [],
        preview: action ? { action: action, valid: draftValidation().valid } : null,
        interactive: true
      });
      status = action ? "Rotate if needed, then use this move."
        : draft.type === "place" ? "Choose a space for the PÜNCT."
          : "Choose a space in a straight line from the PÜNCT.";
    } else if (alternative) {
      const result = Feedback.resultOf(position, alternative);
      Board.draw(board, result, {
        highlightedPieceId: alternative.pieceId,
        animation: animate ? animationFor(alternative, result) : null
      });
      status = (suggestionMode ? "Alternative: " : "Your move: ") + Board.describeAction(alternative, position) + ".";
    } else {
      Board.draw(board, position, { interactive: true });
      status = "Choose a piece from " + own + "'s reserve, or an uncovered " + own + " piece on the board.";
    }
    byId("review-board-status").textContent = status;
    viewButtons.forEach(function (button) {
      button.setAttribute("aria-pressed", String(button.getAttribute("data-view") === view));
    });
    renderTools();
    renderReserves();
  }

  function renderTools() {
    const visible = view === "yours" && !!draft;
    byId("piece-tools").hidden = !visible;
    if (!visible) return;
    byId("orientation-label").textContent = "Orientation " + (draft.orientation + 1) + " / 6";
    byId("rotate-left").disabled = Board.nextLegalOrientation(position, draft, -1) === null;
    byId("rotate-right").disabled = Board.nextLegalOrientation(position, draft, 1) === null;
    byId("use-move").disabled = !draftValidation().valid;
  }

  function renderReserves() {
    const own = position.turn;
    const other = own === "white" ? "black" : "white";
    byId("own-reserve-title").textContent = playerName(own) + "'s reserve";
    byId("other-reserve-title").textContent = playerName(other) + "'s reserve";
    byId("own-reserve").replaceChildren();
    Board.groupInventory(position, own).forEach(function (group) {
      const button = Board.createReserveItem("button", group, own, "available");
      button.type = "button";
      const selected = view === "yours" && !!draft && draft.type === "place" && group.ids.includes(draft.pieceId);
      button.setAttribute("aria-pressed", String(selected));
      if (selected) button.className += " selected";
      button.addEventListener("click", function () {
        draft = { type: "place", pieceId: group.ids[0], anchor: null, orientation: 0 };
        view = "yours";
        renderBoard();
      });
      byId("own-reserve").appendChild(button);
    });
    Board.renderReadOnlyReserve(position, other, byId("other-reserve"), byId("other-reserve-count"));
  }

  function renderForm() {
    const questionable = assessment() === "questionable";
    byId("review-reason-field").hidden = suggestionMode || !questionable;
    byId("review-alternative").textContent = alternative
      ? Board.describeAction(alternative, position) + (questionable ? "" : ". Not saved unless the move is Questionable")
      : "None yet. You can save without one.";
    byId("change-move").textContent = alternative ? "Change" : "Choose a move";
    byId("remove-move").hidden = !alternative;
    byId("review-explanation-label").textContent = alternative && questionable
      ? "Why is your move better? (optional)" : "Explanation (optional)";
    byId("review-save").disabled = busy || suggestionMode && (!alternative || review && review.suggestion.outdated);
    byId("suggestion-prefer-original").disabled = busy || !alternative;
    if (suggestionMode && review) {
      byId("suggestion-evidence-note").textContent =
        JSON.stringify(alternative) === JSON.stringify(review.suggestion.alternative)
          ? "Scores alone are weak evidence. A bounded search cannot prove a move is safe."
          : "This evidence describes the original suggestion, not your changed move.";
    }
  }

  function setView(next) {
    if (!review || next === view) return;
    view = next;
    renderBoard(true);
  }

  function handleSpace(cellKey) {
    if (view !== "before" && (view !== "yours" || !draft && alternative)) return;
    const result = draft && view === "yours"
      ? Board.positionAction(position, draft, cellKey) : Board.selectPiece(position, cellKey);
    if (!result.action) {
      byId("review-board-status").textContent = result.message;
      return;
    }
    draft = result.action;
    view = "yours";
    renderBoard();
  }

  function rotate(direction) {
    if (view !== "yours" || !draft) return;
    const orientation = Board.nextLegalOrientation(position, draft, direction);
    if (orientation === null) return;
    draft.orientation = orientation;
    renderBoard();
  }

  function useMove() {
    if (view !== "yours" || !draftValidation().valid) return;
    try {
      alternative = Feedback.validateAlternative(position, review.played, draftAction());
    } catch (error) {
      byId("review-board-status").textContent = error.message;
      return;
    }
    draft = null;
    view = "compare";
    setAssessment("questionable");
    renderBoard();
  }

  function cancelMove() {
    if (!draft) return;
    draft = null;
    renderBoard();
  }

  function addDetail(list, term, value) {
    const row = document.createElement("div");
    const name = document.createElement("dt");
    const detail = document.createElement("dd");
    name.textContent = term;
    detail.textContent = value;
    row.appendChild(name);
    row.appendChild(detail);
    list.appendChild(row);
  }

  function renderDecision() {
    const list = byId("review-decision");
    const decision = review.decision;
    const selection = decision && decision.summary && decision.summary.selection;
    list.replaceChildren();
    addDetail(list, "AI model", review.item.model.label);
    if (review.item.role) addDetail(list, "Tuning role", review.item.role === "candidate" ? "Candidate" : "Baseline");
    if (selection) {
      const missingRank = selection.inOriginalShortlist === null ? "Not ranked"
        : decision.searchParameters && decision.searchParameters.rootAll ? "Not in ranked moves" : "Not in the sample";
      addDetail(list, "Neural rank", selection.neuralRank === null ? missingRank : String(selection.neuralRank));
      addDetail(list, "Original shortlist", selection.inOriginalShortlist === null ? "Not ranked"
        : selection.inOriginalShortlist ? "Yes" : "No");
      addDetail(list, "Tactical override", selection.tacticalOverride || "None");
    }
    if (decision && Number.isFinite(decision.thinkingTimeMs)) {
      addDetail(list, "Thinking time", (decision.thinkingTimeMs / 1000).toFixed(1) + " s");
    }
    byId("review-decision-note").textContent = selection
      ? "These describe the move the AI played. They don't show whether it considered yours."
      : "This game doesn't have a record of how the AI chose this move.";
  }

  function ordinal(number) {
    const tens = number % 100;
    const suffix = tens > 10 && tens < 14 ? "th" : { 1: "st", 2: "nd", 3: "rd" }[number % 10] || "th";
    return number + suffix;
  }

  function isWin(tactics) { return tactics.result === "wins" || tactics.result === "forced-win"; }

  function verdictText(comparison) {
    const verdict = comparison.verdict;
    const preferred = comparison.alternative.tactics;
    if (verdict.basis === "proven") {
      if (verdict.favors === "preferred") {
        return isWin(preferred) ? ["Your move forces a win", "The AI's move doesn't. This was checked against every legal reply."]
          : ["Your move avoids a loss", "The AI's move lets the opponent win. This was checked against every legal reply."];
      }
      if (verdict.favors === "played") {
        return isWin(comparison.played.tactics) ? ["The AI's move forces a win", "Your move doesn't. This was checked against every legal reply."]
          : ["Your move lets the opponent win", "The AI's move avoids that. You may want to choose a different move."];
      }
      return isWin(preferred) ? ["Both moves win", "Either move is good enough here."]
        : ["Both moves lose", "The opponent can win after either move."];
    }
    if (verdict.favors === "neither") {
      return ["Inconclusive", "The searches didn't agree on a clearly better move."];
    }
    const winner = verdict.favors === "preferred" ? "your move" : "the AI's move";
    return verdict.basis === "search"
      ? ["A wider search favors " + winner, "It found a win or a loss within the replies it tried. Other replies weren't checked."]
      : ["The AI's scoring favors " + (verdict.favors === "preferred" ? winner : "its own move"),
        "This is weak evidence, because it uses the same scoring that chose the AI's move."];
  }

  function causeText(decision) {
    if (decision.status !== "reproduced") return decision.reason;
    const limit = " Only the top " + decision.rootWidth + " are searched.";
    if (decision.cause === "not-sampled") {
      return "The AI never considered it. It sampled " + decision.sampleSize.toLocaleString() + " of " +
        decision.legal.toLocaleString() + " legal moves, and yours wasn't included. If it had been, it would have ranked " +
        ordinal(decision.rankIfSampled) + (decision.rankIfSampled <= decision.rootWidth
        ? " and been searched." : "." + limit);
    }
    if (decision.cause === "ranked-low") {
      return "The AI considered it but ranked it " + ordinal(decision.rank) + " of " +
        decision.sampleSize.toLocaleString() + "." + limit;
    }
    return decision.cause === "tactical-override"
      ? "A tactical check for wins, losses or threats decided the AI's move."
      : "The AI searched it, but another move scored better.";
  }

  function moveText(move, opponent) {
    const tactics = {
      wins: "Wins immediately.", ends: "Ends the game.", "forced-win": "Forces a win: every legal reply loses.",
      loses: opponent + " can win immediately.", "forced-loss": opponent + " can force a win.",
      safe: opponent + " can't force a win in reply.",
      unknown: "No forced loss found in the " + move.tactics.checked + " most promising of " +
        (move.tactics.total || 0).toLocaleString() + " replies."
    }[move.tactics.result];
    if (move.tactics.result !== "unknown" && move.tactics.result !== "safe") return tactics;
    return tactics + " Scores: " + move.scores.map(function (score) {
      return score === null ? "none" : score > 99900 ? "win" : score < -99900 ? "loss" : String(Math.round(score));
    }).join(", ") + ".";
  }

  function suggestionMoveText(move, player, opponent) {
    const tactics = {
      wins: "Wins immediately.", ends: "Ends the game.", "forced-win": "Forces a win against every legal reply.",
      loses: opponent + " can win immediately.",
      "forced-loss": opponent + " can play a threat that " + player + " can't stop, then win on the next turn.",
      safe: "No immediate win or short forcing win was found for " + opponent + ". This doesn't prove the move is safe.",
      unknown: "No immediate win was found for " + opponent + ", but only some threats were checked. " +
        opponent + " may still have a forcing win."
    };
    return tactics[move.tactics.result];
  }

  function nowText(current) {
    const total = current.runs.length;
    const count = function (matches) {
      return current.runs.filter(function (run) { return run.matches === matches; }).length;
    };
    const parts = [];
    if (count("preferred")) parts.push("your move " + count("preferred") + " of " + total + " times");
    if (count("played")) parts.push("the same move as before " + count("played") + " of " + total + " times");
    if (count("other")) parts.push("a different move " + count("other") + " of " + total + " times");
    return "In this position it played " + parts.join(", and ") + ".";
  }

  function replyFor(move, action, preferred) {
    const reply = move.tactics.reply || move.line[0];
    return reply ? { action: action, reply: reply, preferred: preferred, wins: move.tactics.result === "loses" } : null;
  }

  function renderAnalysis() {
    const summary = review && review.item.analysis;
    const result = review && review.analysis;
    byId("review-analysis").hidden = !summary;
    if (!summary) return;
    byId("analysis-result").hidden = !result;
    byId("analysis-again").hidden = summary.status !== "done" && summary.status !== "failed";
    byId("analysis-outdated").hidden = !summary.outdated;
    byId("analysis-status").textContent = {
      waiting: "Waiting for other moves to be analyzed.", running: "Analyzing both moves. This takes about a minute.",
      failed: "The analysis failed: " + review.analysisError
    }[summary.status] || "";
    if (!result) return;
    const opponent = playerName(position.turn === "white" ? "black" : "white");
    const verdict = verdictText(result.comparison);
    byId("analysis-verdict").textContent = verdict[0];
    byId("analysis-basis").textContent = verdict[1];
    byId("analysis-cause").textContent = summary.needsBrowser
      ? "Repeating the AI's decision in this browser…" : causeText(result.decision);
    byId("analysis-played").textContent = moveText(result.comparison.played, opponent);
    byId("analysis-preferred").textContent = moveText(result.comparison.alternative, opponent);
    byId("analysis-scores").hidden = ![result.comparison.played, result.comparison.alternative].some(function (move) {
      return move.tactics.result === "unknown" || move.tactics.result === "safe";
    });
    byId("analysis-scores").textContent = "Each score comes from a different search. Higher is better for " +
      playerName(position.turn) + ".";
    byId("analysis-now").textContent = nowText(result.current);
    byId("reply-played").hidden = !replyFor(result.comparison.played, review.played, false);
    byId("reply-preferred").hidden = !replyFor(result.comparison.alternative, review.alternative, true);
  }

  // Refreshes only the analysis, so it never disturbs edits in progress.
  async function refreshAnalysis() {
    const id = currentId;
    try {
      const loaded = await Storage.request("/feedback/" + encodeURIComponent(id));
      if (id !== currentId || !review) return;
      review.item.analysis = loaded.item.analysis;
      review.analysis = loaded.analysis;
      review.analysisError = loaded.analysisError;
      renderAnalysis();
    } catch (error) {
      if (id === currentId) byId("analysis-status").textContent = "The analysis could not be loaded: " + error.message;
    }
    watchAnalysis();
  }

  function watchAnalysis() {
    window.clearTimeout(analysisTimer);
    const summary = review && review.item.analysis;
    if (!summary) return;
    if (summary.status === "waiting" || summary.status === "running") {
      analysisTimer = window.setTimeout(refreshAnalysis, ANALYSIS_POLL_MS);
    } else if (summary.needsBrowser && !replayed.has(currentId)) {
      const id = currentId;
      replayed.add(id);
      Replay.run(id).then(function () {
        if (id === currentId) return refreshAnalysis();
      }).catch(function (error) {
        if (id === currentId) byId("analysis-cause").textContent = "The decision could not be repeated: " + error.message;
      });
    }
  }

  function showReply(move, action, preferred) {
    shownReply = replyFor(move, action, preferred);
    draft = null;
    view = "reply";
    renderBoard();
    byId("board").scrollIntoView({ block: "nearest" });
  }

  function renderQueuePosition() {
    const index = queue.indexOf(currentId);
    byId("review-position").textContent = index < 0 ? "" : (index + 1) + " of " + queue.length;
    byId("review-previous").disabled = busy || index <= 0;
    byId("review-next").disabled = busy || index >= queue.length - 1;
    byId("review-skip").disabled = busy || queue.length < (suggestionMode ? 1 : 2);
  }

  function renderReview() {
    const item = review.item;
    byId("review-title").textContent = (suggestionMode ? "Suggestion · " : "") +
      playerName(item.player) + "'s move " + item.ply;
    byId("review-source").textContent = Feedback.gameLabel(item.game) + " · " + Feedback.gameDetail(item.game);
    byId("review-state").textContent = suggestionMode ? "AI suggestion" : item.status === "reviewed" ? "Reviewed" : "Needs review";
    byId("review-state").className = "feedback-pill" + (item.status === "reviewed" ? "" : " feedback-pill-open");
    byId("review-state").hidden = false;
    byId("review-reopen").hidden = item.status !== "reviewed";
    byId("review-played").textContent = Board.describeAction(review.played, position);

    const reasons = [""].concat(Feedback.REASONS);
    if (!reasons.includes(item.reason)) reasons.push(item.reason);
    byId("review-reason").replaceChildren();
    reasons.forEach(function (reason) {
      const option = document.createElement("option");
      option.value = reason;
      option.textContent = reason || "No reason";
      byId("review-reason").appendChild(option);
    });
    byId("review-reason").value = item.reason;
    byId("review-explanation").value = review.explanation;
    alternative = review.alternative;
    draft = null;
    view = alternative ? "compare" : "ai";
    setAssessment(item.assessment);
    savedForm = JSON.stringify(formValue());
    if (suggestionMode) {
      const evidence = review.suggestion.comparison;
      const verdict = evidence.verdict;
      const player = playerName(item.player);
      const opponent = playerName(item.player === "white" ? "black" : "white");
      byId("suggestion-verdict").textContent = verdict.basis === "proven"
        ? (["loses", "forced-loss"].includes(evidence.played.tactics.result) &&
          evidence.alternative.tactics.result === "unknown"
          ? "The recorded move is a proven loss. The suggested move might avoid it, but that hasn't been established."
          : "A tactical result was proved, but it does not necessarily resolve both moves.")
        : verdict.favors === "neither" ? "Comparison inconclusive."
          : (verdict.basis === "search" ? "A bounded search favors " : "The AI's scoring favors ") +
            (verdict.favors === "preferred" ? "the suggested move." : "the recorded move.");
      byId("suggestion-played-evidence").textContent = "Recorded move: " + suggestionMoveText(evidence.played, player, opponent);
      byId("suggestion-alternative-evidence").textContent = "Suggested move: " +
        suggestionMoveText(evidence.alternative, player, opponent);
      byId("suggestion-version").textContent = review.suggestion.analysisVersion
        ? "Analysis: " + review.suggestion.analysisVersion + " · " + review.suggestion.modelKey : "";
      byId("suggestion-outdated").hidden = !review.suggestion.outdated;
      byId("suggestion-source-link").hidden = !item.game.recordId && !item.game.tuningId;
      if (item.game.recordId) byId("suggestion-source-link").href =
        "index.html?record=" + encodeURIComponent(item.game.recordId);
      if (item.game.tuningId) {
        const source = new URLSearchParams({ tuning: item.game.tuningId, candidate: item.game.candidate,
          pair: item.game.pair, game: item.game.game });
        byId("suggestion-source-link").href = "index.html?" + source.toString();
      }
    } else renderDecision();
    renderAnalysis();
    watchAnalysis();
    byId("review-layout").hidden = false;
    renderBoard();
  }

  function showEmpty(message) {
    currentId = null;
    review = null;
    window.clearTimeout(analysisTimer);
    byId("review-layout").hidden = true;
    byId("review-state").hidden = true;
    byId("review-title").textContent = "Move review";
    byId("review-source").textContent = "";
    byId("review-message").textContent = message;
    renderQueuePosition();
  }

  async function openMove(id) {
    const sequence = ++loadSequence;
    byId("review-save-status").textContent = "";
    try {
      let loaded = await Storage.request((suggestionMode ? "/suggestions/" : "/feedback/") + encodeURIComponent(id));
      if (suggestionMode) {
        const suggestion = loaded;
        const ply = suggestion.before.length + 1;
        loaded = { item: { game: suggestion.game, ply: ply, player: ply % 2 ? "white" : "black",
          status: "needs-review", assessment: "questionable", reason: "" },
          before: suggestion.before, played: suggestion.played, alternative: suggestion.alternative,
          explanation: "", suggestion: suggestion };
      }
      const loadedPosition = Game.loadGameState(Game.createGameState(loaded.before));
      if (sequence !== loadSequence) return;
      currentId = id;
      review = loaded;
      position = loadedPosition;
      const next = new URLSearchParams(filters);
      if (suggestionMode) next.set("suggestion", "1");
      next.set("id", id);
      window.history.replaceState(null, "", "?" + next.toString());
      byId("review-message").textContent = "";
      renderReview();
      renderQueuePosition();
    } catch (error) {
      if (sequence === loadSequence) showEmpty("This move could not be opened: " + error.message);
    }
  }

  async function refreshQueue() {
    const response = await Storage.request(suggestionMode ? "/suggestions" : "/feedback");
    queue = (suggestionMode ? response.items : Feedback.filterItems(response.items, filters))
      .map(function (item) { return item.id; });
  }

  // After a change the move may leave the filtered queue, so continue from where it was.
  async function openAfter(index, id) {
    await refreshQueue();
    const next = queue.includes(id) ? (queue.indexOf(id) + 1) % queue.length : index >= queue.length ? 0 : index;
    if (!queue.length) showEmpty(suggestionMode ? "No suggestions are left to review."
      : "Nothing is left to review here. Mark more AI moves to add to the queue.");
    else await openMove(queue[Math.max(0, next)]);
  }

  async function change(request, message, after) {
    if (busy || !review) return;
    const id = currentId;
    busy = true;
    byId("review-save-status").textContent = message;
    renderForm();
    renderQueuePosition();
    let completed = false;
    try {
      await request(id);
      completed = true;
      savedForm = JSON.stringify(formValue());
      draft = null;
      await after(queue.indexOf(id), id);
      byId("review-save-status").textContent = "";
    } catch (error) {
      byId("review-save-status").textContent = (completed
        ? "Your change was saved, but the queue could not be refreshed: "
        : "Your change could not be saved: ") + error.message;
    } finally {
      busy = false;
      renderForm();
      renderQueuePosition();
    }
  }

  function save() {
    if (!review || busy) return;
    if (draft && draft.anchor) {
      byId("review-save-status").textContent = "Use or cancel the move you're trying first.";
      return;
    }
    change(function (id) {
      return Storage.request((suggestionMode ? "/suggestions/" : "/feedback/") + encodeURIComponent(id) +
        (suggestionMode ? "/decision" : ""), {
        method: suggestionMode ? "POST" : "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(suggestionMode ? { decision: "accept", alternative: alternative } : formValue())
      });
    }, "Saving…", openAfter);
  }

  function step(offset, wrap) {
    if (busy || !queue.length) return;
    const index = queue.indexOf(currentId);
    const target = wrap ? (index + offset + queue.length) % queue.length : index + offset;
    if (target < 0 || target >= queue.length || queue[target] === currentId || !confirmLeaving()) return;
    openMove(queue[target]);
  }

  viewButtons.forEach(function (button) {
    button.addEventListener("click", function () { setView(button.getAttribute("data-view")); });
  });
  assessmentInputs.forEach(function (input) { input.addEventListener("change", renderForm); });
  byId("board").addEventListener("click", function (event) {
    const target = event.target.closest("[data-cell]");
    if (target) handleSpace(target.getAttribute("data-cell"));
  });
  byId("board").addEventListener("keydown", function (event) {
    const target = event.target.closest("[data-cell]");
    if (!target || event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    const cellKey = target.getAttribute("data-cell");
    handleSpace(cellKey);
    const space = byId("board").querySelector('[data-cell="' + cellKey + '"]');
    if (space) space.focus();
  });
  byId("rotate-left").addEventListener("click", function () { rotate(-1); });
  byId("rotate-right").addEventListener("click", function () { rotate(1); });
  byId("use-move").addEventListener("click", useMove);
  byId("cancel-move").addEventListener("click", cancelMove);
  byId("change-move").addEventListener("click", function () {
    draft = alternative ? JSON.parse(JSON.stringify(alternative)) : null;
    view = "yours";
    renderBoard();
  });
  byId("remove-move").addEventListener("click", function () {
    alternative = null;
    draft = null;
    renderForm();
    renderBoard();
  });
  byId("reply-played").addEventListener("click", function () {
    showReply(review.analysis.comparison.played, review.played, false);
  });
  byId("reply-preferred").addEventListener("click", function () {
    // The analysis covers the saved move, which can differ from an unsaved one on the board.
    showReply(review.analysis.comparison.alternative, review.alternative, true);
  });
  byId("analysis-again").addEventListener("click", async function () {
    const id = currentId;
    replayed.delete(id);
    try {
      await Storage.request("/feedback/" + encodeURIComponent(id) + "/analyze", { method: "POST" });
      await refreshAnalysis();
    } catch (error) {
      byId("analysis-status").textContent = "The analysis could not start: " + error.message;
    }
  });
  byId("review-form").addEventListener("submit", function (event) {
    event.preventDefault();
    save();
  });
  byId("review-skip").addEventListener("click", function () {
    if (suggestionMode && queue.length === 1 && confirmLeaving()) {
      window.location.href = "ai-comparison.html#human-feedback";
      return;
    }
    step(1, true);
  });
  byId("suggestion-reject").addEventListener("click", function () {
    if (!confirmLeaving()) return;
    change(function (id) {
      return Storage.request("/suggestions/" + encodeURIComponent(id) + "/decision", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ decision: "reject" })
      });
    }, "Rejecting…", openAfter);
  });
  byId("suggestion-prefer-original").addEventListener("click", function () {
    if (draft && draft.anchor) {
      byId("review-save-status").textContent = "Use or cancel the move you're trying first.";
      return;
    }
    change(function (id) {
      return Storage.request("/suggestions/" + encodeURIComponent(id) + "/decision", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: "prefer-original", alternative: alternative })
      });
    }, "Saving…", openAfter);
  });
  byId("review-previous").addEventListener("click", function () { step(-1); });
  byId("review-next").addEventListener("click", function () { step(1); });
  byId("review-reopen").addEventListener("click", function () {
    if (!confirmLeaving()) return;
    change(function (id) {
      return Storage.request("/feedback/" + encodeURIComponent(id) + "/reopen", { method: "POST" });
    }, "Returning to the queue…", async function (index, id) {
      await refreshQueue();
      await openMove(id);
    });
  });
  byId("review-remove").addEventListener("click", function () {
    if (!window.confirm("Remove your mark, preferred move, and explanation for this move?")) return;
    change(function (id) {
      return Storage.request("/feedback/" + encodeURIComponent(id), { method: "DELETE" });
    }, "Removing…", openAfter);
  });

  const shortcuts = {
    g: function () { setAssessment("good"); }, q: function () { setAssessment("questionable"); },
    u: function () { setAssessment("unsure"); },
    1: function () { setView("before"); }, 2: function () { setView("ai"); },
    3: function () { setView("yours"); }, 4: function () { setView("compare"); },
    "[": function () { rotate(-1); }, "]": function () { rotate(1); },
    m: useMove, escape: cancelMove, s: save, k: function () { byId("review-skip").click(); },
    arrowleft: function () { step(-1); }, arrowright: function () { step(1); }
  };
  document.addEventListener("keydown", function (event) {
    const typing = event.target.closest("textarea, select, summary");
    const changingRadio = event.target.closest("input") && event.key.startsWith("Arrow");
    const shortcut = shortcuts[event.key.toLowerCase()];
    if (!review || busy || typing || changingRadio || !shortcut ||
        suggestionMode && ["g", "q", "u"].includes(event.key.toLowerCase()) ||
        event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    shortcut();
  });
  window.addEventListener("beforeunload", function (event) {
    if (hasUnsavedChanges()) event.preventDefault();
  });

  if (suggestionMode) {
    byId("review-actions").setAttribute("data-suggestion", "");
    byId("suggestion-evidence").hidden = false;
    byId("review-assessments").hidden = true;
    byId("review-reason-field").hidden = true;
    byId("review-explanation-field").hidden = true;
    byId("review-decision-details").hidden = true;
    byId("review-manage").hidden = true;
    byId("review-alternative-title").textContent = "Suggested move";
    byId("review-save").textContent = "Accept and review next";
    byId("suggestion-reject").hidden = false;
    byId("suggestion-prefer-original").hidden = false;
    byId("suggestion-accept-note").hidden = false;
    document.querySelector('[data-view="yours"]').textContent = "Suggested move";
  }
  refreshQueue().then(function () {
    const id = params.get("id") || queue[0];
    if (id) return openMove(id);
    showEmpty(suggestionMode ? "No suggestions are waiting for review."
      : "Nothing is waiting for review. Mark AI moves on a game or tuning board to add them here.");
  }).catch(function (error) {
    showEmpty("Your feedback could not be loaded: " + error.message);
  });
})();
