(function () {
  "use strict";

  const Game = window.PunctGame;
  const Board = window.PunctBoard;
  const Feedback = window.PunctFeedback;
  const Storage = window.PunctStorage;
  const byId = function (id) { return document.getElementById(id); };
  const params = new URLSearchParams(window.location.search);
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
    } else if (view === "compare") {
      const alternatives = [{ action: review.played, kind: "ai", label: "AI move" }];
      if (alternative) alternatives.push({ action: alternative, kind: "preferred", label: "Your move" });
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
      status = "Your move: " + Board.describeAction(alternative, position) + ".";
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
    byId("review-reason-field").hidden = !questionable;
    byId("review-alternative").textContent = alternative
      ? Board.describeAction(alternative, position) + (questionable ? "" : ". Not saved unless the move is Questionable")
      : "None yet. You can save without one.";
    byId("change-move").textContent = alternative ? "Change" : "Choose a move";
    byId("remove-move").hidden = !alternative;
    byId("review-explanation-label").textContent = alternative && questionable
      ? "Why is your move better? (optional)" : "Explanation (optional)";
    byId("review-save").disabled = busy;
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
      addDetail(list, "Neural rank", selection.neuralRank === null ? "Not in the sample" : String(selection.neuralRank));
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

  function renderQueuePosition() {
    const index = queue.indexOf(currentId);
    byId("review-position").textContent = index < 0 ? "" : (index + 1) + " of " + queue.length;
    byId("review-previous").disabled = busy || index <= 0;
    byId("review-next").disabled = busy || index >= queue.length - 1;
    byId("review-skip").disabled = busy || queue.length < 2;
  }

  function renderReview() {
    const item = review.item;
    byId("review-title").textContent = playerName(item.player) + "'s move " + item.ply;
    byId("review-source").textContent = Feedback.gameLabel(item.game) + " · " + Feedback.gameDetail(item.game);
    byId("review-state").textContent = item.status === "reviewed" ? "Reviewed" : "Needs review";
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
    renderDecision();
    byId("review-layout").hidden = false;
    renderBoard();
  }

  function showEmpty(message) {
    currentId = null;
    review = null;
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
      const loaded = await Storage.request("/feedback/" + encodeURIComponent(id));
      const loadedPosition = Game.loadGameState(Game.createGameState(loaded.before));
      if (sequence !== loadSequence) return;
      currentId = id;
      review = loaded;
      position = loadedPosition;
      const next = new URLSearchParams(filters);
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
    const response = await Storage.request("/feedback");
    queue = Feedback.filterItems(response.items, filters).map(function (item) { return item.id; });
  }

  // After a change the move may leave the filtered queue, so continue from where it was.
  async function openAfter(index, id) {
    await refreshQueue();
    const next = queue.includes(id) ? (queue.indexOf(id) + 1) % queue.length : index >= queue.length ? 0 : index;
    if (!queue.length) showEmpty("Nothing is left to review here. Mark more AI moves to add to the queue.");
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
      return Storage.request("/feedback/" + encodeURIComponent(id), {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(formValue())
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
  byId("review-form").addEventListener("submit", function (event) {
    event.preventDefault();
    save();
  });
  byId("review-skip").addEventListener("click", function () { step(1, true); });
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
    m: useMove, escape: cancelMove, s: save, k: function () { step(1, true); },
    arrowleft: function () { step(-1); }, arrowright: function () { step(1); }
  };
  document.addEventListener("keydown", function (event) {
    const typing = event.target.closest("textarea, select, summary");
    const changingRadio = event.target.closest("input") && event.key.startsWith("Arrow");
    const shortcut = shortcuts[event.key.toLowerCase()];
    if (!review || busy || typing || changingRadio || !shortcut ||
        event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    shortcut();
  });
  window.addEventListener("beforeunload", function (event) {
    if (hasUnsavedChanges()) event.preventDefault();
  });

  refreshQueue().then(function () {
    const id = params.get("id") || queue[0];
    if (id) return openMove(id);
    showEmpty("Nothing is waiting for review. Mark AI moves on a game or tuning board to add them here.");
  }).catch(function (error) {
    showEmpty("Your feedback could not be loaded: " + error.message);
  });
})();
