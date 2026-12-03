(function () {
  "use strict";

  const Tournament = window.PunctTournament;
  const Storage = window.PunctStorage;
  const elements = {
    champion: document.getElementById("tournament-champion"),
    challenger: document.getElementById("tournament-challenger"),
    pairs: document.getElementById("tournament-pairs"),
    seed: document.getElementById("tournament-seed"),
    workers: document.getElementById("tournament-workers"),
    workerNote: document.getElementById("worker-count-note"),
    newSeed: document.getElementById("new-tournament-seed"),
    run: document.getElementById("run-tournament"),
    cancel: document.getElementById("cancel-tournament"),
    progress: document.getElementById("tournament-progress"),
    status: document.getElementById("tournament-status"),
    results: document.getElementById("tournament-results")
  };
  let running = false;
  let workerSettingsAvailable = true;
  let activeTournamentId = null;
  let pollTimer = null;

  function populatePlayers() {
    Object.keys(Tournament.PLAYERS).forEach(function (playerId) {
      const player = Tournament.PLAYERS[playerId];
      [elements.champion, elements.challenger].forEach(function (select) {
        const option = document.createElement("option");
        option.value = playerId;
        option.textContent = player.name;
        select.appendChild(option);
      });
    });
    elements.champion.value = "connection-heuristic-1";
    elements.challenger.value = "connection-heuristic-2-defense";
  }

  function setRunning(value) {
    running = value;
    elements.run.disabled = value;
    elements.cancel.hidden = !value;
    [
      elements.champion,
      elements.challenger,
      elements.pairs,
      elements.seed,
      elements.workers,
      elements.newSeed
    ].forEach(function (input) {
      input.disabled = value;
    });
    elements.progress.hidden = !value;
  }

  function winMethodName(method) {
    return {
      connection: "Connection",
      "central-control": "Central-hexagon control",
      draw: "Draw",
      unfinished: "Unfinished"
    }[method] || "Unknown";
  }

  function formatPercent(value) {
    return (value * 100).toFixed(1) + "%";
  }

  function formatPValue(value) {
    return value < 0.0001 ? "<0.0001" : value.toFixed(4);
  }

  function formatDuration(milliseconds) {
    const totalSeconds = milliseconds / 1000;
    if (totalSeconds >= 3600) {
      const hours = Math.floor(totalSeconds / 3600);
      const minutes = Math.floor(totalSeconds % 3600 / 60);
      const seconds = (totalSeconds % 60).toFixed(1);
      return hours + "h " + minutes + "m " + seconds + "s";
    }
    if (totalSeconds >= 60) {
      const minutes = Math.floor(totalSeconds / 60);
      const seconds = (totalSeconds % 60).toFixed(1);
      return minutes + "m " + seconds + "s";
    }
    return totalSeconds.toFixed(1) + "s";
  }

  function renderConfidenceChart(history) {
    if (!Array.isArray(history) || history.length === 0) return null;
    const points = history.filter(function (point) {
      return Number.isInteger(point.examinedPairs) && point.examinedPairs >= 0 &&
        Number.isFinite(point.lowerBound) && Number.isFinite(point.upperBound) &&
        point.lowerBound >= 0 && point.upperBound <= 1 &&
        point.lowerBound <= point.upperBound;
    });
    if (points.length === 0) return null;

    const namespace = "http://www.w3.org/2000/svg";
    const width = 720;
    const height = 300;
    const left = 58;
    const right = 18;
    const top = 14;
    const bottom = 48;
    const plotWidth = width - left - right;
    const plotHeight = height - top - bottom;
    const maxPairs = Math.max(1, points[points.length - 1].examinedPairs);
    const x = function (pairCount) {
      return left + pairCount / maxPairs * plotWidth;
    };
    const y = function (score) {
      return top + (1 - score) * plotHeight;
    };
    const makeSvgElement = function (name, attributes, text) {
      const element = document.createElementNS(namespace, name);
      Object.keys(attributes || {}).forEach(function (key) {
        element.setAttribute(key, attributes[key]);
      });
      if (text !== undefined) element.textContent = text;
      return element;
    };
    const figure = document.createElement("figure");
    figure.className = "confidence-chart";
    const svg = makeSvgElement("svg", {
      viewBox: "0 0 " + width + " " + height,
      role: "img",
      "aria-labelledby": "confidence-chart-title confidence-chart-description"
    });
    svg.appendChild(makeSvgElement("title", { id: "confidence-chart-title" },
      "95% confidence sequence by color-swapped pair"));
    svg.appendChild(makeSvgElement("desc", { id: "confidence-chart-description" },
      "The shaded band shows the lower and upper confidence bounds as pairs are examined in seed order. " +
      "Each pair contains two games with colors swapped."));

    [0, 0.25, 0.5, 0.75, 1].forEach(function (value) {
      const tickY = y(value);
      svg.appendChild(makeSvgElement("line", {
        x1: left, y1: tickY, x2: width - right, y2: tickY,
        class: value === 0.5 ? "confidence-grid confidence-even" : "confidence-grid"
      }));
      svg.appendChild(makeSvgElement("text", {
        x: left - 9, y: tickY + 4, "text-anchor": "end", class: "confidence-axis-tick"
      }, Math.round(value * 100) + "%"));
    });

    const xTicks = [];
    for (let index = 0; index <= 4; index += 1) {
      const tick = Math.round(maxPairs * index / 4);
      if (xTicks.indexOf(tick) === -1) xTicks.push(tick);
    }
    xTicks.forEach(function (value) {
      const tickX = x(value);
      svg.appendChild(makeSvgElement("line", {
        x1: tickX, y1: top, x2: tickX, y2: height - bottom, class: "confidence-grid"
      }));
      svg.appendChild(makeSvgElement("text", {
        x: tickX, y: height - bottom + 17, "text-anchor": "middle", class: "confidence-axis-tick"
      }, String(value)));
    });

    const upperPoints = points.map(function (point) {
      return x(point.examinedPairs) + "," + y(point.upperBound);
    });
    const lowerPoints = points.slice().reverse().map(function (point) {
      return x(point.examinedPairs) + "," + y(point.lowerBound);
    });
    svg.appendChild(makeSvgElement("polygon", {
      points: upperPoints.concat(lowerPoints).join(" "),
      class: "confidence-band"
    }));
    points.forEach(function (point) {
      const interval = makeSvgElement("line", {
        x1: x(point.examinedPairs),
        y1: y(point.upperBound),
        x2: x(point.examinedPairs),
        y2: y(point.lowerBound),
        class: "confidence-range"
      });
      interval.appendChild(makeSvgElement("title", {},
        "After " + point.examinedPairs + " pair(s): " +
        formatPercent(point.lowerBound) + " to " + formatPercent(point.upperBound)));
      svg.appendChild(interval);
    });
    ["upperBound", "lowerBound"].forEach(function (bound) {
      const path = points.map(function (point, index) {
        return (index === 0 ? "M" : "L") + x(point.examinedPairs) + " " + y(point[bound]);
      }).join(" ");
      svg.appendChild(makeSvgElement("path", {
        d: path,
        class: "confidence-bound"
      }));
    });
    const scorePoints = points.filter(function (point) {
      return Number.isFinite(point.challengerScore);
    });
    if (scorePoints.length) {
      const scorePath = scorePoints.map(function (point, index) {
        return (index === 0 ? "M" : "L") +
          x(point.examinedPairs) + " " + y(point.challengerScore);
      }).join(" ");
      svg.appendChild(makeSvgElement("path", {
        d: scorePath,
        class: "confidence-score"
      }));
    }

    svg.appendChild(makeSvgElement("text", {
      x: 16,
      y: top + plotHeight / 2,
      transform: "rotate(-90 16 " + (top + plotHeight / 2) + ")",
      "text-anchor": "middle",
      class: "confidence-axis-label"
    }, "Challenger score"));
    svg.appendChild(makeSvgElement("text", {
      x: left + plotWidth / 2,
      y: height - 7,
      "text-anchor": "middle",
      class: "confidence-axis-label"
    }, "Color-swapped pairs examined"));

    const legend = document.createElement("figcaption");
    legend.className = "confidence-chart-legend";
    legend.textContent = "Shaded band: 95% anytime-valid confidence sequence · Vertical marks: interval after each pair · " +
      "Line: average challenger score. Each pair is two games with colors swapped; unfinished pairs are excluded from scoring.";
    figure.appendChild(svg);
    figure.appendChild(legend);
    return figure;
  }

  function renderLegacyAnalysis(result) {
    if (result.status !== "completed" || !result.analysis) return null;
    const analysis = result.analysis;
    const section = document.createElement("section");
    section.className = "comparison-analysis";
    const title = document.createElement("h3");
    title.textContent = "Statistical analysis";
    section.appendChild(title);

    const sample = document.createElement("p");
    const runLabel = result.analysisRuns === 1
      ? "1 completed comparison run"
      : result.analysisRuns + " completed comparison runs";
    sample.textContent = analysis.completedPairs + " fully completed unique color-swapped pairs analyzed" +
      " across " + runLabel + "; " +
      analysis.excludedPairs + " pairs excluded because a game was unfinished. Repeated seeds count once.";
    section.appendChild(sample);

    if (analysis.completedPairs === 0) {
      const noData = document.createElement("p");
      noData.textContent = "There are no complete color-swapped pairs to compare yet, so no statistical conclusion is possible.";
      section.appendChild(noData);
    } else {
      const score = document.createElement("p");
      score.textContent = "Average challenger score: " + formatPercent(analysis.challengerScore) +
        " (50% is even). Pair preference: challenger " + analysis.challengerFavoredPairs +
        ", champion " + analysis.championFavoredPairs + ", tied " + analysis.tiedPairs + ".";
      section.appendChild(score);

      const conclusion = document.createElement("p");
      if (analysis.status === "challenger-better") {
        conclusion.textContent = "Evidence favors the challenger (exact paired sign test, p = " +
          formatPValue(analysis.pValue) + ").";
      } else if (analysis.status === "champion-better") {
        conclusion.textContent = "Evidence favors the champion (exact paired sign test, p = " +
          formatPValue(analysis.pValue) + ").";
      } else if (analysis.decisivePairs === 0) {
        conclusion.textContent = "No pairs favored either strategy, so this sample does not indicate which AI is stronger.";
      } else {
        conclusion.textContent = "Inconclusive: the pair results do not show a statistically significant advantage " +
          "(exact paired sign test, p = " + formatPValue(analysis.pValue) + ").";
      }
      section.appendChild(conclusion);

      if (analysis.status === "inconclusive") {
        const recommendation = document.createElement("p");
        if (analysis.additionalPairs > 0) {
          recommendation.textContent = "Sample suggestion: collect about " +
            analysis.recommendedTotalPairs + " unique color-swapped pairs total (" +
            analysis.targetDecisivePairs + " decisive pairs expected for 80% power to detect a 60/40 pair preference " +
            "at the 5% significance level). That is approximately " + analysis.additionalPairs +
            " more pairs at the observed tie rate. Each run is limited to 1,000 pairs; further runs with these same AIs " +
            "are pooled automatically, and duplicate seeds are not counted twice.";
        } else {
          recommendation.textContent = "This sample is large enough for the planned 60/40 pair-preference test. " +
            "No clear difference was found; detecting smaller strength differences would require more pairs.";
        }
        section.appendChild(recommendation);
      }
    }

    const method = document.createElement("p");
    method.className = "analysis-method";
    method.textContent = "Method: exact two-sided sign test on completed color-swapped pairs. Each game scores 1 for a win, 0.5 for a draw, and 0 for a loss; pairs with equal combined scores are tied.";
    section.appendChild(method);
    return section;
  }

  function renderSequentialAnalysis(result) {
    const analysis = result.sequentialAnalysis;
    const section = document.createElement("section");
    section.className = "comparison-analysis";
    const title = document.createElement("h3");
    title.textContent = "Sequential statistical analysis";
    section.appendChild(title);

    const sample = document.createElement("p");
    sample.textContent = analysis.completedPairs + " completed color-swapped pairs analyzed; " +
      analysis.excludedPairs + " pairs excluded because a game was unfinished. " +
      analysis.examinedPairs + " pairs examined in seed order.";
    section.appendChild(sample);

    if (analysis.challengerScore === null) {
      const noData = document.createElement("p");
      noData.textContent = "No pairs have been analyzed in seed order yet; later pairs may already be complete. " +
        "No statistical conclusion is possible until earlier pairs finish.";
      section.appendChild(noData);
    } else {
      const score = document.createElement("p");
      score.textContent = "Average challenger score: " + formatPercent(analysis.challengerScore) +
        " (50% is even). 95% anytime-valid confidence sequence: " +
        formatPercent(analysis.lowerBound) + " to " + formatPercent(analysis.upperBound) + ".";
      section.appendChild(score);
    }

    const chart = renderConfidenceChart(result.sequentialHistory);
    if (chart) section.appendChild(chart);

    const conclusion = document.createElement("p");
    if (analysis.status === "challenger-better") {
      conclusion.textContent = "The sequential boundary was crossed: evidence favors the challenger.";
    } else if (analysis.status === "champion-better") {
      conclusion.textContent = "The sequential boundary was crossed: evidence favors the champion.";
    } else if (analysis.status === "conflicting-evidence") {
      conclusion.textContent = "The two confidence-sequence boundaries conflicted. No winner is declared.";
    } else if (result.status === "completed" && analysis.stopReason === "maximum-pairs") {
      conclusion.textContent = "The maximum number of pairs was reached without crossing a boundary; the result is inconclusive.";
    } else if (result.status === "cancelled" || result.status === "interrupted" ||
        result.status === "failed") {
      conclusion.textContent = "The comparison ended before a boundary was crossed; the result is inconclusive.";
    } else {
      conclusion.textContent = "Monitoring results after each completed color-swapped pair.";
    }
    section.appendChild(conclusion);

    const method = document.createElement("p");
    method.className = "analysis-method";
    method.textContent = "Method: a 95% anytime-valid confidence sequence for bounded pair scores, checked in seed order after each pair. The two directions share a 5% false-positive budget within this run, assuming randomized completed pairs are representative independent samples. This tests for any advantage over 50%, not necessarily a practically meaningful margin. Each pair score is the average of the two game scores (win 1, draw 0.5, loss 0); pairs with an unfinished game are excluded.";
    section.appendChild(method);
    return section;
  }

  function renderAnalysis(result) {
    return result.sequentialAnalysis
      ? renderSequentialAnalysis(result)
      : renderLegacyAnalysis(result);
  }

  function formatDiagnosticMilliseconds(value) {
    return Number.isFinite(value) ? value.toFixed(1) + "ms" : "n/a";
  }

  function formatDiagnosticPercent(value) {
    return Number.isFinite(value) ? value.toFixed(1) + "%" : "n/a";
  }

  function renderPerformanceDiagnostics(performanceDiagnostics) {
    if (!performanceDiagnostics) return null;
    const stages = (performanceDiagnostics.stages || []).slice();
    if (performanceDiagnostics.currentStage) stages.push(performanceDiagnostics.currentStage);
    if (!stages.length) return null;

    const details = document.createElement("details");
    details.className = "performance-diagnostics";
    details.open = !!performanceDiagnostics.currentStage;
    const title = document.createElement("summary");
    title.textContent = "Performance diagnostics (" + stages.length + " stage(s))";
    details.appendChild(title);
    const note = document.createElement("p");
    note.textContent = "Process CPU includes this server's worker threads; concurrent comparisons share these counters. " +
      "Summary compute time separates JSON aggregation from SQLite reads and writes.";
    details.appendChild(note);

    const list = document.createElement("ol");
    list.className = "performance-diagnostics-list";
    stages.forEach(function (stage) {
      const item = document.createElement("li");
      const heading = document.createElement("h4");
      heading.textContent = stage.phase + " · " + stage.workerCount + " workers · " +
        stage.pairs + " pairs · " + stage.plies + " plies" +
        (stage.status === "running" ? " · in progress" : "");
      item.appendChild(heading);

      const overall = document.createElement("p");
      overall.textContent = "Wall " + formatDuration(stage.wallMs) +
        "; process CPU " + formatDiagnosticMilliseconds(stage.processCpuMs) +
        " (" + (Number.isFinite(stage.cpuCoresUsed) ? stage.cpuCoresUsed.toFixed(2) : "n/a") +
        " cores; " + formatDiagnosticPercent(stage.cpuPercentOfMachine) +
        " of available CPUs); summed AI action time " +
        formatDiagnosticMilliseconds(stage.aiActionMs) + ".";
      item.appendChild(overall);

      const workers = document.createElement("p");
      workers.textContent = "Worker event-loop active " +
        formatDiagnosticPercent(stage.workerEventLoopUtilizationPercent) +
        "; summed worker runtime " + formatDiagnosticMilliseconds(stage.workerRuntimeMs) +
        "; summed pair wall time " + formatDiagnosticMilliseconds(stage.pairWallMs) + ".";
      item.appendChild(workers);

      const persistence = document.createElement("p");
      persistence.textContent = "Persistence: " + formatDiagnosticMilliseconds(stage.matchSaveTotalMs) +
        " total; match inserts " + formatDiagnosticMilliseconds(stage.matchInsertMs) +
        "; summary refresh read/compute/write " +
        formatDiagnosticMilliseconds(stage.summaryReadMs) + " / " +
        formatDiagnosticMilliseconds(stage.summaryComputeMs) + " / " +
        formatDiagnosticMilliseconds(stage.summaryWriteMs) + ".";
      item.appendChild(persistence);

      const eventLoop = document.createElement("p");
      eventLoop.textContent = "Server event-loop utilization " +
        formatDiagnosticPercent(stage.mainEventLoopUtilizationPercent) +
        "; delay p95/max " + formatDiagnosticMilliseconds(stage.mainEventLoopDelayP95Ms) +
        " / " + formatDiagnosticMilliseconds(stage.mainEventLoopDelayMaxMs) + ".";
      item.appendChild(eventLoop);
      list.appendChild(item);
    });
    details.appendChild(list);
    return details;
  }

  function renderResult(result) {
    elements.results.replaceChildren();
    if (!result) return;

    const championName = Tournament.PLAYERS[result.championId]
      ? Tournament.PLAYERS[result.championId].name
      : result.championId;
    const challengerName = Tournament.PLAYERS[result.challengerId]
      ? Tournament.PLAYERS[result.challengerId].name
      : result.challengerId;
    const matches = result.matches || [];
    const summary = result.summary ||
      Tournament.summarize(matches, result.championId, result.challengerId);
    const startedAt = Date.parse(result.startedAt);
    const endedAt = result.finishedAt ? Date.parse(result.finishedAt) : Date.now();
    const elapsedMs = Number.isFinite(startedAt) && Number.isFinite(endedAt)
      ? Math.max(0, endedAt - startedAt)
      : null;
    const details = document.createElement("p");
    details.textContent = result.pairs + " color-swapped pairs · seed " + result.seed +
      " · " + matches.length + " of " + (result.pairs * 2) + " games played · " +
      (summary.averageDurationMs / 1000).toFixed(2) + "s average per game · " +
      (Number.isFinite(summary.medianPlyDurationMs)
        ? summary.medianPlyDurationMs.toFixed(1) + "ms median AI time per ply"
        : "n/a median AI time per ply");
    if (elapsedMs !== null) details.textContent += " · " + formatDuration(elapsedMs) + " total elapsed";
    if (Number.isInteger(result.workerCount)) {
      details.textContent += " · worker count " + result.workerCount;
    }
    elements.results.appendChild(details);

    const score = document.createElement("p");
    score.textContent = championName + ": " + summary.championWins + " wins (" +
      summary.championWhiteWins + " as White, " + summary.championBlackWins +
      " as Black); " + challengerName + ": " + summary.challengerWins + " wins (" +
      summary.challengerWhiteWins + " as White, " + summary.challengerBlackWins +
      " as Black); draws: " + summary.draws + "; unfinished: " + summary.interrupted + ".";
    elements.results.appendChild(score);

    const performanceDetails = renderPerformanceDiagnostics(result.performanceDiagnostics);
    if (performanceDetails) elements.results.appendChild(performanceDetails);

    if (result.error) {
      const error = document.createElement("p");
      error.textContent = "Tournament error: " + result.error;
      elements.results.appendChild(error);
    }
    const analysis = renderAnalysis(result);
    if (analysis) elements.results.appendChild(analysis);
    if (!matches.length) return;

    const tableWrap = document.createElement("div");
    tableWrap.className = "tournament-match-list";
    const table = document.createElement("table");
    const head = document.createElement("thead");
    const header = document.createElement("tr");
    ["Pair", "Champion color", "Result", "Win method", "Plies", "Seconds"].forEach(function (label) {
      const cell = document.createElement("th");
      cell.textContent = label;
      header.appendChild(cell);
    });
    head.appendChild(header);
    table.appendChild(head);

    const body = document.createElement("tbody");
    matches.forEach(function (match, index) {
      const row = document.createElement("tr");
      const pair = match.pairIndex === undefined ? Math.floor(index / 2) + 1 : match.pairIndex + 1;
      const resultLabel = match.status !== "completed"
        ? "Unfinished"
        : !match.winnerId ? "Draw"
          : match.winnerId === result.championId ? "Champion wins" : "Challenger wins";
      [
        String(pair),
        match.championColor,
        resultLabel,
        winMethodName(match.winMethod),
        String(match.plies),
        ((match.durationMs || 0) / 1000).toFixed(2)
      ].forEach(function (value, valueIndex) {
        const cell = document.createElement("td");
        cell.textContent = value;
        if (valueIndex === 2 && match.result) cell.title = match.result;
        row.appendChild(cell);
      });
      body.appendChild(row);
    });
    table.appendChild(body);
    tableWrap.appendChild(table);
    elements.results.appendChild(tableWrap);
    tableWrap.scrollTop = tableWrap.scrollHeight;
  }

  function showTournament(result) {
    elements.progress.max = Math.max(1, result.pairs * 2);
    elements.progress.value = result.matches.length;
    renderResult(result);
    if (result.status === "completed" || result.status === "cancelled" ||
        result.status === "interrupted" || result.status === "failed") {
      activeTournamentId = null;
      setRunning(false);
      elements.status.textContent = result.status === "completed"
        ? result.sequentialAnalysis &&
          result.sequentialAnalysis.stopReason === "statistical-boundary"
          ? "Comparison stopped early after crossing a sequential boundary; matches are saved. " +
            "Worker count: " + result.workerCount + "."
          : result.sequentialAnalysis &&
            result.sequentialAnalysis.stopReason === "maximum-pairs"
            ? "Maximum pairs reached; matches are saved. " +
              "Worker count: " + result.workerCount + "."
            : "Comparison complete; matches are saved in the local SQLite database. " +
              "Worker count: " + result.workerCount + "."
        : result.status === "cancelled"
          ? "Comparison cancelled; completed matches are saved."
          : result.status === "failed"
            ? "Comparison failed: " + (result.error || "see the tournament result.")
            : "Comparison was interrupted; completed matches are saved.";
      return false;
    }
    elements.status.textContent = result.sequentialAnalysis &&
      result.sequentialAnalysis.stopReason === "statistical-boundary"
      ? "Sequential boundary crossed; stopping remaining workers…"
      : "Completed " + result.matches.length + " of " +
        (result.pairs * 2) + " games" +
        (result.status === "cancelling" ? " · cancelling…" : "…");
    return true;
  }

  async function loadWorkerSettings() {
    try {
      const settings = await Storage.request("/settings/worker-count");
      elements.workers.max = String(settings.maxWorkerCount);
      elements.workers.value = String(settings.workerCount);
      elements.workerNote.textContent = "Saved worker count: " +
        settings.workerCount + " workers (maximum " + settings.maxWorkerCount + ").";
    } catch (error) {
      if (error.message !== "API endpoint not found.") throw error;
      workerSettingsAvailable = false;
      elements.workers.max = "8";
      elements.workers.value = "8";
      elements.workerNote.textContent = "This server has not been restarted since worker settings were added. " +
        "Using its fixed pool (up to 8 workers); restart `node server.js` to enable saved settings.";
    }
  }

  async function saveWorkerPreference() {
    const workerCount = Number(elements.workers.value);
    const maximum = elements.workers.max === "" ? null : Number(elements.workers.max);
    if (!Number.isInteger(workerCount) || workerCount < 1) {
      elements.status.textContent = "Choose a positive whole-number worker count.";
      return false;
    }
    if (maximum !== null && workerCount > maximum) {
      elements.status.textContent = "Choose a worker count from 1 to " + maximum + ".";
      return false;
    }
    if (!workerSettingsAvailable) return true;
    try {
      const settings = await Storage.request("/settings/worker-count", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workerCount: workerCount })
      });
      elements.workers.value = String(settings.workerCount);
      elements.workerNote.textContent = "Saved worker count: " +
        settings.workerCount + " workers (maximum " + settings.maxWorkerCount + ").";
      return true;
    } catch (error) {
      elements.status.textContent = "Worker preference could not be saved: " + error.message;
      return false;
    }
  }

  async function pollTournament() {
    if (!activeTournamentId) return;
    try {
      const result = await Storage.request("/tournaments/" + encodeURIComponent(activeTournamentId));
      if (showTournament(result)) pollTimer = window.setTimeout(pollTournament, 350);
    } catch (error) {
      elements.status.textContent = "Could not read comparison progress: " + error.message;
      activeTournamentId = null;
      setRunning(false);
    }
  }

  async function loadLatestTournament() {
    try {
      const response = await Storage.request("/tournaments?limit=1");
      if (response.tournaments.length) {
        const result = response.tournaments[0];
        renderResult(result);
        elements.status.textContent = result.status === "completed"
          ? "Showing the latest saved comparison."
          : "Showing the latest saved comparison (" + result.status + ").";
      } else {
        elements.status.textContent = "No saved comparison is available yet.";
      }
    } catch (error) {
      elements.status.textContent = "Comparison history could not be loaded: " + error.message;
    }
  }

  async function startComparison() {
    if (running) return;
    if (!await saveWorkerPreference()) return;
    setRunning(true);
    elements.status.textContent = "Starting parallel comparison…";
    elements.results.replaceChildren();
    try {
      const result = await Storage.request("/tournaments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          championId: elements.champion.value,
          challengerId: elements.challenger.value,
          pairs: Number(elements.pairs.value),
          seed: Number(elements.seed.value),
          workerCount: Number(elements.workers.value)
        })
      });
      activeTournamentId = result.id;
      pollTournament();
    } catch (error) {
      elements.status.textContent = "Comparison could not start: " + error.message;
      setRunning(false);
    }
  }

  async function cancelComparison() {
    if (!activeTournamentId) return;
    elements.status.textContent = "Cancellation requested; workers are finishing their current decisions…";
    try {
      await Storage.request("/tournaments/" + encodeURIComponent(activeTournamentId), {
        method: "DELETE"
      });
    } catch (error) {
      elements.status.textContent = "Could not cancel comparison: " + error.message;
    }
  }

  elements.run.addEventListener("click", startComparison);
  elements.workers.addEventListener("change", saveWorkerPreference);
  elements.cancel.addEventListener("click", cancelComparison);
  elements.newSeed.addEventListener("click", function () {
    if (!window.crypto || !window.crypto.getRandomValues) {
      elements.status.textContent = "This browser cannot generate a secure random seed.";
      return;
    }
    const seed = new Uint32Array(1);
    window.crypto.getRandomValues(seed);
    elements.seed.value = String(seed[0]);
    elements.status.textContent = "Generated a new starting seed.";
  });

  populatePlayers();
  const settingsLoad = window.location.protocol === "file:"
    ? Promise.resolve().then(function () {
      workerSettingsAvailable = false;
      elements.workers.max = "8";
      elements.workerNote.textContent = "Open http://127.0.0.1:4173/ to use saved worker settings and comparisons.";
    })
    : loadWorkerSettings();
  Promise.all([Storage.migrateLegacyStorage(), settingsLoad]).then(function (results) {
    const migration = results[0];
    if (window.location.protocol === "file:") {
      elements.status.textContent = migration.imported
        ? "Legacy records were imported. Open http://127.0.0.1:4173/ to run or view comparisons."
        : "Open http://127.0.0.1:4173/ to run comparisons using local SQLite storage.";
      return;
    }
    return loadLatestTournament();
  }).catch(function (error) {
    elements.status.textContent = "Local SQLite storage is unavailable: " + error.message;
  });
})();
