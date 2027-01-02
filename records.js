(function () {
  "use strict";

  const Storage = window.PunctStorage;
  const Game = window.PunctGame;
  const Feedback = window.PunctFeedback;
  const elements = {
    search: document.getElementById("record-search"),
    mode: document.getElementById("record-mode"),
    statusFilter: document.getElementById("record-status"),
    outcome: document.getElementById("record-outcome"),
    winMethod: document.getElementById("record-win-method"),
    clear: document.getElementById("clear-record-filters"),
    summary: document.getElementById("records-summary"),
    status: document.getElementById("records-status"),
    loading: document.getElementById("records-loading"),
    list: document.getElementById("record-list"),
    pagination: document.getElementById("records-pagination"),
    previous: document.getElementById("records-previous"),
    next: document.getElementById("records-next"),
    page: document.getElementById("records-page")
  };
  const PAGE_SIZE = 25;
  let records = [];
  let totalRecords = 0;
  let matchingStats = null;
  let page = 0;
  let loadError = "";
  let loadSequence = 0;
  let refreshTimer = null;
  let migrating = true;

  function modeName(mode) {
    return {
      "human-human": "Human vs. human",
      "human-ai": "Human vs. computer",
      "ai-ai": "Computer vs. computer"
    }[mode] || "PÜNCT game";
  }

  function statusName(status) {
    return {
      completed: "Completed",
      interrupted: "Interrupted",
      "in-progress": "In progress"
    }[status] || status;
  }

  function winMethodName(method) {
    return {
      connection: "Won by connecting opposite sides",
      "central-control": "Won by central-hexagon control",
      draw: "Draw",
      unfinished: "Unfinished"
    }[method] || "";
  }

  function outcomeName(record) {
    if (record.status !== "completed" || !record.outcome) return statusName(record.status);
    if (record.outcome.winner === "white") return "White wins";
    if (record.outcome.winner === "black") return "Black wins";
    return "Draw";
  }

  function formatDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
  }

  function formatAction(action) {
    const shape = action.piece && action.piece.shape
      ? action.piece.shape + " piece"
      : "piece";
    const verb = action.type === "place" ? "placed" : "moved";
    const destination = Game.labelOf(action.to.anchor.q, action.to.anchor.r);
    const from = action.from
      ? " from " + Game.labelOf(action.from.anchor.q, action.from.anchor.r)
      : "";
    const storedPiece = action.piece;
    const definition = (action.pieceId && Game.getDefinition(action.pieceId)) ||
      (storedPiece && Game.DEFINITIONS.find(function (candidate) {
        return candidate.shape === storedPiece.shape && candidate.punctIndex === storedPiece.punctIndex;
      }));
    if (definition) {
      const type = definition.shape === "angle" ? "angular" : definition.shape === "triangle" ? "triangular" : "straight";
      return action.ply + ". " + action.player + " " + verb + " " +
        (type === "angular" ? "an " : "a ") + type + " piece" + from + ": " +
        Game.describePieceLocation(definition, action.to.anchor, action.to.orientation) + ".";
    }
    return action.ply + ". " + action.player + " " + verb + " a " +
      shape + from + " to (" + destination + "), orientation " +
      (action.to.orientation + 1) + ".";
  }

  function createActionList(actions) {
    const list = document.createElement("ol");
    list.className = "record-actions";
    actions.forEach(function (action) {
      const item = document.createElement("li");
      item.textContent = formatAction(action);
      if (Feedback.getAssessment(action.annotation)) {
        const annotation = document.createElement("div");
        annotation.className = "record-annotation";
        annotation.textContent = Feedback.describeAnnotation(action.annotation);
        item.appendChild(annotation);
      }
      if (action.decision) {
        const details = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "AI decision details";
        const data = document.createElement("pre");
        data.textContent = JSON.stringify(action.decision, null, 2);
        details.appendChild(summary);
        details.appendChild(data);
        item.appendChild(details);
      }
      list.appendChild(item);
    });
    return list;
  }

  function createRecordCard(record) {
    const card = document.createElement("article");
    card.className = "game-record-card";
    const header = document.createElement("div");
    header.className = "game-record-header";
    const title = document.createElement("h3");
    title.textContent = record.source === "comparison"
      ? "Computer comparison game"
      : modeName(record.mode);
    const link = document.createElement("a");
    link.textContent = title.textContent;
    link.href = "index.html?record=" + encodeURIComponent(record.id);
    link.target = "_blank";
    link.rel = "noopener";
    link.addEventListener("click", function (event) {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const viewer = window.open(link.href, "_blank", "popup,width=1200,height=900");
      if (viewer) {
        viewer.opener = null;
        event.preventDefault();
      }
    });
    title.textContent = "";
    title.appendChild(link);
    const outcome = document.createElement("span");
    outcome.className = "record-outcome";
    outcome.textContent = outcomeName(record);
    header.appendChild(title);
    header.appendChild(outcome);
    card.appendChild(header);

    const playerLabels = record.players
      ? " · White: " + record.players.white + " · Black: " + record.players.black
      : "";
    const tournamentInfo = record.tournament
      ? " · Pair " + record.tournament.pair + " · seed " + record.tournament.seed
      : "";
    const metadata = document.createElement("p");
    metadata.className = "record-metadata";
    metadata.textContent = formatDate(record.startedAt) + " · " +
      record.actionCount + " plies · " +
      (record.engineVersion ? "engine " + record.engineVersion : "engine version unknown") +
      (record.aiVersion ? " · AI " + record.aiVersion : "") +
      playerLabels + tournamentInfo;
    card.appendChild(metadata);

    const methodName = winMethodName(record.winMethod);
    if (methodName) {
      const method = document.createElement("p");
      method.className = "record-win-method";
      method.textContent = methodName;
      card.appendChild(method);
    }

    if (record.outcome && record.outcome.result) {
      const result = document.createElement("p");
      result.className = "record-result";
      result.textContent = record.outcome.result;
      card.appendChild(result);
    }

    const details = document.createElement("details");
    details.className = "record-moves";
    const summary = document.createElement("summary");
    summary.textContent = "Show " + record.actionCount + " recorded moves";
    details.appendChild(summary);
    let actionsRendered = false;
    let actionsLoading = false;
    details.addEventListener("toggle", function () {
      if (!details.open || actionsRendered || actionsLoading) return;
      actionsLoading = true;
      Storage.request("/records/" + encodeURIComponent(record.id)).then(function (fullRecord) {
        details.appendChild(createActionList(fullRecord.actions || []));
        actionsRendered = true;
      }).catch(function (error) {
        const message = document.createElement("p");
        message.className = "records-status";
        message.textContent = "Moves could not be loaded: " + error.message;
        details.appendChild(message);
      }).finally(function () {
        actionsLoading = false;
      });
    });
    card.appendChild(details);

    const copyRow = document.createElement("div");
    copyRow.className = "record-copy-row";
    const copyButton = document.createElement("button");
    copyButton.type = "button";
    copyButton.className = "button button-quiet";
    copyButton.textContent = "Copy game";
    const copyStatus = document.createElement("span");
    copyStatus.className = "records-status";
    copyStatus.setAttribute("role", "status");
    copyButton.addEventListener("click", async function () {
      copyButton.disabled = true;
      copyStatus.textContent = "";
      try {
        if (!window.navigator.clipboard || !window.navigator.clipboard.writeText) {
          throw new Error("Clipboard access is unavailable.");
        }
        const fullRecord = await Storage.request("/records/" + encodeURIComponent(record.id));
        const snapshot = Game.createGameState(fullRecord.actions);
        Game.loadGameState(snapshot);
        await window.navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2));
        copyStatus.textContent = "Game copied.";
      } catch (error) {
        copyStatus.textContent = "Game could not be copied: " + error.message;
      } finally {
        copyButton.disabled = false;
      }
    });
    copyRow.appendChild(copyButton);
    copyRow.appendChild(copyStatus);
    const fullButton = document.createElement("button");
    fullButton.type = "button";
    fullButton.className = "button button-quiet";
    fullButton.textContent = "Copy full record";
    fullButton.addEventListener("click", async function () {
      fullButton.disabled = true;
      copyStatus.textContent = "";
      try {
        if (!window.navigator.clipboard || !window.navigator.clipboard.writeText) {
          throw new Error("Clipboard access is unavailable.");
        }
        const fullRecord = await Storage.request("/records/" + encodeURIComponent(record.id));
        await window.navigator.clipboard.writeText(JSON.stringify(fullRecord, null, 2));
        copyStatus.textContent = "Full record copied.";
      } catch (error) {
        copyStatus.textContent = "Full record could not be copied: " + error.message;
      } finally {
        fullButton.disabled = false;
      }
    });
    copyRow.appendChild(fullButton);
    card.appendChild(copyRow);
    return card;
  }

  function render() {
    elements.loading.hidden = true;
    elements.summary.textContent = totalRecords
      ? totalRecords + " matching games · " + matchingStats.completed + " completed · " +
        matchingStats.interrupted + " interrupted" : "";
    elements.status.textContent = loadError || (totalRecords
      ? "Showing " + (page * PAGE_SIZE + 1) + "–" + (page * PAGE_SIZE + records.length) +
        " of " + totalRecords + " games."
      : "No saved games match these filters. Play or run a comparison to create records.");
    elements.pagination.hidden = !!loadError || totalRecords <= PAGE_SIZE;
    elements.previous.disabled = page === 0;
    elements.next.disabled = (page + 1) * PAGE_SIZE >= totalRecords;
    elements.page.textContent = "Page " + (page + 1) + " of " + Math.ceil(totalRecords / PAGE_SIZE);
    elements.list.replaceChildren();

    records.forEach(function (record) {
      elements.list.appendChild(createRecordCard(record));
    });
  }

  async function loadRecords() {
    if (migrating) return;
    const sequence = ++loadSequence;
    loadError = "";
    elements.loading.hidden = false;
    elements.previous.disabled = true;
    elements.next.disabled = true;
    elements.status.textContent = "Loading records from the local SQLite database…";
    const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(page * PAGE_SIZE) });
    const filters = [
      ["q", elements.search.value.trim()],
      ["mode", elements.mode.value],
      ["status", elements.statusFilter.value],
      ["outcome", elements.outcome.value],
      ["winMethod", elements.winMethod.value]
    ];
    filters.forEach(function (filter) {
      if (filter[1] && filter[1] !== "all") params.set(filter[0], filter[1]);
    });
    try {
      const result = await Storage.request("/records?" + params.toString());
      if (sequence !== loadSequence) return;
      if (page > 0 && page * PAGE_SIZE >= result.total) {
        page = Math.max(0, Math.ceil(result.total / PAGE_SIZE) - 1);
        return loadRecords();
      }
      records = result.records;
      totalRecords = result.total;
      matchingStats = result.matchingStats;
      render();
    } catch (error) {
      if (sequence !== loadSequence) return;
      records = [];
      totalRecords = 0;
      loadError = "Game records could not be loaded: " + error.message;
      render();
    }
  }

  function scheduleRefresh() {
    page = 0;
    loadSequence += 1;
    elements.previous.disabled = true;
    elements.next.disabled = true;
    if (refreshTimer) window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(function () {
      refreshTimer = null;
      loadRecords();
    }, 180);
  }

  [elements.search, elements.mode, elements.statusFilter, elements.outcome, elements.winMethod]
    .forEach(function (input) {
      input.addEventListener("input", scheduleRefresh);
      input.addEventListener("change", scheduleRefresh);
    });
  elements.clear.addEventListener("click", function () {
    elements.search.value = "";
    elements.mode.value = "all";
    elements.statusFilter.value = "all";
    elements.outcome.value = "all";
    elements.winMethod.value = "all";
    page = 0;
    if (refreshTimer) window.clearTimeout(refreshTimer);
    refreshTimer = null;
    loadRecords();
  });
  elements.previous.addEventListener("click", function () {
    if (page === 0) return;
    page -= 1;
    loadRecords();
  });
  elements.next.addEventListener("click", function () {
    if ((page + 1) * PAGE_SIZE >= totalRecords) return;
    page += 1;
    loadRecords();
  });
  window.addEventListener("focus", loadRecords);

  Storage.migrateLegacyStorage().then(function (migration) {
    migrating = false;
    if (window.location.protocol === "file:") {
      loadError = migration.imported
        ? "Legacy records were imported. Open http://127.0.0.1:4173/ to view them."
        : "Open http://127.0.0.1:4173/ to use the local SQLite game archive.";
      render();
      return;
    }
    return loadRecords();
  }).catch(function (error) {
    migrating = false;
    loadError = "Local SQLite storage is unavailable: " + error.message;
    render();
  });
})();
