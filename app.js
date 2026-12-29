(function () {
  "use strict";

  const Game = window.PunctGame;
  const ComputerPlayers = window.PunctComputerPlayers;
  const Storage = window.PunctStorage;
  const Board = window.PunctBoard;
  const Feedback = window.PunctFeedback;
  const liveParams = window.location && window.location.search
    ? new URLSearchParams(window.location.search) : null;
  const liveTuning = liveParams && liveParams.has("tuning") ? {
    id: liveParams.get("tuning"),
    candidate: liveParams.get("candidate"),
    pair: liveParams.get("pair"),
    game: liveParams.get("game")
  } : null;
  const archiveId = liveParams && liveParams.has("record") ? liveParams.get("record") : null;
  const archiveView = archiveId !== null && !liveTuning;
  const readOnlyView = !!liveTuning || archiveView;
  const SAVED_FINALIST_ID = "connection-neural-normalized-search-4-6-1000";
  const CURRENT_RECORD_KEY = "punct.standard.current-record.v1";
  const elements = {
    board: document.getElementById("board"),
    whitePlayer: document.getElementById("white-player"),
    blackPlayer: document.getElementById("black-player"),
    newGame: document.getElementById("new-game-top"),
    playAgain: document.getElementById("play-again"),
    closeResult: document.getElementById("close-result"),
    whiteChip: document.getElementById("white-chip"),
    blackChip: document.getElementById("black-chip"),
    moveCount: document.getElementById("move-count"),
    aiControl: document.getElementById("ai-control"),
    aiThinking: document.getElementById("ai-thinking"),
    aiThinkingTime: document.getElementById("ai-thinking-time"),
    humanThinking: document.getElementById("human-thinking"),
    humanThinkingTime: document.getElementById("human-thinking-time"),
    status: document.getElementById("status-message"),
    turnKicker: document.getElementById("turn-kicker"),
    turnTitle: document.getElementById("turn-title"),
    turnIndicator: document.getElementById("turn-indicator"),
    suggestionPanel: document.getElementById("suggestion-panel"),
    suggestionRequest: document.getElementById("suggestion-request"),
    suggestionStatus: document.getElementById("suggestion-status"),
    suggestionMove: document.getElementById("suggestion-move"),
    suggestionExplanation: document.getElementById("suggestion-explanation"),
    suggestionShow: document.getElementById("suggestion-show"),
    reserveList: document.getElementById("reserve-list"),
    whiteReserve: document.getElementById("white-reserve"),
    whiteReserveList: document.getElementById("white-reserve-list"),
    whiteReserveCount: document.getElementById("white-reserve-count"),
    opponentReserveTitle: document.getElementById("opponent-reserve-title"),
    opponentReserveList: document.getElementById("opponent-reserve-list"),
    opponentReserveCount: document.getElementById("opponent-reserve-count"),
    opponentReservePlayer: document.getElementById("opponent-reserve-player"),
    opponentReserveDot: document.getElementById("opponent-reserve-dot"),
    pieceTools: document.getElementById("piece-tools"),
    pieceName: document.getElementById("selected-piece-name"),
    pieceInstruction: document.getElementById("selected-piece-instruction"),
    orientation: document.getElementById("orientation-label"),
    confirm: document.getElementById("confirm-action"),
    cancel: document.getElementById("cancel-action"),
    rotateLeft: document.getElementById("rotate-left"),
    rotateRight: document.getElementById("rotate-right"),
    history: document.getElementById("move-history"),
    historyCount: document.getElementById("history-count"),
    historyFirst: document.getElementById("history-first"),
    historyPrevious: document.getElementById("history-previous"),
    historyNext: document.getElementById("history-next"),
    historyLast: document.getElementById("history-last"),
    historyPosition: document.getElementById("history-position"),
    undoMove: document.getElementById("undo-move"),
    continueFromHistory: document.getElementById("continue-from-history"),
    historyAnnotation: document.getElementById("history-annotation"),
    historyNoteLabel: document.getElementById("history-note-label"),
    historyAssessment: document.getElementById("history-assessment"),
    historyReason: document.getElementById("history-reason"),
    historyNote: document.getElementById("history-note"),
    historyNoteSave: document.getElementById("history-note-save"),
    historyNoteRemove: document.getElementById("history-note-remove"),
    historyNoteCancel: document.getElementById("history-note-cancel"),
    historyNoteStatus: document.getElementById("history-note-status"),
    recordStorageStatus: document.getElementById("record-storage-status"),
    gameStateText: document.getElementById("game-state-text"),
    gameStateStatus: document.getElementById("game-state-status"),
    copyGameState: document.getElementById("copy-game-state"),
    copyFullRecord: document.getElementById("copy-full-record"),
    liveGameTools: document.getElementById("live-game-tools"),
    copyLiveGameState: document.getElementById("copy-live-game-state"),
    copyLiveFullRecord: document.getElementById("copy-live-full-record"),
    liveGameStateStatus: document.getElementById("live-game-state-status"),
    loadGameState: document.getElementById("load-game-state"),
    overlay: document.getElementById("board-overlay"),
    result: document.getElementById("result-text")
  };

  let state = Game.createInitialState();
  let players = { white: elements.whitePlayer.value, black: elements.blackPlayer.value };
  let activeAction = null;
  let pendingCellKey = null;
  let history = [];
  let replayPly = null;
  let replayState = null;
  let annotationIndex = null;
  let annotationActions = null;
  let annotationBusy = false;
  let annotationVersion = 0;
  let liveAnnotations = [];
  let liveAnnotationsLoaded = false;
  let highlightedPieceId = null;
  let hoveredKey = null;
  let focusedKey = null;
  let activeKey = null;
  let keyValues = {};
  let currentRecord = null;
  let storageWarning = "";
  let recordSaveQueue = Promise.resolve();
  let aiTimer = null;
  let thinkingTimer = null;
  let aiPaused = false;
  let cancelSearch = null;
  let searchWorker = null;
  let searchGeneration = 0;
  let resultDismissed = false;
  let gameStateRandom = null;
  let liveSnapshot = null;
  let liveRecord = null;
  let loadedGame = false;
  let suggestionWorker = null;
  let suggestionAction = null;
  let suggestionPosition = null;
  let suggestionMoveCount = null;
  let suggestionAvailable = false;

  function isGameOver() {
    return !!state.result;
  }

  function displayedState() {
    return replayState || state;
  }

  function isComputer(player) {
    return players[player] === "ai";
  }

  function gameMode() {
    if (isComputer("white") && isComputer("black")) return "ai-ai";
    if (isComputer("white") || isComputer("black")) return "human-ai";
    return "human-human";
  }

  function currentAction() {
    if (!activeAction || !activeAction.anchor) return null;
    return {
      type: activeAction.type,
      pieceId: activeAction.pieceId,
      anchor: activeAction.anchor,
      orientation: activeAction.orientation
    };
  }

  function currentValidation() {
    const action = currentAction();
    return action ? Game.validateAction(state, action, state.turn) : null;
  }

  function drawBoard(animation) {
    elements.board.replaceChildren();
    drawCellGrid();
    drawStacks(animation);
    drawPreview();
    drawHistoryHighlight(animation);
    drawCoordinates();
    if (!liveTuning) drawHitTargets();
  }

  function renderReserve() {
    const position = displayedState();
    const humanTurn = replayPly === null && !isGameOver() && !isComputer(state.turn);
    const groups = Board.groupInventory(position, position.turn);
    elements.reserveList.replaceChildren();
    groups.forEach(function (group) {
      const button = Board.createReserveItem("button", group, position.turn, "available");
      button.type = "button";
      button.disabled = !humanTurn;
      const chosen = activeAction && activeAction.type === "place" &&
        Game.getDefinition(activeAction.pieceId).shape === group.definition.shape &&
        Game.getDefinition(activeAction.pieceId).punctIndex === group.definition.punctIndex;
      if (chosen) button.classList.add("selected");
      button.addEventListener("click", function () {
        if (!humanTurn) return;
        selectAction({
          type: "place",
          pieceId: group.ids[0],
          anchor: null,
          orientation: 0
        }, "Click a board space to place the PÜNCT.");
      });
      elements.reserveList.appendChild(button);
    });
    if (groups.length === 0) {
      const empty = document.createElement("p");
      empty.className = "history-empty";
      empty.textContent = "No pieces remain in reserve.";
      elements.reserveList.appendChild(empty);
    }
  }

  function renderReserves() {
    if (readOnlyView) {
      Board.renderReadOnlyReserve(displayedState(), "white", elements.whiteReserveList, elements.whiteReserveCount);
      Board.renderReadOnlyReserve(displayedState(), "black", elements.opponentReserveList, elements.opponentReserveCount);
      return;
    }
    renderReserve();
    const opponent = displayedState().turn === "white" ? "black" : "white";
    elements.opponentReservePlayer.textContent = opponent === "white" ? "White" : "Black";
    elements.opponentReserveDot.className = "player-dot " + opponent + "-dot";
    Board.renderReadOnlyReserve(displayedState(), opponent, elements.opponentReserveList, elements.opponentReserveCount);
  }

  function updateStatus(message) {
    if (message) elements.status.textContent = message;
  }

  function renderActionTools() {
    const selected = !!activeAction;
    const humanTurn = !isGameOver() && !isComputer(state.turn);
    elements.pieceTools.hidden = !selected;
    elements.cancel.disabled = (!selected && pendingCellKey === null) || !humanTurn;
    if (!selected) {
      elements.confirm.disabled = true;
      return;
    }

    const definition = Game.getDefinition(activeAction.pieceId);
    const label = definition.shape === "straight"
      ? "Straight piece"
      : definition.shape === "angle" ? "Angular piece" : "Triangular piece";
    elements.pieceName.textContent = label;
    elements.pieceInstruction.textContent = activeAction.type === "place"
      ? (activeAction.anchor ? "Rotate if needed, then confirm placement." : "Choose the PÜNCT space on the board.")
      : (activeAction.anchor ? "Rotate if needed, then confirm the move." : "Choose a destination along a straight line.");
    elements.orientation.textContent = "Orientation " + (activeAction.orientation + 1) + " / 6";
    const validation = currentValidation();
    elements.confirm.disabled = !humanTurn || !validation || !validation.valid;
    elements.rotateLeft.disabled = !humanTurn || Board.nextLegalOrientation(state, activeAction, -1) === null;
    elements.rotateRight.disabled = !humanTurn || Board.nextLegalOrientation(state, activeAction, 1) === null;
    if (validation && !validation.valid) updateStatus(validation.reason);
    else if (activeAction.anchor) updateStatus(activeAction.type === "place" ? "Ready to place." : "Ready to move.");
  }

  function renderTurn() {
    const position = displayedState();
    const whiteActive = position.turn === "white" && !position.result;
    const blackActive = position.turn === "black" && !position.result;
    elements.whiteChip.classList.toggle("active", whiteActive);
    elements.blackChip.classList.toggle("active", blackActive);
    const finishedTuning = readOnlyView && position.result;
    elements.turnKicker.textContent = finishedTuning ? "RESULT" : "CURRENT TURN";
    elements.turnIndicator.hidden = !!finishedTuning && !position.winner;
    elements.turnIndicator.className = "turn-indicator " + (finishedTuning ? position.winner : position.turn);
    const label = state.turn === "white" ? "White" : "Black";
    const playerType = isComputer(state.turn) ? "computer" : "player";
    const viewedLabel = position.turn === "white" ? "White" : "Black";
    if (finishedTuning) {
      const winner = position.winner === "white" ? "White" : "Black";
      elements.turnTitle.textContent = (position.winner ? winner + " won" : "Draw") +
        " on move " + position.moveCount;
    } else {
      elements.turnTitle.textContent = position.result ? "Game complete" :
        viewedLabel + " to move" + (replayPly === null ? "" : " (replay)");
    }
    const moveNumber = readOnlyView ? position.moveCount : Math.floor(position.moveCount / 2) + 1;
    elements.moveCount.textContent = "Move " + moveNumber;
    elements.aiControl.hidden = readOnlyView || isGameOver() || gameMode() !== "ai-ai" || aiPaused;
    if (!isGameOver() && isComputer(state.turn)) {
      updateStatus(aiPaused ? "Computer game paused." :
        "Computer is choosing a move. This search can take several minutes.");
    }
    else if (!isGameOver() && !activeAction) updateStatus(label + " (" + playerType + ") — place a piece or move one already in play.");
    if (archiveView && replayPly === null) updateStatus("Viewing saved game.");
    if (replayPly !== null) updateStatus("Viewing ply " + replayPly + " of " + history.length +
      (archiveView ? ". Select the latest move to return to the saved position." :
        ". " + (isGameOver() ? "Live game complete." : "Live: " + label + " to move.") +
        " Select the latest move to return to live play."));
    elements.overlay.hidden = replayPly !== null || !isGameOver() || resultDismissed;
    if (isGameOver()) elements.result.textContent = state.result;
  }

  function drawBoard(animation) {
    const action = currentAction();
    Board.draw(elements.board, displayedState(), {
      animation: animation,
      fadedPieceIds: activeAction && activeAction.type === "move" ? [activeAction.pieceId] : [],
      preview: action ? { action: action, valid: currentValidation().valid } : null,
      highlightedPieceId: highlightedPieceId,
      keyHighlight: activeKey ? keyValues[activeKey].cells : null,
      interactive: !readOnlyView
    });
  }

  function renderKey() {
    const position = displayedState();
    const center = Game.countControlledSpaces(position);
    ["white", "black"].forEach(function (player) {
      keyValues[player + "-connection"] = Game.shortestConnection(position, player);
      keyValues[player + "-placeable"] = Game.shortestConnection(position, player, true);
      keyValues[player + "-center"] = {
        count: center[player],
        cells: Object.keys(Game.CENTER).filter(function (cellKey) {
          return Game.visibleOwner(position, cellKey) === player;
        })
      };
      ["connection", "placeable", "center"].forEach(function (metric) {
        const key = player + "-" + metric;
        const button = document.getElementById(key);
        const count = keyValues[key].count;
        const value = count === null ? "Unavailable" : String(count);
        button.textContent = count === null ? "—" : value;
        const label = metric === "connection" ? " spaces to connect" :
          metric === "placeable" ? " placeable spaces to connect" : " spaces controlled in the center";
        button.setAttribute("aria-label", player + label + ": " + value +
          (metric === "center" ? "; highlight spaces" : "; highlight spaces on all minimum routes"));
      });
    });
  }

  function renderHistory() {
    const scrollTop = elements.history.scrollTop;
    elements.history.replaceChildren();
    elements.historyCount.textContent = String(history.length);
    const ply = replayPly === null ? history.length : replayPly;
    elements.historyFirst.disabled = !history.length || ply === 1;
    elements.historyPrevious.disabled = ply === 0;
    elements.historyNext.disabled = ply === history.length;
    elements.historyLast.disabled = ply === history.length;
    elements.historyPosition.textContent = replayPly === null
      ? (archiveView ? "Latest" : "Live") : "Ply " + ply + " / " + history.length;
    elements.undoMove.hidden = readOnlyView;
    elements.continueFromHistory.hidden = readOnlyView;
    elements.undoMove.disabled = readOnlyView || !history.length || replayPly !== null;
    elements.continueFromHistory.disabled = readOnlyView || (replayPly === null && !aiPaused);
    if (!history.length) {
      const empty = document.createElement("li");
      empty.className = "history-empty";
      empty.textContent = "Moves will appear here.";
      elements.history.appendChild(empty);
      return;
    }
    history.slice().reverse().forEach(function (entry, reverseIndex) {
      const index = history.length - reverseIndex - 1;
      const record = readOnlyView ? liveRecord : currentRecord;
      const actionRecord = record && record.actions[index];
      const annotation = actionRecord && actionRecord.annotation;
      const assessment = Feedback.getAssessment(annotation);
      const item = document.createElement("li");
      const number = document.createElement("span");
      number.className = "history-number";
      number.textContent = String(history.length - reverseIndex);
      const dot = document.createElement("span");
      dot.className = "history-color " + entry.player;
      const text = document.createElement("button");
      text.type = "button";
      text.className = "history-move";
      if (history.length - reverseIndex === ply) text.setAttribute("aria-current", "true");
      text.textContent = entry.player[0].toUpperCase() + entry.player.slice(1) + " " + entry.text;
      if (assessment) text.textContent += " — " + Feedback.describeAnnotation(annotation);
      text.addEventListener("click", function () {
        navigateHistory(history.length - reverseIndex);
      });
      item.appendChild(number);
      item.appendChild(dot);
      item.appendChild(text);
      const mark = document.createElement("button");
      mark.type = "button";
      mark.className = "history-mark";
      mark.disabled = archiveView || annotationBusy || (liveTuning && !liveAnnotationsLoaded);
      if (archiveView) mark.title = "Archived games are read-only.";
      mark.textContent = assessment ? "Edit" : "Mark";
      mark.setAttribute("aria-label", (assessment ? "Edit mark on move " : "Mark move ") + (index + 1));
      mark.addEventListener("click", function () {
        annotationIndex = index;
        annotationActions = liveTuning
          ? Game.createGameState(history.slice(0, index + 1).map(function (item) { return item.action; })).actions
          : null;
        elements.historyNoteLabel.textContent = "Your assessment of move " + (index + 1);
        elements.historyAssessment.value = assessment || "questionable";
        elements.historyReason.hidden = elements.historyAssessment.value !== "questionable";
        const note = Feedback.getReason(annotation);
        elements.historyNote.replaceChildren();
        ["", ...Feedback.REASONS].forEach(function (value) {
          const option = document.createElement("option");
          option.value = value;
          option.textContent = value || "No reason";
          elements.historyNote.appendChild(option);
        });
        if (note && !Feedback.REASONS.includes(note)) {
          const option = document.createElement("option");
          option.value = note;
          option.textContent = "Existing note: " + note;
          elements.historyNote.appendChild(option);
        }
        elements.historyNote.value = note;
        elements.historyNoteRemove.hidden = !assessment;
        elements.historyAnnotation.hidden = false;
        elements.historyAssessment.focus();
      });
      item.appendChild(mark);
      elements.history.appendChild(item);
    });
    elements.history.scrollTop = scrollTop;
  }

  function applyLiveAnnotations() {
    if (!liveRecord) return;
    liveRecord.actions.forEach(function (action, index) {
      delete action.annotation;
      const prefix = JSON.stringify(Game.createGameState(liveRecord.actions.slice(0, index + 1)).actions);
      const saved = liveAnnotations.find(function (entry) {
        return entry.ply === index + 1 && JSON.stringify(entry.actions) === prefix;
      });
      if (saved) action.annotation = saved.annotation;
    });
  }

  function tuningAnnotationsPath() {
    return "/tuning/" + encodeURIComponent(liveTuning.id) + "/annotations";
  }

  async function saveLiveAnnotation(annotation) {
    const index = annotationIndex;
    const actions = annotationActions;
    annotationBusy = true;
    annotationVersion += 1;
    elements.historyNoteSave.disabled = true;
    elements.historyNoteRemove.disabled = true;
    elements.historyNoteCancel.disabled = true;
    elements.historyNoteStatus.textContent = "Saving annotation…";
    renderHistory();
    try {
      await Storage.request(tuningAnnotationsPath(), {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          candidate: Number(liveTuning.candidate), pair: Number(liveTuning.pair),
          game: Number(liveTuning.game), ply: index + 1, actions: actions, annotation: annotation
        })
      });
      liveAnnotations = liveAnnotations.filter(function (entry) { return entry.ply !== index + 1; });
      if (annotation) liveAnnotations.push({ ply: index + 1, actions: actions, annotation: annotation });
      applyLiveAnnotations();
      annotationIndex = null;
      elements.historyAnnotation.hidden = true;
      elements.historyNoteStatus.textContent = "Annotation saved.";
    } catch (error) {
      elements.historyNoteStatus.textContent = "Annotation could not be saved: " + error.message;
    } finally {
      annotationBusy = false;
      annotationVersion += 1;
      elements.historyNoteSave.disabled = false;
      elements.historyNoteRemove.disabled = false;
      elements.historyNoteCancel.disabled = false;
      renderHistory();
    }
  }

  function saveAnnotation(annotation) {
    if (liveTuning) return saveLiveAnnotation(annotation);
    const action = currentRecord && currentRecord.actions[annotationIndex];
    if (!action) return;
    if (annotation) action.annotation = annotation;
    else delete action.annotation;
    action.annotatedAt = new Date().toISOString();
    annotationIndex = null;
    elements.historyAnnotation.hidden = true;
    persistRecords();
    renderHistory();
  }

  // A review in another tab can change this game's marks, so pick up any that are newer.
  async function refreshAnnotations() {
    const record = currentRecord;
    if (!record || !record.actions.length) return;
    let saved;
    try {
      await recordSaveQueue;
      saved = await Storage.request("/records/" + encodeURIComponent(record.id));
    } catch (error) {
      elements.historyNoteStatus.textContent = "Marks could not be refreshed: " + error.message;
      return;
    }
    if (record !== currentRecord) return;
    let changed = false;
    record.actions.forEach(function (action, index) {
      const stored = saved.actions[index];
      if (!stored || !stored.annotatedAt || stored.annotatedAt <= (action.annotatedAt || "")) return;
      action.annotatedAt = stored.annotatedAt;
      if (stored.annotation) action.annotation = stored.annotation;
      else delete action.annotation;
      changed = true;
    });
    if (changed) renderHistory();
  }

  function historyState(ply) {
    return Game.loadGameState(
      Game.createGameState(history.slice(0, ply).map(function (entry) { return entry.action; }))
    );
  }

  function navigateHistory(ply) {
    const previousPly = replayPly === null ? history.length : replayPly;
    if (ply < 0 || ply > history.length) return;
    const previous = displayedState();
    replayPly = ply === history.length ? null : ply;
    replayState = replayPly === null ? null : historyState(ply);
    activeAction = null;
    pendingCellKey = null;
    const selected = history[ply - 1];
    highlightedPieceId = selected ? selected.pieceId : null;
    let animation = null;
    if (ply === previousPly - 1 && history[ply].action.type === "move") {
      const current = history[ply];
      animation = {
        pieceId: current.pieceId,
        from: previous.pieces[current.pieceId],
        to: displayedState().pieces[current.pieceId]
      };
    } else if (ply !== previousPly - 1 && selected && selected.action.type === "move") {
      const before = previousPly === ply - 1 ? previous : historyState(ply - 1);
      animation = {
        pieceId: selected.pieceId,
        from: before.pieces[selected.pieceId],
        to: displayedState().pieces[selected.pieceId]
      };
    }
    render(animation);
    if (history.length) {
      const item = elements.history.children[history.length - Math.max(ply, 1)];
      const listBounds = elements.history.getBoundingClientRect();
      const itemBounds = item.getBoundingClientRect();
      if (itemBounds.top < listBounds.top) elements.history.scrollTop += itemBounds.top - listBounds.top;
      else if (itemBounds.bottom > listBounds.bottom) elements.history.scrollTop += itemBounds.bottom - listBounds.bottom;
    }
  }

  function continueFromPly(ply, resumeComputers) {
    if (readOnlyView || ply < 0 || ply >= history.length) return;
    const restored = historyState(ply);
    if (aiTimer) window.clearTimeout(aiTimer);
    aiTimer = null;
    searchGeneration += 1;
    if (cancelSearch) cancelSearch();
    stopThinking();
    archiveInterruptedGame();
    const previousRecord = currentRecord;
    const newRecord = makeGameRecord();
    newRecord.originId = previousRecord.originId || previousRecord.id;
    newRecord.actions = previousRecord.actions.slice(0, ply);
    currentRecord = newRecord;
    state = restored;
    history = history.slice(0, ply);
    replayPly = null;
    replayState = null;
    activeAction = null;
    pendingCellKey = null;
    highlightedPieceId = null;
    annotationIndex = null;
    elements.historyAnnotation.hidden = true;
    resultDismissed = false;
    gameStateRandom = null;
    aiPaused = !resumeComputers && (isComputer("white") || isComputer("black"));
    try {
      window.sessionStorage.setItem(CURRENT_RECORD_KEY, currentRecord.id);
    } catch (error) {
      storageWarning = "The current game session could not be tracked: " + error.message;
      elements.recordStorageStatus.textContent = storageWarning;
    }
    persistRecords();
    render();
    scheduleComputerTurn();
  }

  function persistRecords() {
    if (!currentRecord) return;
    const snapshot = JSON.parse(JSON.stringify(currentRecord));
    elements.recordStorageStatus.textContent = "Saving game to the local SQLite database…";
    recordSaveQueue = recordSaveQueue.catch(function () {}).then(function () {
      return Storage.saveRecord(snapshot);
    }).then(function () {
      storageWarning = "";
      elements.recordStorageStatus.textContent =
        "Game saved in the local SQLite database. Browse it from Game history.";
    }).catch(function (error) {
      storageWarning = "Game could not be saved: " + error.message;
      elements.recordStorageStatus.textContent = storageWarning;
    });
  }

  function updateRecordPlayers(record) {
    const computerIds = ["white", "black"].filter(isComputer).map(function (player) {
      return player + ":" + SAVED_FINALIST_ID;
    });
    record.aiVersion = computerIds.length ? computerIds.join(", ") : null;
    record.mode = gameMode();
    record.players = {
      white: isComputer("white") ? "computer (" + ComputerPlayers.PLAYERS[SAVED_FINALIST_ID].name + ")" : "human",
      black: isComputer("black") ? "computer (" + ComputerPlayers.PLAYERS[SAVED_FINALIST_ID].name + ")" : "human"
    };
  }

  function makeGameRecord() {
    const now = new Date().toISOString();
    const record = {
      schemaVersion: 1,
      id: Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10),
      ruleset: "standard",
      engineVersion: "2",
      startedAt: now,
      endedAt: null,
      status: "in-progress",
      winMethod: "unfinished",
      actions: [],
      outcome: null
    };
    updateRecordPlayers(record);
    return record;
  }

  function getRecordWinMethod(outcome) {
    if (!outcome) return "unfinished";
    if (!outcome.winner) return "draw";
    return outcome.score ? "central-control" : "connection";
  }

  function makeActionRecord(action, player, position, controller) {
    position = position || state;
    const validation = Game.validateAction(position, action, player);
    if (!validation.valid) return null;
    const existingPiece = position.pieces[action.pieceId];
    const definition = existingPiece || Game.getDefinition(action.pieceId);
    return {
      ply: position.moveCount + 1,
      player: player,
      controller: controller || (isComputer(player) ? "computer" : "human"),
      type: action.type,
      pieceId: action.pieceId,
      piece: {
        shape: definition.shape,
        punctIndex: definition.punctIndex,
        bridgeIndex: definition.bridgeIndex
      },
      from: existingPiece ? {
        anchor: { q: existingPiece.anchor.q, r: existingPiece.anchor.r },
        orientation: existingPiece.orientation,
        level: existingPiece.level
      } : null,
      to: {
        anchor: { q: action.anchor.q, r: action.anchor.r },
        orientation: action.orientation,
        level: validation.level
      }
    };
  }

  function saveActionRecord(actionRecord) {
    if (!currentRecord) currentRecord = makeGameRecord();
    updateRecordPlayers(currentRecord);
    currentRecord.actions.push(actionRecord);
    if (state.result) {
      currentRecord.status = "completed";
      currentRecord.endedAt = new Date().toISOString();
      currentRecord.outcome = Game.getOutcome(state);
      currentRecord.winMethod = getRecordWinMethod(currentRecord.outcome);
    }
    persistRecords();
  }

  function archiveInterruptedGame() {
    if (!currentRecord || !currentRecord.actions.length || currentRecord.status !== "in-progress") return;
    currentRecord.status = "interrupted";
    currentRecord.endedAt = new Date().toISOString();
    currentRecord.winMethod = "unfinished";
    persistRecords();
  }

  function render(animation) {
    renderSuggestion();
    renderTurn();
    renderReserves();
    renderActionTools();
    renderHistory();
    renderKey();
    drawBoard(animation);
  }

  function cancelSuggestion() {
    if (suggestionWorker) suggestionWorker.terminate();
    suggestionWorker = null;
  }

  function renderSuggestion() {
    const available = !readOnlyView && replayPly === null && !isGameOver() && !isComputer(state.turn);
    if (suggestionPosition !== state || suggestionMoveCount !== state.moveCount || suggestionAvailable !== available) {
      cancelSuggestion();
      suggestionAction = null;
      suggestionPosition = state;
      suggestionMoveCount = state.moveCount;
      suggestionAvailable = available;
      elements.suggestionStatus.textContent = available
        ? "Find a move for " + (state.turn === "white" ? "White" : "Black") + "."
        : "Suggestions are available on a human player's live turn.";
      elements.suggestionMove.textContent = "";
      elements.suggestionExplanation.textContent = "";
    }
    elements.suggestionPanel.hidden = readOnlyView;
    elements.suggestionRequest.disabled = !available || !!suggestionWorker;
    elements.suggestionShow.hidden = !available || !suggestionAction;
  }

  function explainSuggestion(position, action, decision) {
    const player = position.turn;
    const beforeConnection = Game.shortestConnection(position, player).count;
    const beforeCenter = Game.countControlledSpaces(position)[player];
    const after = Game.cloneState(position);
    const result = Game.applyAction(after, action, player);
    if (!result.valid) throw new Error("The suggested move is not legal: " + result.reason);
    if (after.result) {
      return after.winner === player ? "This move wins the game immediately." :
        "This move ends the game: " + after.result;
    }
    const connection = Game.shortestConnection(after, player).count;
    const center = Game.countControlledSpaces(after)[player];
    const summary = decision && decision.summary;
    const override = summary && summary.selection && summary.selection.tacticalOverride;
    const tactical = {
      "forced-win": "The AI found a forced win against every legal reply. ",
      "immediate-defense": "The AI selected this as a defense against an immediate threat. ",
      "avoided-confirmed-fork": "The AI selected this to avoid a confirmed forcing threat. "
    };
    const route = connection < beforeConnection
      ? "It shortens your estimated connection route from " + beforeConnection + " to " + connection +
        " spaces not yet controlled by you, bringing the sides closer together. "
      : "Your estimated connection route changes from " + beforeConnection + " to " + connection +
        " spaces not yet controlled by you. ";
    const centerChange = center > beforeCenter
      ? "It also increases your center control from " + beforeCenter + " to " + center +
        " spaces, useful if the game ends by reserve exhaustion. "
      : "Your center control changes from " + beforeCenter + " to " + center + " spaces. ";
    return (tactical[override] || "") +
      "Best AI favored this move after searching possible replies. " + route + centerChange +
      "These position measures are not necessarily why the AI chose it, and the route is not a count of moves. The suggestion does not guarantee success.";
  }

  elements.suggestionRequest.addEventListener("click", function () {
    if (!suggestionAvailable || suggestionWorker) return;
    suggestionAction = null;
    elements.suggestionMove.textContent = "";
    elements.suggestionExplanation.textContent = "";
    elements.suggestionShow.hidden = true;
    elements.suggestionStatus.textContent = "Searching for a move...";
    try {
      const worker = new Worker("game-search-worker.js");
      suggestionWorker = worker;
      elements.suggestionRequest.disabled = true;
      worker.onmessage = function (event) {
        if (suggestionWorker !== worker) return;
        try {
          if (!event.data || typeof event.data !== "object") throw new Error("The search worker returned an invalid response.");
          if (event.data.error) throw new Error(event.data.error);
          if (!event.data.action) throw new Error("No legal move was found.");
          const explanation = explainSuggestion(state, event.data.action, event.data.decision);
          suggestionAction = event.data.action;
          elements.suggestionMove.textContent = Board.describeAction(suggestionAction, state) + ".";
          elements.suggestionExplanation.textContent = explanation;
          elements.suggestionStatus.textContent = "Suggested move";
        } catch (error) {
          elements.suggestionStatus.textContent = "Suggestion failed: " + error.message;
        }
        cancelSuggestion();
        renderSuggestion();
      };
      worker.onerror = function (event) {
        event.preventDefault();
        if (suggestionWorker !== worker) return;
        elements.suggestionStatus.textContent = "Suggestion failed: " + (event.message || "The search worker failed.");
        cancelSuggestion();
        renderSuggestion();
      };
      worker.onmessageerror = function () {
        if (suggestionWorker !== worker) return;
        elements.suggestionStatus.textContent = "Suggestion failed: The search worker returned an invalid response.";
        cancelSuggestion();
        renderSuggestion();
      };
      worker.postMessage({ state: state, player: state.turn });
    } catch (error) {
      cancelSuggestion();
      elements.suggestionStatus.textContent = "Suggestion failed: " + error.message;
      renderSuggestion();
    }
  });

  elements.suggestionPanel.addEventListener("toggle", function () {
    if (!elements.suggestionPanel.open && suggestionWorker) {
      cancelSuggestion();
      elements.suggestionStatus.textContent = "Search cancelled. Find a move to try again.";
      renderSuggestion();
    }
  });

  elements.suggestionShow.addEventListener("click", function () {
    if (!suggestionAvailable || !suggestionAction) return;
    pendingCellKey = null;
    activeAction = Object.assign({}, suggestionAction);
    render();
    updateStatus("Suggested move shown on the board. Confirm it or choose another move.");
  });

  ["white", "black"].forEach(function (player) {
    ["connection", "placeable", "center"].forEach(function (metric) {
      const key = player + "-" + metric;
      const button = document.getElementById(key);
      button.addEventListener("mouseenter", function () { hoveredKey = key; activeKey = key; drawBoard(); });
      button.addEventListener("mouseleave", function () { hoveredKey = null; activeKey = focusedKey; drawBoard(); });
      button.addEventListener("focus", function () { focusedKey = key; activeKey = key; drawBoard(); });
      button.addEventListener("blur", function () { focusedKey = null; activeKey = hoveredKey; drawBoard(); });
    });
  });

  function selectAction(action, message) {
    let rejection = null;
    if (pendingCellKey !== null) {
      const positioned = Board.positionAction(state, action, pendingCellKey);
      if (positioned.action) action = positioned.action;
      else rejection = positioned.message;
    }
    pendingCellKey = null;
    activeAction = action;
    updateStatus(message);
    render();
    if (rejection) updateStatus(rejection);
  }

  function handleBoardSpace(cellKey) {
    if (readOnlyView || replayPly !== null || isGameOver() || isComputer(state.turn)) return;
    if (!activeAction) {
      if (!Game.getTop(state, cellKey)) {
        pendingCellKey = cellKey;
        render();
        const cell = Game.BOARD_BY_KEY[cellKey];
        updateStatus("Space (" + cell.q + ", " + cell.r + ") selected. Choose a reserve piece or an uncovered piece to move.");
        return;
      }
      const selection = Board.selectPiece(state, cellKey);
      if (!selection.action) {
        pendingCellKey = null;
        render();
        updateStatus(selection.message);
        return;
      }
      selectAction(selection.action, "Click a destination along a straight line from its PÜNCT.");
      return;
    }
    const positioned = Board.positionAction(state, activeAction, cellKey);
    if (!positioned.action) {
      updateStatus(positioned.message);
      return;
    }
    activeAction = positioned.action;
    render();
  }

  function finishAction() {
    if (replayPly !== null) return;
    const action = currentAction();
    if (!action) return;
    const player = state.turn;
    const description = Board.describeAction(action, state);
    const actionRecord = makeActionRecord(action, player);
    const result = Game.applyAction(state, action, player);
    if (!result.valid) {
      updateStatus(result.reason);
      render();
      return;
    }
    aiPaused = false;
    gameStateRandom = null;
    if (currentRecord) delete currentRecord.random;
    if (actionRecord) saveActionRecord(actionRecord);
    history.push({ player: player, text: description, pieceId: action.pieceId, action: action });
    activeAction = null;
    render();
    scheduleComputerTurn();
  }

  function chooseFinalistAction(position, player) {
    return new Promise(function (resolve, reject) {
      const worker = searchWorker || (searchWorker = new Worker("game-search-worker.js"));
      let finished = false;
      function finish(error, response, discardWorker) {
        if (finished) return;
        finished = true;
        cancelSearch = null;
        if (error || discardWorker) {
          worker.terminate();
          searchWorker = null;
        }
        if (error) reject(error);
        else resolve(response);
      }
      cancelSearch = function () {
        searchGeneration += 1;
        finish(null, null, true);
      };
      worker.onmessage = function (event) {
        if (!event.data || typeof event.data !== "object") finish(new Error("The search worker returned an invalid response."));
        else if (event.data.error) finish(new Error(event.data.error));
        else finish(null, event.data);
      };
      worker.onerror = function (event) {
        event.preventDefault();
        finish(new Error(event.message || "The search worker failed."));
      };
      worker.onmessageerror = function () {
        finish(new Error("The search worker returned an invalid response."));
      };
      try {
        worker.postMessage({ state: position, player: player });
      } catch (error) {
        finish(error);
      }
    });
  }

  function stopThinking() {
    if (thinkingTimer !== null) window.clearInterval(thinkingTimer);
    thinkingTimer = null;
    elements.aiThinking.hidden = true;
    elements.humanThinking.hidden = true;
  }

  function startThinking(indicator, time, minimum) {
    const startedAt = window.performance.now();
    const prefix = minimum ? "≥" : "";
    time.textContent = prefix + "0s";
    indicator.hidden = false;
    thinkingTimer = window.setInterval(function () {
      time.textContent = prefix + Math.floor((window.performance.now() - startedAt) / 1000) + "s";
    }, 1000);
  }

  function scheduleComputerTurn() {
    if (aiTimer) window.clearTimeout(aiTimer);
    aiTimer = null;
    stopThinking();
    if (isGameOver()) return;
    if (!isComputer(state.turn)) {
      startThinking(elements.humanThinking, elements.humanThinkingTime);
      return;
    }
    if (aiPaused) return;
    startThinking(elements.aiThinking, elements.aiThinkingTime);
    aiTimer = window.setTimeout(async function () {
      aiTimer = null;
      const currentState = state;
      const player = state.turn;
      const generation = searchGeneration;
      let response;
      try {
        response = await chooseFinalistAction(state, player);
      } catch (error) {
        if (generation !== searchGeneration || state !== currentState || state.turn !== player || aiPaused) return;
        stopThinking();
        render();
        updateStatus("Computer move failed: " + error.message);
        return;
      }
      if (generation !== searchGeneration || state !== currentState || state.turn !== player || aiPaused) return;
      stopThinking();
      const action = response && response.action;
      if (!action) {
        render();
        updateStatus("No legal action was found for the computer.");
        return;
      }
      const description = Board.describeAction(action, state);
      const actionRecord = makeActionRecord(action, player);
      const result = Game.applyAction(state, action, player);
      if (!result.valid) {
        render();
        updateStatus("Computer move failed: " + result.reason);
        return;
      }
      gameStateRandom = null;
      if (currentRecord) delete currentRecord.random;
      if (actionRecord) {
        if (response.decision) actionRecord.decision = response.decision;
        saveActionRecord(actionRecord);
      }
      history.push({ player: player, text: description, pieceId: action.pieceId, action: action });
      activeAction = null;
      render();
      scheduleComputerTurn();
    }, 350);
  }

  function newGame() {
    annotationIndex = null;
    elements.historyAnnotation.hidden = true;
    archiveInterruptedGame();
    if (aiTimer) window.clearTimeout(aiTimer);
    aiTimer = null;
    if (cancelSearch) cancelSearch();
    stopThinking();
    aiPaused = false;
    resultDismissed = false;
    gameStateRandom = null;
    loadedGame = false;
    players = { white: elements.whitePlayer.value, black: elements.blackPlayer.value };
    state = Game.createInitialState();
    currentRecord = makeGameRecord();
    try {
      window.sessionStorage.setItem(CURRENT_RECORD_KEY, currentRecord.id);
    } catch (error) {
      storageWarning = "The current game session could not be tracked: " + error.message;
      elements.recordStorageStatus.textContent = storageWarning;
    }
    activeAction = null;
    pendingCellKey = null;
    history = [];
    replayPly = null;
    replayState = null;
    highlightedPieceId = null;
    updateStatus("White moves first. Place a piece outside the central hexagon.");
    render();
    scheduleComputerTurn();
  }

  function changePlayers() {
    if (!loadedGame) {
      newGame();
      return;
    }
    searchGeneration += 1;
    if (aiTimer) window.clearTimeout(aiTimer);
    aiTimer = null;
    if (cancelSearch) cancelSearch();
    stopThinking();
    aiPaused = false;
    players = { white: elements.whitePlayer.value, black: elements.blackPlayer.value };
    updateRecordPlayers(currentRecord);
    if (currentRecord.actions.length) persistRecords();
    activeAction = null;
    pendingCellKey = null;
    render();
    scheduleComputerTurn();
  }

  async function copyGameState() {
    const status = readOnlyView ? elements.liveGameStateStatus : elements.gameStateStatus;
    try {
      if (!window.navigator || !window.navigator.clipboard || !window.navigator.clipboard.writeText) {
        throw new Error("Clipboard access is unavailable.");
      }
      if (readOnlyView && !liveSnapshot) throw new Error("No saved position is available yet.");
      const snapshot = readOnlyView
        ? JSON.parse(liveSnapshot)
        : Game.createGameState(currentRecord.actions, gameStateRandom ? gameStateRandom.state : undefined);
      await window.navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2));
      status.textContent = "Game state copied.";
    } catch (error) {
      status.textContent = "Game state could not be copied: " + error.message;
    }
  }

  async function copyFullRecord() {
    const status = readOnlyView ? elements.liveGameStateStatus : elements.gameStateStatus;
    try {
      if (!window.navigator || !window.navigator.clipboard || !window.navigator.clipboard.writeText) {
        throw new Error("Clipboard access is unavailable.");
      }
      if (readOnlyView && !liveRecord) throw new Error("No saved position is available yet.");
      await window.navigator.clipboard.writeText(JSON.stringify(readOnlyView ? liveRecord : currentRecord, null, 2));
      status.textContent = "Full record copied.";
    } catch (error) {
      status.textContent = "Full record could not be copied: " + error.message;
    }
  }

  function loadGameState() {
    let snapshot;
    let importedRecord = null;
    let importedState;
    const importedActions = [];
    const importedHistory = [];
    try {
      snapshot = JSON.parse(elements.gameStateText.value);
      if (snapshot && snapshot.schemaVersion === 1 && snapshot.ruleset === "standard" &&
          Array.isArray(snapshot.actions)) {
        importedRecord = snapshot;
        if (importedRecord.actions.length > 10000) throw new Error("Game state contains too many moves.");
        snapshot = Game.createGameState(importedRecord.actions);
        if (importedRecord.random !== undefined) snapshot.random = importedRecord.random;
      }
      importedState = Game.loadGameState(snapshot);
      const replay = Game.createInitialState();
      snapshot.actions.forEach(function (action, index) {
        const player = replay.turn;
        const description = Board.describeAction(action, replay);
        const source = importedRecord && importedRecord.actions[index];
        if (source && source.player && source.player !== player) throw new Error("Record move player does not match the turn.");
        const controller = source && source.controller === "computer" ? "computer" : "human";
        const record = makeActionRecord(action, player, replay, controller);
        const applied = Game.applyAction(replay, action, player);
        if (!applied.valid || !record) throw new Error("Validated game state could not be replayed.");
        importedActions.push(source ? Object.assign({}, source, record) : record);
        importedHistory.push({ player: player, text: description, pieceId: action.pieceId, action: action });
      });
    } catch (error) {
      elements.gameStateStatus.textContent = "Game state could not be loaded: " + error.message;
      return;
    }
    if (state.moveCount && !window.confirm("Loading this state will archive the current game. Continue?")) return;
    annotationIndex = null;
    elements.historyAnnotation.hidden = true;
    archiveInterruptedGame();
    if (aiTimer) window.clearTimeout(aiTimer);
    aiTimer = null;
    if (cancelSearch) cancelSearch();
    stopThinking();
    aiPaused = false;
    resultDismissed = false;
    state = importedState;
    loadedGame = true;
    gameStateRandom = snapshot.random || null;
    const newRecord = makeGameRecord();
    currentRecord = importedRecord ? Object.assign({}, importedRecord, {
      id: newRecord.id, originId: importedRecord.originId || importedRecord.id, status: "in-progress", endedAt: null, outcome: null, winMethod: "unfinished"
    }) : newRecord;
    if (gameStateRandom) currentRecord.random = gameStateRandom;
    currentRecord.actions = importedActions;
    history = importedHistory;
    replayPly = null;
    replayState = null;
    highlightedPieceId = null;
    if (state.result) {
      currentRecord.status = "completed";
      currentRecord.endedAt = new Date().toISOString();
      currentRecord.outcome = Game.getOutcome(state);
      currentRecord.winMethod = getRecordWinMethod(currentRecord.outcome);
    }
    try {
      window.sessionStorage.setItem(CURRENT_RECORD_KEY, currentRecord.id);
    } catch (error) {
      storageWarning = "The current game session could not be tracked: " + error.message;
      elements.recordStorageStatus.textContent = storageWarning;
    }
    if (currentRecord.actions.length) persistRecords();
    activeAction = null;
    pendingCellKey = null;
    elements.gameStateStatus.textContent = importedRecord ? "Full record loaded." : "Game state loaded.";
    render();
    scheduleComputerTurn();
  }

  document.addEventListener("click", function () {
    if (!highlightedPieceId) return;
    highlightedPieceId = null;
    drawBoard();
  }, true);

  elements.board.addEventListener("click", function (event) {
    const target = event.target.closest("[data-cell]");
    if (target) handleBoardSpace(target.getAttribute("data-cell"));
  });

  elements.board.addEventListener("keydown", function (event) {
    const target = event.target.closest("[data-cell]");
    if (target && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      handleBoardSpace(target.getAttribute("data-cell"));
    }
  });

  function dismissResult() {
    if (elements.overlay.hidden) return;
    const focusWasInside = elements.overlay.contains(document.activeElement);
    resultDismissed = true;
    elements.overlay.hidden = true;
    if (focusWasInside) elements.newGame.focus();
  }

  elements.closeResult.addEventListener("click", dismissResult);
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") dismissResult();
  });

  elements.rotateLeft.addEventListener("click", function () {
    if (!activeAction || isComputer(state.turn)) return;
    const orientation = Board.nextLegalOrientation(state, activeAction, -1);
    if (orientation === null) return;
    activeAction.orientation = orientation;
    render();
  });
  elements.rotateRight.addEventListener("click", function () {
    if (!activeAction || isComputer(state.turn)) return;
    const orientation = Board.nextLegalOrientation(state, activeAction, 1);
    if (orientation === null) return;
    activeAction.orientation = orientation;
    render();
  });
  elements.confirm.addEventListener("click", finishAction);
  elements.cancel.addEventListener("click", function () {
    activeAction = null;
    pendingCellKey = null;
    updateStatus("Choose a piece to place or move.");
    render();
  });
  elements.newGame.addEventListener("click", newGame);
  elements.copyGameState.addEventListener("click", copyGameState);
  elements.copyFullRecord.addEventListener("click", copyFullRecord);
  elements.copyLiveFullRecord.addEventListener("click", copyFullRecord);
  elements.copyLiveGameState.addEventListener("click", copyGameState);
  elements.loadGameState.addEventListener("click", loadGameState);
  elements.historyFirst.addEventListener("click", function () {
    if (history.length) navigateHistory(1);
  });
  elements.historyPrevious.addEventListener("click", function () {
    navigateHistory((replayPly === null ? history.length : replayPly) - 1);
  });
  elements.historyNext.addEventListener("click", function () {
    navigateHistory((replayPly === null ? history.length : replayPly) + 1);
  });
  elements.historyLast.addEventListener("click", function () {
    navigateHistory(history.length);
  });
  elements.undoMove.addEventListener("click", function () {
    if (!readOnlyView && replayPly === null && history.length) continueFromPly(history.length - 1);
  });
  elements.continueFromHistory.addEventListener("click", function () {
    if (readOnlyView) return;
    if (replayPly !== null) {
      if (!window.confirm("Continue from this position? Later moves will be removed from the current game.")) return;
      continueFromPly(replayPly, true);
    } else if (aiPaused) {
      aiPaused = false;
      render();
      if (isComputer(state.turn)) scheduleComputerTurn();
    }
  });
  elements.historyNoteSave.addEventListener("click", function () {
    if (annotationIndex === null || annotationBusy) return;
    return saveAnnotation(Feedback.createAnnotation(elements.historyAssessment.value, elements.historyNote.value));
  });
  elements.historyAssessment.addEventListener("change", function () {
    elements.historyReason.hidden = elements.historyAssessment.value !== "questionable";
  });
  elements.historyNoteRemove.addEventListener("click", function () {
    if (annotationIndex === null || annotationBusy) return;
    return saveAnnotation(null);
  });
  elements.historyNoteCancel.addEventListener("click", function () {
    annotationIndex = null;
    elements.historyAnnotation.hidden = true;
  });
  elements.playAgain.addEventListener("click", newGame);
  elements.whitePlayer.addEventListener("change", changePlayers);
  elements.blackPlayer.addEventListener("change", changePlayers);
  elements.aiControl.addEventListener("click", function () {
    if (readOnlyView || isGameOver() || gameMode() !== "ai-ai" || aiPaused) return;
    aiPaused = true;
    searchGeneration += 1;
    if (aiTimer) window.clearTimeout(aiTimer);
    aiTimer = null;
    if (cancelSearch) cancelSearch();
    if (isComputer(state.turn) || isGameOver()) stopThinking();
    render();
  });

  async function pollLiveTuning() {
    try {
      const job = await Storage.request("/tuning/" + encodeURIComponent(liveTuning.id));
      const progress = job.progress || {};
      let candidate = progress.currentCandidate;
      if (!candidate || candidate.index !== Number(liveTuning.candidate)) {
        const response = await Storage.request("/tuning/" + encodeURIComponent(liveTuning.id) +
          "/candidates?limit=1&offset=" + liveTuning.candidate);
        candidate = response.candidates[0];
      }
      if (!candidate || candidate.index !== Number(liveTuning.candidate)) {
        throw new Error("The tuning candidate is unavailable.");
      }
      const game = candidate.gameMoves.find(function (entry) {
        return entry.pairIndex === Number(liveTuning.pair) && entry.gameIndex === Number(liveTuning.game);
      });
      if (!game) throw new Error("The tuning game is unavailable.");
      let snapshot = game.gameState;
      if (!snapshot && game.moves === 0) snapshot = Game.createGameState([]);
      if (!snapshot) {
        throw new Error("No saved position is available for this game. Older games must restart before their positions can be shown.");
      }
      const serialized = JSON.stringify(snapshot);
      const checkpoint = progress.currentCandidate && progress.currentCandidate.index === candidate.index
        ? progress.checkpoint || {} : {};
      const savedGame = (checkpoint.inProgressGames || []).find(function (entry) {
        return entry.pairIndex === game.pairIndex && entry.gameIndex === game.gameIndex;
      });
      const savedMatch = (checkpoint.games || []).find(function (entry) {
        return entry.pairIndex === game.pairIndex && entry.gameIndex === game.gameIndex;
      });
      const decisions = game.decisions || (savedGame && savedGame.decisions) ||
        (savedMatch && savedMatch.match && savedMatch.match.decisions) || [];
      liveRecord = {
        schemaVersion: 1, ruleset: "standard", mode: "ai-ai", status: "in-progress",
        startedAt: new Date().toISOString(), random: snapshot.random,
        tuning: { id: liveTuning.id, candidate: candidate.index,
          pair: game.pairIndex, game: game.gameIndex },
        actions: snapshot.actions.map(function (action, index) {
          const record = Object.assign({}, action, {
            player: index % 2 ? "black" : "white", controller: "computer"
          });
          if (decisions[index]) record.decision = decisions[index];
          return record;
        })
      };
      applyLiveAnnotations();
      const version = annotationVersion;
      let annotationsChanged = false;
      try {
        const response = await Storage.request(tuningAnnotationsPath() +
          "?candidate=" + liveTuning.candidate + "&pair=" + liveTuning.pair + "&game=" + liveTuning.game);
        if (!Array.isArray(response.annotations)) throw new Error("Invalid annotation response.");
        if (version === annotationVersion && !annotationBusy) {
          annotationsChanged = !liveAnnotationsLoaded ||
            JSON.stringify(liveAnnotations) !== JSON.stringify(response.annotations);
          liveAnnotations = response.annotations;
          liveAnnotationsLoaded = true;
          if (elements.historyNoteStatus.textContent.startsWith("Annotations could not be loaded:")) {
            elements.historyNoteStatus.textContent = "";
          }
        }
      } catch (error) {
        elements.historyNoteStatus.textContent = "Annotations could not be loaded: " + error.message;
      }
      applyLiveAnnotations();
      const changed = serialized !== liveSnapshot;
      if (changed) {
        const importedState = Game.loadGameState(snapshot);
        const replay = Game.createInitialState();
        const importedHistory = snapshot.actions.map(function (action) {
          const player = replay.turn;
          const description = Board.describeAction(action, replay);
          const applied = Game.applyAction(replay, action, player);
          if (!applied.valid) throw new Error("The saved game could not be replayed.");
          return { player: player, text: description, pieceId: action.pieceId, action: action };
        });
        if (replayPly !== null) {
          if (replayPly >= importedHistory.length) {
            replayPly = null;
            replayState = null;
            highlightedPieceId = null;
          } else if (JSON.stringify(history.slice(0, replayPly).map(function (entry) { return entry.action; })) !==
              JSON.stringify(snapshot.actions.slice(0, replayPly))) {
            replayState = Game.loadGameState(Game.createGameState(snapshot.actions.slice(0, replayPly)));
            highlightedPieceId = null;
          }
        }
        state = importedState;
        history = importedHistory;
        liveSnapshot = serialized;
        render();
      } else if (annotationsChanged) {
        renderHistory();
      }
      elements.copyLiveGameState.disabled = false;
      elements.copyLiveFullRecord.disabled = false;
      if (game.status === "running" && ["running", "cancelling"].includes(job.status)) {
        if (changed || thinkingTimer === null) {
          stopThinking();
          startThinking(elements.aiThinking, elements.aiThinkingTime, true);
        }
      } else {
        stopThinking();
      }
      elements.status.textContent = "Watching candidate " + (candidate.index + 1) +
        ", pair " + (Number(liveTuning.pair) + 1) + ", game " + (Number(liveTuning.game) + 1) +
        " · " + (job.status === "interrupted" && game.status === "running" ? "interrupted" : game.status) + "." +
        (replayPly === null ? "" : " Viewing ply " + replayPly + " of " + history.length + ".");
      elements.recordStorageStatus.textContent = "Read-only board · tuning " + job.status + ".";
    } catch (error) {
      stopThinking();
      elements.recordStorageStatus.textContent = "Live game could not be updated: " + error.message;
    }
    window.setTimeout(pollLiveTuning, 1000);
  }

  if (readOnlyView) {
    document.body.classList.add("tuning-live-view");
    elements.liveGameTools.hidden = false;
    elements.copyLiveGameState.disabled = true;
    elements.copyLiveFullRecord.disabled = true;
    elements.whiteReserve.hidden = false;
    elements.opponentReserveTitle.textContent = "Black's reserve";
    elements.opponentReservePlayer.hidden = true;
    elements.opponentReserveDot.className = "player-dot black-dot";
    resultDismissed = true;
    render();
    if (archiveView) {
      elements.recordStorageStatus.textContent = "Loading saved game…";
      if (!archiveId) {
        elements.recordStorageStatus.textContent = "Invalid saved game link.";
        return;
      }
      Storage.request("/records/" + encodeURIComponent(archiveId)).then(function (record) {
        const snapshot = Game.createGameState(record.actions);
        const importedState = Game.loadGameState(snapshot);
        const replay = Game.createInitialState();
        const importedHistory = snapshot.actions.map(function (action) {
          const player = replay.turn;
          const description = Board.describeAction(action, replay);
          const applied = Game.applyAction(replay, action, player);
          if (!applied.valid) throw new Error("The saved game could not be replayed.");
          return { player: player, text: description, pieceId: action.pieceId, action: action };
        });
        state = importedState;
        history = importedHistory;
        liveRecord = record;
        liveSnapshot = JSON.stringify(snapshot);
        elements.copyLiveGameState.disabled = false;
        elements.copyLiveFullRecord.disabled = false;
        render();
        elements.status.textContent = "Viewing saved game.";
        elements.recordStorageStatus.textContent = "Read-only saved game.";
      }).catch(function (error) {
        elements.recordStorageStatus.textContent = "Saved game could not be loaded: " + error.message;
      });
      return;
    }
    if (!liveTuning.id || !/^\d+$/.test(liveTuning.candidate || "") ||
        !/^\d+$/.test(liveTuning.pair || "") || !/^[01]$/.test(liveTuning.game || "")) {
      elements.recordStorageStatus.textContent = "Invalid tuning game link.";
    } else {
      elements.recordStorageStatus.textContent = "Loading live tuning game…";
      pollLiveTuning();
    }
    return;
  }

  elements.recordStorageStatus.textContent =
    "Game records are saved in the local SQLite database.";
  let previousRecordId = null;
  try {
    previousRecordId = window.sessionStorage.getItem(CURRENT_RECORD_KEY);
  } catch (error) {
    storageWarning = "The previous game session could not be recovered: " + error.message;
  }
  currentRecord = makeGameRecord();
  try {
    window.sessionStorage.setItem(CURRENT_RECORD_KEY, currentRecord.id);
  } catch (error) {
    storageWarning = "The current game session could not be tracked: " + error.message;
  }
  if (storageWarning) elements.recordStorageStatus.textContent = storageWarning;
  Storage.migrateLegacyStorage().then(function () {
    if (previousRecordId) return Storage.interruptRecord(previousRecordId);
    return null;
  }).then(function () {
    if (!storageWarning) {
      elements.recordStorageStatus.textContent =
        "Game records are saved in the local SQLite database.";
    }
  }).catch(function (error) {
    storageWarning = "Local SQLite storage is unavailable: " + error.message;
    elements.recordStorageStatus.textContent = storageWarning;
  });
  window.addEventListener("focus", refreshAnnotations);
  render();
  scheduleComputerTurn();
})();
