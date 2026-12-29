(function () {
  "use strict";

  const Storage = window.PunctStorage;
  const Feedback = window.PunctFeedback;
  const Replay = window.PunctReplay;
  const PAGE_SIZE = 20;
  const ANALYSIS_POLL_MS = 5000;
  const replayed = new Set();
  const byId = function (id) { return document.getElementById(id); };
  const tabs = ["player-tuning", "human-feedback"].map(function (id) {
    return { id: id, tab: byId("tab-" + id), panel: byId("panel-" + id) };
  });
  const filterInputs = {};
  ["status", "game", "model", "candidate", "phase", "player", "reason", "finding"].forEach(function (name) {
    filterInputs[name] = byId("feedback-filter-" + name);
  });
  let items = [];
  let page = 0;
  let loadSequence = 0;
  let refreshTimer = null;
  let suggestionsTimer = null;
  let suggestionsSequence = 0;
  let suggestions = [];
  let originalPreferences = [];

  function selectTab(id, focus) {
    tabs.forEach(function (entry) {
      const selected = entry.id === id;
      entry.tab.setAttribute("aria-selected", String(selected));
      entry.tab.tabIndex = selected ? 0 : -1;
      entry.panel.hidden = !selected;
      if (selected && focus) entry.tab.focus();
    });
  }

  function tabFromLocation() {
    return window.location.hash === "#human-feedback" ? "human-feedback" : "player-tuning";
  }

  function element(tagName, className, text) {
    const node = document.createElement(tagName);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function plural(count, singular) {
    return count + " " + singular + (count === 1 ? "" : "s");
  }

  function currentFilters() {
    const filters = {};
    Object.keys(filterInputs).forEach(function (name) {
      if (filterInputs[name].value) filters[name] = filterInputs[name].value;
    });
    return filters;
  }

  function setOptions(name, options) {
    const input = filterInputs[name];
    const selected = input.value;
    input.replaceChildren();
    options.forEach(function (option) {
      const node = element("option", "", option.label);
      node.value = option.value;
      input.appendChild(node);
    });
    input.value = options.some(function (option) { return option.value === selected; })
      ? selected : options[0].value;
  }

  function distinct(keyOf, labelOf) {
    const values = new Map();
    items.forEach(function (item) {
      const key = keyOf(item);
      if (key && !values.has(key)) values.set(key, { value: key, label: labelOf(item) });
    });
    return Array.from(values.values());
  }

  function updateFilterOptions() {
    const any = function (label) { return [{ value: "", label: label }]; };
    setOptions("game", any("All games").concat(distinct(
      function (item) { return item.game.key; },
      function (item) { return Feedback.gameLabel(item.game) + " · " + Feedback.gameDetail(item.game); }
    )));
    setOptions("model", any("All models").concat(distinct(
      function (item) { return item.model.key; }, function (item) { return item.model.label; }
    )));
    setOptions("candidate", any("All candidates").concat(distinct(
      function (item) { return item.game.candidateKey; },
      function (item) { return "Candidate " + (item.game.candidate + 1) + " · " + Feedback.gameLabel(item.game); }
    )));
  }

  function renderBars(container, rows, total) {
    container.replaceChildren();
    rows.forEach(function (row) {
      const line = element("div", "feedback-bar");
      const label = element("div", "feedback-bar-label");
      label.appendChild(element("span", "", row.label));
      label.appendChild(element("strong", "", String(row.count)));
      line.appendChild(label);
      const track = element("div", "feedback-bar-track");
      const fill = element("i");
      fill.style.width = (total ? row.count / total * 100 : 0) + "%";
      track.appendChild(fill);
      line.appendChild(track);
      container.appendChild(line);
    });
  }

  function renderSummary() {
    const summary = Feedback.summarize(items);
    const preferences = summary.alternatives + originalPreferences.length;
    byId("feedback-tab-count").textContent = String(summary.needsReview);
    byId("feedback-tab-count").hidden = !summary.needsReview;
    byId("feedback-tab-count").setAttribute("aria-label", plural(summary.needsReview, "move") + " to review");
    byId("feedback-total").textContent = String(summary.total);
    byId("feedback-games").textContent = "Across " + plural(summary.games, "game");
    byId("feedback-questionable").textContent = String(summary.questionable);
    byId("feedback-questionable-note").textContent = summary.total
      ? Math.round(summary.questionable / summary.total * 100) + "% of moves assessed" : "";
    byId("feedback-alternatives").textContent = String(preferences);
    byId("feedback-good").textContent = String(summary.good);
    byId("feedback-unsure").textContent = summary.unsure ? "Plus " + summary.unsure + " unsure" : "";
    byId("feedback-progress").max = Feedback.TRAINING_TARGET;
    byId("feedback-progress").value = Math.min(preferences, Feedback.TRAINING_TARGET);
    byId("feedback-progress-text").textContent = preferences + " of " + Feedback.TRAINING_TARGET +
      " preferences";
    byId("feedback-concerns").hidden = !summary.questionable;
    renderBars(byId("feedback-reasons"), summary.reasons.map(function (row) {
      return { count: row.count, label: { none: "No reason given", other: "Other" }[row.id] || row.id };
    }), summary.questionable);
    renderBars(byId("feedback-phases"), summary.phases, summary.questionable);
  }

  function renderAnalysis() {
    const analysis = Feedback.summarize(items).analysis;
    byId("feedback-analysis").hidden = !analysis.eligible;
    if (!analysis.eligible) return;
    const waiting = analysis.eligible - analysis.done - analysis.failed;
    byId("feedback-analysis-status").textContent = (waiting
      ? "Analyzed " + analysis.done + " of " + analysis.eligible + " moves. The rest run in the background, about a minute each."
      : "Analyzed " + plural(analysis.done, "reviewed move") + " with a preferred move.") +
      (analysis.failed ? " " + plural(analysis.failed, "analysis").replace("analysiss", "analyses") + " failed." : "") +
      (analysis.outdated ? " " + analysis.outdated + " used an earlier Best AI." : "");
    const repeat = analysis.failed + analysis.outdated;
    byId("feedback-analyze").hidden = !repeat;
    byId("feedback-analyze").textContent = "Analyze " + plural(repeat, "move") + " again";
    byId("feedback-analysis-results").hidden = !analysis.done;
    renderBars(byId("feedback-causes"), analysis.causes, analysis.done);
    renderBars(byId("feedback-verdicts"), analysis.verdicts, analysis.done);
    const findings = [];
    if (analysis.unsampled) {
      findings.push("If the AI had sampled " + (analysis.unsampled === 1 ? "the move it missed" : "all " +
        analysis.unsampled + " moves it missed") + ", " + analysis.unsampledShortlist +
        " would have ranked high enough to be searched.");
    }
    if (analysis.missedWins) {
      findings.push(plural(analysis.missedWins, "preferred move") + (analysis.missedWins === 1 ? " forces" : " force") +
        " a win that the AI missed.");
    }
    if (analysis.scoringOnly) {
      findings.push(analysis.scoringOnly + " of the " + analysis.decided + " results that favor a move rest only on the AI's own scoring, which is weak evidence.");
    }
    findings.push("The current Best AI usually plays your move in " + analysis.nowPreferred + " of these positions and repeats the original move in " +
      analysis.nowPlayed + ".");
    byId("feedback-findings").replaceChildren();
    findings.forEach(function (text) { byId("feedback-findings").appendChild(element("li", "", text)); });
  }

  function watchAnalysis() {
    window.clearTimeout(refreshTimer);
    if (items.some(function (item) {
      return item.analysis && ["waiting", "running"].includes(item.analysis.status);
    })) refreshTimer = window.setTimeout(load, ANALYSIS_POLL_MS);
    items.forEach(function (item) {
      if (!item.analysis || !item.analysis.needsBrowser || replayed.has(item.id)) return;
      replayed.add(item.id);
      Replay.run(item.id).then(load).catch(function (error) {
        byId("feedback-status").textContent = "A decision could not be repeated: " + error.message;
      });
    });
  }

  function reviewUrl(filters, id) {
    const params = new URLSearchParams(filters);
    if (id) params.set("id", id);
    return "move-review.html?" + params.toString();
  }

  function createRow(item, filters) {
    const row = element("tr");
    const game = element("td");
    game.appendChild(element("strong", "", Feedback.gameLabel(item.game)));
    game.appendChild(element("small", "", Feedback.gameDetail(item.game)));
    row.appendChild(game);
    const move = element("td", "feedback-move");
    move.appendChild(element("span", "player-dot " + item.player + "-dot"));
    move.appendChild(element("span", "", (item.player === "white" ? "White " : "Black ") + item.ply));
    row.appendChild(move);
    const assessment = element("td");
    assessment.appendChild(element("span", "", Feedback.assessmentLabel(item.assessment)));
    if (item.reason) assessment.appendChild(element("small", "", item.reason));
    row.appendChild(assessment);
    row.appendChild(element("td", "", Feedback.PHASES.find(function (phase) {
      return phase.id === item.phase;
    }).label));
    const model = element("td", "", item.model.label);
    if (item.role) model.appendChild(element("small", "", item.role === "candidate" ? "Candidate" : "Baseline"));
    row.appendChild(model);
    const status = element("td");
    status.appendChild(element("span", "feedback-pill" + (item.status === "reviewed" ? "" : " feedback-pill-open"),
      item.status === "reviewed" ? "Reviewed" : "Needs review"));
    if (item.analysis && item.analysis.status === "done") {
      status.appendChild(element("small", "", Feedback.VERDICTS.find(function (verdict) {
        return verdict.id === item.analysis.favors;
      }).label));
    } else if (item.hasAlternative) status.appendChild(element("small", "", "Preferred move saved"));
    row.appendChild(status);
    const action = element("td");
    const link = element("a", "", item.status === "reviewed" ? "Open" : "Review");
    link.href = reviewUrl(filters, item.id);
    link.setAttribute("aria-label", link.textContent + " " + item.player + " move " + item.ply + ", " +
      Feedback.gameLabel(item.game));
    action.appendChild(link);
    row.appendChild(action);
    return row;
  }

  function renderQueue() {
    const filters = currentFilters();
    const visible = Feedback.filterItems(items, filters);
    const pages = Math.max(1, Math.ceil(visible.length / PAGE_SIZE));
    page = Math.min(page, pages - 1);
    const start = page * PAGE_SIZE;
    byId("feedback-rows").replaceChildren();
    visible.slice(start, start + PAGE_SIZE).forEach(function (item) {
      byId("feedback-rows").appendChild(createRow(item, filters));
    });
    byId("feedback-table-wrap").hidden = !visible.length;
    byId("feedback-empty").hidden = !!visible.length;
    byId("feedback-empty").textContent = !items.length
      ? "No AI moves are marked yet. Select Mark beside an AI move in a game's move history, or on a tuning board."
      : filters.status === "needs-review" && Object.keys(filters).length === 1
        ? "Nothing is waiting for review." : "No marked moves match these filters.";
    byId("feedback-pages").hidden = pages === 1;
    byId("feedback-page").textContent = (start + 1) + "–" + Math.min(start + PAGE_SIZE, visible.length) +
      " of " + visible.length;
    byId("feedback-previous-page").disabled = page === 0;
    byId("feedback-next-page").disabled = page === pages - 1;
    const first = visible.find(function (item) { return item.status === "needs-review"; });
    byId("feedback-continue").hidden = !first;
    if (first) byId("feedback-continue").href = reviewUrl(filters, first.id);
  }

  async function load() {
    const sequence = ++loadSequence;
    try {
      const response = await Storage.request("/feedback");
      if (sequence !== loadSequence) return;
      items = response.items;
      const ignored = [];
      if (response.ignored.humanMoves) {
        ignored.push(plural(response.ignored.humanMoves, "marked human move") +
          (response.ignored.humanMoves === 1 ? " isn't" : " aren't") + " included, because only AI moves are reviewed.");
      }
      if (response.ignored.unreadable) {
        ignored.push(plural(response.ignored.unreadable, "marked move") + " could not be read from older records.");
      }
      byId("feedback-ignored").textContent = ignored.join(" ");
      byId("feedback-ignored").hidden = !ignored.length;
      byId("feedback-status").textContent = "";
      updateFilterOptions();
      renderSummary();
      renderAnalysis();
      renderQueue();
      watchAnalysis();
    } catch (error) {
      if (sequence !== loadSequence) return;
      byId("feedback-status").textContent = "Your feedback could not be loaded: " + error.message;
    }
  }

  function renderSuggestions() {
    const evidence = byId("suggestions-filter-evidence").value;
    const game = byId("suggestions-filter-game").value;
    const visible = suggestions.filter(function (item) {
      return (!evidence || item.verdict.basis === evidence) && (!game || item.game.key === game);
    });
    byId("suggestions-count").textContent = plural(suggestions.length, "suggestion") + " waiting";
    byId("suggestions-rows").replaceChildren();
    visible.forEach(function (item) {
      const row = element("tr");
      const gameCell = element("td");
      gameCell.appendChild(element("strong", "", Feedback.gameLabel(item.game)));
      gameCell.appendChild(element("small", "", Feedback.gameDetail(item.game)));
      row.appendChild(gameCell);
      row.appendChild(element("td", "", (item.player === "white" ? "White " : "Black ") + item.ply));
      row.appendChild(element("td", "", item.verdict.basis === "proven" ? "Tactical proof" :
        item.verdict.basis === "search" ? "Bounded search" : "Scores only · weak"));
      row.appendChild(element("td", "", item.outdated ? "Earlier Best AI" : "Needs review"));
      const action = element("td");
      const link = element("a", "", "Review");
      link.href = "move-review.html?suggestion=1&id=" + encodeURIComponent(item.id);
      link.setAttribute("aria-label", "Review suggestion for " + item.player + " move " + item.ply);
      action.appendChild(link);
      row.appendChild(action);
      byId("suggestions-rows").appendChild(row);
    });
    byId("suggestions-table-wrap").hidden = !visible.length;
    byId("suggestions-empty").hidden = !!visible.length;
    byId("suggestions-empty").textContent = suggestions.length
      ? "No suggestions match these filters." : "No suggestions waiting for review.";
  }

  function renderOriginalPreferences() {
    const rows = byId("original-preferences-rows");
    rows.replaceChildren();
    byId("original-preferences-count").textContent = plural(originalPreferences.length, "preference");
    byId("original-preferences-table-wrap").hidden = !originalPreferences.length;
    byId("original-preferences-empty").hidden = !!originalPreferences.length;
    originalPreferences.forEach(function (item) {
      const position = window.PunctGame.loadGameState(window.PunctGame.createGameState(item.before));
      const row = element("tr");
      const game = element("td");
      game.appendChild(element("strong", "", Feedback.gameLabel(item.game)));
      game.appendChild(element("small", "", Feedback.gameDetail(item.game)));
      row.appendChild(game);
      row.appendChild(element("td", "", (item.before.length % 2 ? "Black " : "White ") + (item.before.length + 1)));
      row.appendChild(element("td", "", window.PunctBoard.describeAction(item.preferred, position)));
      row.appendChild(element("td", "", window.PunctBoard.describeAction(item.dispreferred, position)));
      const action = element("td");
      const button = element("button", "button button-quiet", "Return to suggestions");
      button.type = "button";
      button.setAttribute("aria-label", "Remove preference and return move " + (item.before.length + 1) + " to suggestions");
      button.addEventListener("click", async function () {
        if (!window.confirm("Remove this preference and return the original AI suggestion to the queue?")) return;
        button.disabled = true;
        try {
          await Storage.request("/suggestions/" + encodeURIComponent(item.id) + "/reopen-preference", { method: "POST" });
          await loadSuggestions();
        } catch (error) {
          byId("suggestions-status").textContent = "The preference could not be removed: " + error.message;
        } finally {
          button.disabled = false;
        }
      });
      action.appendChild(button);
      row.appendChild(action);
      rows.appendChild(row);
    });
  }

  async function loadSuggestions() {
    const sequence = ++suggestionsSequence;
    window.clearTimeout(suggestionsTimer);
    try {
      const response = await Storage.request("/suggestions");
      if (sequence !== suggestionsSequence) return;
      const batch = response.batch;
      const running = batch && batch.status === "running";
      byId("suggestions-start").disabled = !!running;
      byId("suggestions-resume").hidden = !batch || batch.status !== "interrupted" || batch.outdated;
      byId("suggestions-progress").hidden = !batch || !batch.total;
      if (batch && batch.total) {
        byId("suggestions-progress").max = batch.total;
        byId("suggestions-progress").value = batch.completed;
      }
      byId("suggestions-status").textContent = !batch ? "No batch has been run yet."
        : (running ? "Analyzing" : batch.status === "interrupted" ? "Interrupted after analyzing" : "Analyzed") +
          " " + batch.completed + " of " + batch.total + " positions from " + plural(batch.games, "game") +
          ". " + batch.duplicates + " duplicates skipped." +
          (batch.unreadable ? " " + batch.unreadable + " positions could not be read." : "") +
          (batch.failed ? " " + batch.failed + " analyses failed: " + batch.errors.join("; ") +
            ". Start another batch to retry." : "") +
          (batch.outdated ? " Best AI has changed; start a new batch." : "");
      suggestions = response.items;
      originalPreferences = response.preferences;
      renderSummary();
      renderOriginalPreferences();
      const gameFilter = byId("suggestions-filter-game");
      const selectedGame = gameFilter.value;
      gameFilter.replaceChildren();
      const all = element("option", "", "All games");
      all.value = "";
      gameFilter.appendChild(all);
      const games = new Set();
      suggestions.forEach(function (item) {
        if (games.has(item.game.key)) return;
        games.add(item.game.key);
        const option = element("option", "", Feedback.gameLabel(item.game) + " · " + Feedback.gameDetail(item.game));
        option.value = item.game.key;
        gameFilter.appendChild(option);
      });
      gameFilter.value = games.has(selectedGame) ? selectedGame : "";
      renderSuggestions();
      if (running) suggestionsTimer = window.setTimeout(loadSuggestions, ANALYSIS_POLL_MS);
    } catch (error) {
      if (sequence !== suggestionsSequence) return;
      byId("suggestions-status").textContent = "Suggestions could not be loaded: " + error.message;
    }
  }

  async function runSuggestions(route, body) {
    byId("suggestions-start").disabled = true;
    byId("suggestions-resume").disabled = true;
    try {
      await Storage.request(route, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
      });
      await loadSuggestions();
    } catch (error) {
      byId("suggestions-status").textContent = "The batch could not start: " + error.message;
      byId("suggestions-start").disabled = false;
    } finally {
      byId("suggestions-resume").disabled = false;
    }
  }
  byId("suggestions-start").addEventListener("click", function () {
    runSuggestions("/suggestions", { source: byId("suggestions-source").value });
  });
  byId("suggestions-resume").addEventListener("click", function () {
    runSuggestions("/suggestions/resume", {});
  });
  byId("suggestions-filter-evidence").addEventListener("change", renderSuggestions);
  byId("suggestions-filter-game").addEventListener("change", renderSuggestions);
  tabs.forEach(function (entry, index) {
    entry.tab.addEventListener("click", function () {
      window.history.replaceState(null, "", "#" + entry.id);
      selectTab(entry.id);
    });
    entry.tab.addEventListener("keydown", function (event) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const next = tabs[(index + 1) % tabs.length];
      window.history.replaceState(null, "", "#" + next.id);
      selectTab(next.id, true);
    });
  });
  setOptions("status", [
    { value: "needs-review", label: "Needs review" }, { value: "reviewed", label: "Reviewed" },
    { value: "", label: "All" }
  ]);
  filterInputs.status.value = "needs-review";
  setOptions("phase", [{ value: "", label: "All stages" }].concat(Feedback.PHASES.map(function (phase) {
    return { value: phase.id, label: phase.label };
  })));
  setOptions("player", [
    { value: "", label: "Both colors" }, { value: "white", label: "White" }, { value: "black", label: "Black" }
  ]);
  setOptions("reason", [{ value: "", label: "All reasons" }].concat(Feedback.REASONS.map(function (reason) {
    return { value: reason, label: reason };
  }), [{ value: "none", label: "No reason given" }, { value: "other", label: "Other" }]));
  setOptions("finding", [{ value: "", label: "Any result" }].concat(
    Feedback.CAUSES.concat(Feedback.VERDICTS).map(function (entry) { return { value: entry.id, label: entry.label }; })
  ));
  byId("feedback-analyze").addEventListener("click", async function () {
    try {
      await Storage.request("/feedback/analyze", { method: "POST" });
      replayed.clear();
      await load();
    } catch (error) {
      byId("feedback-analysis-status").textContent = "The analysis could not start: " + error.message;
    }
  });
  Object.keys(filterInputs).forEach(function (name) {
    filterInputs[name].addEventListener("change", function () {
      page = 0;
      renderQueue();
    });
  });
  byId("feedback-clear").addEventListener("click", function () {
    Object.keys(filterInputs).forEach(function (name) {
      filterInputs[name].value = name === "status" ? "needs-review" : "";
    });
    page = 0;
    renderQueue();
  });
  byId("feedback-previous-page").addEventListener("click", function () { page -= 1; renderQueue(); });
  byId("feedback-next-page").addEventListener("click", function () { page += 1; renderQueue(); });
  window.addEventListener("focus", function () { load(); loadSuggestions(); });
  window.addEventListener("hashchange", function () { selectTab(tabFromLocation()); });
  selectTab(tabFromLocation());
  load();
  loadSuggestions();
})();
