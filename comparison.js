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
    results: document.getElementById("tournament-results"),
    tuningPlayer: document.getElementById("tuning-player"),
    tuningTrials: document.getElementById("tuning-trials"),
    tuningPairs: document.getElementById("tuning-pairs"),
    tuningWorkers: document.getElementById("tuning-workers"),
    tuningSeed: document.getElementById("tuning-seed"),
    tuningRun: document.getElementById("run-tuning"),
    tuningCancel: document.getElementById("cancel-tuning"),
    tuningProgress: document.getElementById("tuning-progress"),
    tuningStatus: document.getElementById("tuning-status"),
    tuningResults: document.getElementById("tuning-results"),
    experimentStart: document.getElementById("experiment-start"),
    experimentPause: document.getElementById("experiment-pause"),
    experimentResume: document.getElementById("experiment-resume"),
    experimentRestart: document.getElementById("experiment-restart"),
    experimentRollback: document.getElementById("experiment-rollback"),
    experimentProgress: document.getElementById("experiment-progress"),
    experimentStatus: document.getElementById("experiment-workflow-status"),
    experimentDetails: document.getElementById("experiment-workflow-details"),
    experimentStatusPill: document.getElementById("experiment-workflow-status-pill"),
    experimentEvidence: document.getElementById("experiment-evidence")
  };
  let running = false;
  let tuningRunning = false;
  let experimentWorkflowId = null;
  let experimentPollTimer = null;
  let workerSettingsAvailable = true;
  let activeTournamentId = null;
  let activeTuningId = null;
  let pollTimer = null;
  let tuningPollTimer = null;
  let tournamentMatchesStickToBottom = true;
  let tuningCandidatesStickToBottom = true;

  function maintainBottomStickiness(list, shouldStickToBottom, previousScrollTop, onScroll) {
    let restoringScrollPosition = true;
    list.addEventListener("scroll", function () {
      if (restoringScrollPosition) return;
      onScroll(list.scrollHeight - list.clientHeight - list.scrollTop <= 1);
    });
    list.scrollTop = shouldStickToBottom ? list.scrollHeight : previousScrollTop;
    window.requestAnimationFrame(function () {
      restoringScrollPosition = false;
    });
  }

  function populatePlayers() {
    Object.keys(Tournament.PLAYERS).forEach(function (playerId) {
      const player = Tournament.PLAYERS[playerId];
      if (player.hidden) return;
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
    updateBusyState();
  }

  function setTuningRunning(value) {
    tuningRunning = value;
    updateBusyState();
  }

  function updateBusyState() {
    const busy = running || tuningRunning;
    elements.run.disabled = busy;
    elements.cancel.hidden = !running;
    elements.tuningRun.disabled = busy;
    elements.tuningCancel.hidden = !tuningRunning || !activeTuningId;
    [
      elements.champion,
      elements.challenger,
      elements.pairs,
      elements.seed,
      elements.workers,
      elements.newSeed,
      elements.tuningPlayer,
      elements.tuningTrials,
      elements.tuningPairs,
      elements.tuningSeed
    ].forEach(function (input) {
      input.disabled = busy;
    });
    elements.progress.hidden = !running;
    elements.tuningProgress.hidden = !tuningRunning;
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
    const previousMatchList = elements.results.querySelector(".tournament-match-list");
    const previousMatchScrollTop = previousMatchList ? previousMatchList.scrollTop : 0;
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
    maintainBottomStickiness(tableWrap, tournamentMatchesStickToBottom, previousMatchScrollTop,
      function (isAtBottom) {
        tournamentMatchesStickToBottom = isAtBottom;
      });
  }

  function formatRemaining(milliseconds) {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) return "unknown";
    if (milliseconds < 60000) return "less than 1 minute";
    const minutes = Math.ceil(milliseconds / 60000);
    if (minutes < 60) return "about " + minutes + " minute" + (minutes === 1 ? "" : "s");
    const hours = Math.floor(minutes / 60);
    const remainingMinutes = minutes % 60;
    return "about " + hours + " hour" + (hours === 1 ? "" : "s") +
      (remainingMinutes ? " " + remainingMinutes + " min" : "");
  }

  function renderExperimentWorkflow(workflow) {
    const phases = workflow.phases || [];
    const tasks = workflow.tasks || [];
    const done = phases.filter(function (phase) { return phase.status === "completed"; }).length;
    const active = phases.find(function (phase) { return phase.status === "running"; });
    const detailWasOpen = !!elements.experimentDetails.querySelector("details[open]");
    elements.experimentProgress.hidden = false;
    elements.experimentProgress.max = phases.length || 1;
    elements.experimentProgress.value = done + (active ? active.progress : 0);
    elements.experimentStatusPill.textContent = workflow.status.toUpperCase();
    elements.experimentStatus.textContent = workflow.status === "failed"
      ? "Experiment failed: " + workflow.error
      : workflow.status === "pausing"
        ? "Pausing after the in-flight color-swapped pairs finish."
        : (active ? active.name + " - phase remaining " + formatRemaining(active.estimatedRemainingMs) + " - " : "") +
          workflow.status + " - overall remaining unknown - " +
          workflow.workerCount + " workers";
    elements.experimentEvidence.hidden = false;
    elements.experimentEvidence.href = "/api/experiment-workflow/" + encodeURIComponent(workflow.id) + "/evidence";
    elements.experimentEvidence.setAttribute("download", "punct-experiment-" + workflow.id + ".json");
    elements.experimentDetails.replaceChildren();
    const settings = document.createElement("p");
    settings.textContent = "Run settings: " + workflow.screeningPairs + " screening pairs, " +
      workflow.finalPairs + " final pairs per opponent, seed " + workflow.seed +
      ", " + workflow.maxPlies + "-ply limit. Estimates are rough and exclude queue wait.";
    elements.experimentDetails.appendChild(settings);
    const list = document.createElement("ol");
    list.className = "experiment-phase-list";
    phases.forEach(function (phase) {
      const item = document.createElement("li");
      item.className = "experiment-phase experiment-phase-" + phase.status;
      const heading = document.createElement("div");
      heading.className = "experiment-phase-heading";
      const name = document.createElement("strong");
      name.textContent = phase.name;
      const status = document.createElement("span");
      status.textContent = phase.status.toUpperCase() + (phase.totalPairs
        ? " - " + phase.finishedPairs + "/" + phase.totalPairs + " pairs" : "");
      heading.append(name, status);
      item.appendChild(heading);
      if (phase.status === "running") {
        const estimate = document.createElement("p");
        estimate.textContent = "Estimated phase remaining: " + formatRemaining(phase.estimatedRemainingMs);
        item.appendChild(estimate);
      }
      if (phase.conclusion) {
        const conclusion = document.createElement("p");
        conclusion.className = "experiment-conclusion";
        conclusion.textContent = phase.conclusion;
        item.appendChild(conclusion);
      }
      list.appendChild(item);
    });
    elements.experimentDetails.appendChild(list);
    if (workflow.finalist) {
      const finalist = document.createElement("p");
      finalist.textContent = "Exploratory finalist: " + workflow.finalist.label +
        " - model " + workflow.finalist.modelHash.slice(0, 12) +
        ". Selection is exploratory.";
      elements.experimentDetails.appendChild(finalist);
    }
    if (workflow.promotion) {
      const promotion = document.createElement("p");
      promotion.textContent = (workflow.promotion.rolledBackAt ? "Promotion rolled back. " :
        workflow.promotion.status === "promoted" ? "Promoted: " : "Not promoted: ") +
        workflow.promotion.reason + (workflow.promotion.score === null || workflow.promotion.score === undefined
          ? "" : " Final score: " + formatPercent(workflow.promotion.score) + ".");
      elements.experimentDetails.appendChild(promotion);
    }
    if (tasks.length) {
      const details = document.createElement("details");
      details.open = detailWasOpen;
      const title = document.createElement("summary");
      title.textContent = "Candidate and opponent results (" + tasks.length + ")";
      details.appendChild(title);
      const wrap = document.createElement("div");
      wrap.className = "tuning-candidate-list";
      const table = document.createElement("table");
      const header = document.createElement("tr");
      ["Experiment", "Parameters", "Pairs", "Wins / draws / losses", "Score and 95% confidence", "Median action time", "ETA"].forEach(function (value) {
        const th = document.createElement("th"); th.textContent = value; header.appendChild(th);
      });
      table.appendChild(header);
      tasks.forEach(function (task) {
        const row = document.createElement("tr");
        const analysis = task.analysis;
        const summary = task.summary;
        const values = [task.label, task.parameterCount, task.finishedPairs + "/" + task.pairs +
          " (" + analysis.excludedPairs + " excluded)",
          summary.challengerWins + " / " + summary.draws + " / " + summary.championWins +
            " (" + summary.interrupted + " unfinished)",
          analysis.challengerScore === null ? "No completed pairs" :
            formatPercent(analysis.challengerScore) + " - " + formatPercent(analysis.lowerBound) +
            " to " + formatPercent(analysis.upperBound) + " (" + analysis.status + ")",
          Number.isFinite(summary.medianPlyDurationMs) ? summary.medianPlyDurationMs.toFixed(1) + " ms" : "unknown",
          task.finishedAt ? "done" : formatRemaining(task.estimatedRemainingMs)];
        values.forEach(function (value) { const td = document.createElement("td"); td.textContent = value; row.appendChild(td); });
        table.appendChild(row);
      });
      wrap.appendChild(table);
      details.appendChild(wrap);
      elements.experimentDetails.appendChild(details);
    }
    const log = document.createElement("div");
    log.className = "experiment-conclusions";
    const title = document.createElement("h3");
    title.textContent = "Conclusions";
    log.appendChild(title);
    (workflow.conclusions || []).forEach(function (conclusion) {
      const entry = document.createElement("p"); entry.textContent = conclusion.text; log.appendChild(entry);
    });
    if (!workflow.conclusions.length) {
      const entry = document.createElement("p"); entry.textContent = "No phases have completed yet."; log.appendChild(entry);
    }
    elements.experimentDetails.appendChild(log);
    elements.experimentStart.hidden = true;
    elements.experimentPause.hidden = workflow.status !== "running";
    elements.experimentResume.hidden = !["paused", "failed"].includes(workflow.status);
    elements.experimentRestart.hidden = !["paused", "failed", "completed"].includes(workflow.status);
    elements.experimentRollback.hidden = workflow.status !== "completed" || !workflow.promotion ||
      workflow.promotion.status !== "promoted" || !!workflow.promotion.rolledBackAt;
  }

  function scheduleExperimentPoll(workflow) {
    window.clearTimeout(experimentPollTimer);
    experimentWorkflowId = workflow.id;
    renderExperimentWorkflow(workflow);
    if (["running", "pausing"].includes(workflow.status)) {
      experimentPollTimer = window.setTimeout(pollExperimentWorkflow, 1500);
    }
  }

  async function pollExperimentWorkflow() {
    if (!experimentWorkflowId) return;
    try {
      scheduleExperimentPoll(await Storage.request("/experiment-workflow/" + encodeURIComponent(experimentWorkflowId)));
    } catch (error) {
      elements.experimentStatus.textContent = "Could not read the tuning plan: " + error.message;
    }
  }

  async function startExperimentWorkflow() {
    elements.experimentStart.disabled = true;
    try {
      const workflow = await Storage.request("/experiment-workflow", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: "{}"
      });
      scheduleExperimentPoll(workflow);
    } catch (error) {
      elements.experimentStatus.textContent = "The tuning plan could not start: " + error.message;
    } finally {
      elements.experimentStart.disabled = false;
    }
  }

  async function experimentAction(action) {
    if (!experimentWorkflowId) return;
    if (action === "restart" && !window.confirm("Restart from the current model? Existing evidence will be retained.")) return;
    if (action === "rollback" && !window.confirm("Restore the neural player that was active before this plan?")) return;
    try {
      const workflow = await Storage.request("/experiment-workflow/" +
        encodeURIComponent(experimentWorkflowId) + "/" + action, { method: "POST" });
      scheduleExperimentPoll(workflow);
    } catch (error) {
      elements.experimentStatus.textContent = "Could not " + action + " the tuning plan: " + error.message;
    }
  }

  async function loadExperimentWorkflow() {
    try {
      const response = await Storage.request("/experiment-workflow");
      if (response.workflow) scheduleExperimentPoll(response.workflow);
    } catch (error) {
      elements.experimentStatus.textContent = "Could not load the tuning plan: " + error.message;
    }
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

  function renderTuningResult(result, progress, tuningActive) {
    const previousCandidateList = elements.tuningResults.querySelector(".tuning-candidate-list");
    const previousCandidateScrollTop = previousCandidateList ? previousCandidateList.scrollTop : 0;
    elements.tuningResults.replaceChildren();
    function baselineName(index) {
      return Number.isInteger(index) ? "candidate " + (index + 1) : "starting model";
    }
    const completedCandidates = result
      ? result.candidates
      : progress && progress.candidates || [];
    const currentCandidate = progress && progress.currentCandidate;
    if (result && !result.candidates.length && !currentCandidate) {
      const empty = document.createElement("p");
      empty.textContent = "No complete candidate finished before tuning stopped.";
      elements.tuningResults.appendChild(empty);
      return;
    }

    if (result) {
      const summary = document.createElement("section");
      summary.className = "comparison-analysis";
      const heading = document.createElement("h3");
      heading.textContent = result.best
        ? "Best candidate · " + formatPercent(result.best.score.value)
        : "No best candidate available";
      summary.appendChild(heading);
      if (result.best) {
        const weights = document.createElement("pre");
        weights.className = "tuning-best-weights";
        weights.textContent = result.best.model
          ? "Neural model (options.model):\n" + JSON.stringify(result.best.model, null, 2)
          : JSON.stringify(result.best.weights, null, 2);
        summary.appendChild(weights);
        const score = document.createElement("p");
        score.textContent = result.best.score.wins + " wins, " +
          result.best.score.draws + " draws, " +
          result.best.score.losses + " losses across " +
          result.best.score.games + " games (" +
          result.best.score.unfinished + " unfinished counted as draws).";
        summary.appendChild(score);
      }
      const note = document.createElement("p");
      note.className = "analysis-method";
      note.textContent = result.modelAutoUpdated
        ? result.modelSourceUpdated
          ? "The best neural model beat the previous best, was activated, and updated the source defaults. " +
            "Validate it on fresh seeds before drawing conclusions."
          : "The best neural model was activated in the database, but the source defaults could not be updated: " +
            (result.sourceUpdateError || "unknown error") + "."
        : "Exploratory score against the baseline settings; not an independent validation. " +
          "No model was automatically changed.";
      summary.appendChild(note);
      elements.tuningResults.appendChild(summary);
    }

    if (!completedCandidates.length && !currentCandidate) return;
    const chartCandidates = completedCandidates.map(function (candidate) {
      return { candidate: candidate, inProgress: false, unfinished: false };
    });
    if (currentCandidate) {
      chartCandidates.push({
        candidate: currentCandidate,
        inProgress: tuningActive,
        unfinished: !tuningActive
      });
    }
    const durationCharts = document.createElement("div");
    durationCharts.className = "tuning-duration-charts";
    const durationChart = renderTuningGameDurationChart(chartCandidates, false);
    if (durationChart) durationCharts.appendChild(durationChart);
    const pooledDurationChart = renderTuningGameDurationChart(
      chartCandidates,
      true,
      tuningActive
    );
    if (pooledDurationChart) durationCharts.appendChild(pooledDurationChart);
    if (durationCharts.childElementCount) elements.tuningResults.appendChild(durationCharts);

    const table = document.createElement("table");
    const header = document.createElement("tr");
    ["Candidate", "Changed parameters", "Games", "Wall clock", "Wins", "Draws", "Losses", "Score", "Outcome"]
      .forEach(function (label) {
        const cell = document.createElement("th");
        cell.textContent = label;
        header.appendChild(cell);
      });
    table.appendChild(header);

    function addCandidateRow(candidate, inProgress, unfinished) {
      const row = document.createElement("tr");
      if (inProgress) row.className = "tuning-candidate-in-progress";
      const parameters = document.createElement("div");
      if (candidate.changedParameters && candidate.changedParameters.length) {
        const list = document.createElement("ul");
        candidate.changedParameters.forEach(function (parameter) {
          const item = document.createElement("li");
          item.textContent = parameter.name + ": " +
            Number(parameter.before).toPrecision(5) + " → " +
            Number(parameter.after).toPrecision(5);
          list.appendChild(item);
        });
        parameters.appendChild(list);
      } else {
        parameters.textContent = "Unchanged baseline";
      }
      const score = candidate.score;
      const partial = inProgress || unfinished;
      const games = partial ? candidate.completedGames : score.games;
      const durationMs = inProgress && Number.isFinite(candidate.startedAt)
        ? Math.max(0, Date.now() - candidate.startedAt)
        : candidate.durationMs;
      const values = [
        inProgress
          ? "Candidate " + (candidate.index + 1) + " (running)"
          : "Candidate " + (candidate.index + 1) +
            (unfinished ? " (unfinished)" : ""),
        null,
        games + (partial ? "/" + candidate.totalGames : ""),
        Number.isFinite(durationMs) ? formatDuration(durationMs) : "—",
        score.wins,
        score.draws,
        score.losses,
        games ? formatPercent(score.value) : "—",
        inProgress
          ? "Testing vs " + baselineName(candidate.baselineCandidateIndex)
          : unfinished
            ? "Stopped before all games completed"
            : candidate.promoted ? "New baseline" : "Not promoted"
      ];
      values.forEach(function (value, index) {
        const cell = document.createElement("td");
        if (index === 1) cell.appendChild(parameters);
        else if (index >= 4 && index <= 6) {
          cell.textContent = String(value);
          const colorBreakdown = document.createElement("small");
          colorBreakdown.className = "tuning-color-breakdown";
          const whiteCount = index === 4
            ? score.winsAsWhite
            : index === 5 ? score.drawsAsWhite : score.lossesAsWhite;
          const blackCount = index === 4
            ? score.winsAsBlack
            : index === 5 ? score.drawsAsBlack : score.lossesAsBlack;
          colorBreakdown.textContent = "White: " + (whiteCount || 0) +
            " · Black: " + (blackCount || 0);
          cell.appendChild(colorBreakdown);
        } else cell.textContent = String(value);
        row.appendChild(cell);
      });
      table.appendChild(row);
    }

    completedCandidates.forEach(function (candidate) {
      addCandidateRow(candidate, false, false);
    });
    if (currentCandidate) {
      addCandidateRow(currentCandidate, tuningActive, !tuningActive);
    }
    const candidateList = document.createElement("div");
    candidateList.className = "tuning-candidate-list";
    candidateList.appendChild(table);
    elements.tuningResults.appendChild(candidateList);
    maintainBottomStickiness(candidateList, tuningCandidatesStickToBottom, previousCandidateScrollTop,
      function (isAtBottom) {
        tuningCandidatesStickToBottom = isAtBottom;
      });
  }

  function renderTuningGameDurationChart(candidates, pooled, tuningActive) {
    const promotedCandidateIndex = candidates.reduce(function (latestIndex, entry) {
      return entry.candidate.promoted ? entry.candidate.index : latestIndex;
    }, null);
    let groups = candidates.map(function (entry) {
      const candidate = entry.candidate;
      const liveElapsedMs = entry.inProgress &&
          candidate.completedGames < candidate.totalGames &&
          (Number.isFinite(candidate.currentGameStartedAt) ||
            Number.isFinite(candidate.currentGameElapsedMs))
        ? Number.isFinite(candidate.currentGameStartedAt)
          ? Math.max(0, Date.now() - candidate.currentGameStartedAt)
          : candidate.currentGameElapsedMs
        : null;
      return {
        index: candidate.index,
        inProgress: entry.inProgress,
        unfinished: entry.unfinished,
        promoted: !pooled && candidate.index === promotedCandidateIndex,
        liveElapsedMs: liveElapsedMs,
        durations: Array.isArray(candidate.gameDurationsMs)
          ? candidate.gameDurationsMs.filter(function (duration) {
            return Number.isFinite(duration) && duration >= 0;
          }).sort(function (first, second) {
            return first - second;
          })
          : []
      };
    }).filter(function (candidate) {
      return candidate.durations.length > 0 || Number.isFinite(candidate.liveElapsedMs);
    });
    if (pooled) {
      const allDurations = groups.reduce(function (all, group) {
        return all.concat(group.durations);
      }, []).sort(function (first, second) {
        return first - second;
      });
      const liveElapsedMs = groups.reduce(function (maximum, group) {
        return Number.isFinite(group.liveElapsedMs)
          ? Math.max(maximum, group.liveElapsedMs)
          : maximum;
      }, null);
      groups = allDurations.length
        ? [{
          label: "All candidates",
          durations: allDurations,
          liveElapsedMs: Number.isFinite(liveElapsedMs) ? liveElapsedMs : null
        }]
        : Number.isFinite(liveElapsedMs)
          ? [{
            label: "All candidates",
            durations: [],
            liveElapsedMs: liveElapsedMs
          }]
        : [];
    }
    if (!groups.length) {
      if (!pooled || !tuningActive) return null;
      const emptyFigure = document.createElement("figure");
      emptyFigure.className = "tuning-game-duration";
      const emptyHeading = document.createElement("h3");
      emptyHeading.textContent = "Pooled game wall-clock times";
      emptyFigure.appendChild(emptyHeading);
      const waiting = document.createElement("p");
      waiting.textContent = "The pooled chart will populate as game times are recorded.";
      emptyFigure.appendChild(waiting);
      return emptyFigure;
    }

    const svgNamespace = "http://www.w3.org/2000/svg";
    const width = 760;
    const left = 132;
    const right = 22;
    const top = 32;
    const rowHeight = 30;
    const axisHeight = 32;
    const plotWidth = width - left - right;
    const chartValues = groups.reduce(function (all, group) {
      all.push.apply(all, group.durations);
      if (Number.isFinite(group.liveElapsedMs)) all.push(group.liveElapsedMs);
      return all;
    }, []);
    const maximum = chartValues.length
      ? Math.max.apply(null, chartValues)
      : 0;
    const axisMaximum = maximum > 0 ? maximum : 1;
    const height = top + groups.length * rowHeight + axisHeight;

    function element(name, attributes, text) {
      const node = document.createElementNS(svgNamespace, name);
      Object.keys(attributes).forEach(function (key) {
        node.setAttribute(key, attributes[key]);
      });
      if (text !== undefined) node.textContent = text;
      return node;
    }

    function quantile(sortedValues, fraction) {
      const position = (sortedValues.length - 1) * fraction;
      const lower = Math.floor(position);
      const upper = Math.ceil(position);
      return sortedValues[lower] +
        (sortedValues[upper] - sortedValues[lower]) * (position - lower);
    }

    function x(durationMs) {
      return left + durationMs / axisMaximum * plotWidth;
    }

    const figure = document.createElement("figure");
    figure.className = "tuning-game-duration";
    const heading = document.createElement("h3");
    heading.textContent = pooled
      ? "Pooled game wall-clock times"
      : "Game wall-clock times by candidate";
    figure.appendChild(heading);
    const titleId = pooled
      ? "tuning-pooled-duration-title"
      : "tuning-duration-title";
    const descriptionId = pooled
      ? "tuning-pooled-duration-description"
      : "tuning-duration-description";
    const svg = element("svg", {
      class: "tuning-duration-chart",
      viewBox: "0 0 " + width + " " + height,
      role: "img",
      "aria-labelledby": titleId + " " + descriptionId
    });
    svg.appendChild(element("title", { id: titleId }, pooled
      ? "Pooled game wall-clock times across candidates"
      : "Game wall-clock times by candidate"));
    svg.appendChild(element("desc", { id: descriptionId }, pooled
      ? "A box-and-whisker plot combining game durations in seconds from all candidates. The box shows the middle half of game times, the center line shows the median, and whiskers show the full range."
      : "Horizontal box-and-whisker plots of game durations in seconds. Boxes show the middle half of game times, center lines show medians, and whiskers show the full range."));

    const axisY = top + groups.length * rowHeight;
    for (let tick = 0; tick <= 4; tick += 1) {
      const value = axisMaximum * tick / 4;
      const tickX = x(value);
      svg.appendChild(element("line", {
        x1: tickX,
        y1: top,
        x2: tickX,
        y2: axisY,
        class: "tuning-duration-grid"
      }));
      svg.appendChild(element("text", {
        x: tickX,
        y: axisY + 16,
        "text-anchor": "middle",
        class: "tuning-duration-tick"
      }, (value / 1000).toFixed(1) + "s"));
    }

    groups.forEach(function (group, index) {
      const values = group.durations;
      const centerY = top + index * rowHeight + rowHeight / 2;
      const label = group.label || ("Candidate " + (group.index + 1) +
        (group.inProgress ? " (running)" : group.unfinished ? " (unfinished)" : ""));
      svg.appendChild(element("text", {
        x: 8,
        y: centerY + 4,
        class: "tuning-duration-label" + (group.promoted ? " tuning-duration-promoted-label" : "")
      }, label));
      if (values.length) {
        const minimum = values[0];
        const firstQuartile = quantile(values, 0.25);
        const median = quantile(values, 0.5);
        const thirdQuartile = quantile(values, 0.75);
        const maximumValue = values[values.length - 1];
        svg.appendChild(element("line", {
          x1: x(minimum),
          y1: centerY,
          x2: x(maximumValue),
          y2: centerY,
          class: "tuning-duration-whisker" + (group.promoted ? " tuning-duration-promoted" : "")
        }));
        svg.appendChild(element("line", {
          x1: x(minimum),
          y1: centerY - 5,
          x2: x(minimum),
          y2: centerY + 5,
          class: "tuning-duration-whisker" + (group.promoted ? " tuning-duration-promoted" : "")
        }));
        svg.appendChild(element("line", {
          x1: x(maximumValue),
          y1: centerY - 5,
          x2: x(maximumValue),
          y2: centerY + 5,
          class: "tuning-duration-whisker" + (group.promoted ? " tuning-duration-promoted" : "")
        }));
        svg.appendChild(element("rect", {
          x: x(firstQuartile),
          y: centerY - 7,
          width: Math.max(1, x(thirdQuartile) - x(firstQuartile)),
          height: 14,
          class: "tuning-duration-box" + (group.promoted ? " tuning-duration-promoted" : "")
        }));
        svg.appendChild(element("line", {
          x1: x(median),
          y1: centerY - 7,
          x2: x(median),
          y2: centerY + 7,
          class: "tuning-duration-median" + (group.promoted ? " tuning-duration-promoted" : "")
        }));
      }
      if (Number.isFinite(group.liveElapsedMs)) {
        const dot = element("circle", {
          cx: x(group.liveElapsedMs),
          cy: centerY,
          r: 3.5,
          class: "tuning-duration-current-game" + (group.promoted ? " tuning-duration-promoted" : "")
        });
        dot.appendChild(element("title", {},
          "Current game elapsed: " + formatDuration(group.liveElapsedMs)));
        svg.appendChild(dot);
      }
    });

    svg.appendChild(element("text", {
      x: left + plotWidth / 2,
      y: height - 2,
      "text-anchor": "middle",
      class: "tuning-duration-axis-label"
    }, "Wall-clock time per game"));
    figure.appendChild(svg);
    const caption = document.createElement("figcaption");
    caption.textContent = pooled
      ? (tuningActive
        ? "Combines completed game times recorded so far across candidates; boxes show the middle 50%, center lines the median, and whiskers the range."
        : "Combines completed game times from all candidates; boxes show the middle 50%, center lines the median, and whiskers the range.")
      : "Boxes show the middle 50% of game times; center lines show the median and whiskers show the range.";
    figure.appendChild(caption);
    return figure;
  }

  function showTuning(job) {
    const progress = job.progress || {};
    const total = progress.totalTrials === undefined
      ? job.options.trials
      : progress.totalTrials;
    const completed = progress.completedTrials || 0;
    const currentCandidate = progress.currentCandidate;
    const candidateFraction = currentCandidate && currentCandidate.totalGames
      ? currentCandidate.completedGames / currentCandidate.totalGames
      : 0;
    const isContinuous = total === null;
    elements.tuningProgress.max = isContinuous ? 1 : Math.max(1, total);
    elements.tuningProgress.value = isContinuous
      ? candidateFraction
      : Math.min(total, completed + candidateFraction);
    renderTuningResult(job.result, progress,
      !["completed", "cancelled", "failed"].includes(job.status));

    if (["completed", "cancelled", "failed"].includes(job.status)) {
      activeTuningId = null;
      window.sessionStorage.removeItem("punct.activeTuningId");
      setTuningRunning(false);
      elements.tuningStatus.textContent = job.status === "completed"
        ? job.result && job.result.modelAutoUpdated
          ? job.result.modelSourceUpdated
            ? "Tuning complete; the improved neural model was saved, activated, and written to source defaults."
            : "Tuning complete; the improved model is active in the database, but its source update failed: " +
              (job.result.sourceUpdateError || "unknown error")
          : job.options.playerId === "connection-neural-1"
            ? "Tuning complete; no candidate beat the previous best neural model, so it remains unchanged."
            : "Tuning complete; review the candidate settings below."
        : job.status === "cancelled"
          ? "Tuning finished; completed games and candidates are shown below."
          : "Tuning failed: " + (job.error || "see the server log.");
      return false;
    }

    const candidateText = currentCandidate
      ? " · candidate " + (currentCandidate.index + 1) + " vs baseline " +
        (Number.isInteger(currentCandidate.baselineCandidateIndex)
          ? "candidate " + (currentCandidate.baselineCandidateIndex + 1)
          : "starting model") + ", game " +
        currentCandidate.completedGames + " of " + currentCandidate.totalGames +
        " (" + currentCandidate.score.wins + " wins, " +
        currentCandidate.score.draws + " draws, " +
        currentCandidate.score.losses + " losses)"
      : "";
    elements.tuningStatus.textContent = (isContinuous
      ? "Completed " + completed + " candidates"
      : "Completed " + completed + " of " + total + " candidate settings") +
      " · active baseline: " + (Number.isInteger(progress.baselineCandidateIndex)
        ? "candidate " + (progress.baselineCandidateIndex + 1)
        : "starting model") +
      candidateText +
      " · " + job.options.workerCount + " workers" +
      (job.status === "cancelling" ? " · cancelling…" : "…");
    return true;
  }

  async function pollTuning() {
    if (!activeTuningId) return;
    try {
      const job = await Storage.request("/tuning/" + encodeURIComponent(activeTuningId));
      if (showTuning(job)) tuningPollTimer = window.setTimeout(pollTuning, 500);
    } catch (error) {
      elements.tuningStatus.textContent = "Could not read tuning progress: " + error.message;
      activeTuningId = null;
      window.sessionStorage.removeItem("punct.activeTuningId");
      setTuningRunning(false);
    }
  }

  async function startTuning() {
    if (running || tuningRunning) return;
    const isNeural = elements.tuningPlayer.value === "connection-neural-1";
    const trialsValue = elements.tuningTrials.value.trim();
    const trials = trialsValue ? Number(trialsValue) : null;
    const pairs = Number(elements.tuningPairs.value);
    const workerCount = Number(elements.tuningWorkers.value);
    const seed = Number(elements.tuningSeed.value);
    if (trials === null && !isNeural) {
      elements.tuningStatus.textContent =
        "Enter 1 to 100 candidate settings for heuristic tuning.";
      return;
    }
    if (trials !== null && (!Number.isInteger(trials) || trials < 1 || trials > 100)) {
      elements.tuningStatus.textContent = "Choose 1 to 100 candidate settings.";
      return;
    }
    if (!Number.isInteger(pairs) || pairs < 1 || pairs > 50) {
      elements.tuningStatus.textContent = "Choose 1 to 50 color-swapped pairs per candidate.";
      return;
    }
    if (!Number.isInteger(workerCount) || workerCount < 1 || workerCount > 50) {
      elements.tuningStatus.textContent = "Choose 1 to 50 parallel workers.";
      return;
    }
    if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) {
      elements.tuningStatus.textContent = "Choose a seed from 0 to 4294967295.";
      return;
    }

    setTuningRunning(true);
    tuningCandidatesStickToBottom = true;
    elements.tuningStatus.textContent = "Starting tuning…";
    elements.tuningResults.replaceChildren();
    try {
      const job = await Storage.request("/tuning", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          playerId: elements.tuningPlayer.value,
          trials: trials,
          pairs: pairs,
          workerCount: workerCount,
          seed: seed
        })
      });
      activeTuningId = job.id;
      window.sessionStorage.setItem("punct.activeTuningId", activeTuningId);
      updateBusyState();
      pollTuning();
    } catch (error) {
      elements.tuningStatus.textContent = "Tuning could not start: " + error.message;
      setTuningRunning(false);
    }
  }

  async function finishTuning() {
    if (!activeTuningId) return;
    elements.tuningStatus.textContent =
      "Finishing tuning; current games will finish first…";
    try {
      await Storage.request("/tuning/" + encodeURIComponent(activeTuningId), {
        method: "DELETE"
      });
    } catch (error) {
      elements.tuningStatus.textContent = "Could not finish tuning: " + error.message;
    }
  }

  async function startComparison() {
    if (running || tuningRunning) return;
    if (!await saveWorkerPreference()) return;
    setRunning(true);
    tournamentMatchesStickToBottom = true;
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
  elements.tuningRun.addEventListener("click", startTuning);
  elements.tuningCancel.addEventListener("click", finishTuning);
  elements.experimentStart.addEventListener("click", startExperimentWorkflow);
  elements.experimentPause.addEventListener("click", function () {
    experimentAction("pause");
  });
  elements.experimentResume.addEventListener("click", function () {
    experimentAction("resume");
  });
  elements.experimentRestart.addEventListener("click", function () {
    experimentAction("restart");
  });
  elements.experimentRollback.addEventListener("click", function () {
    experimentAction("rollback");
  });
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
  loadExperimentWorkflow();
  const savedTuningId = window.sessionStorage.getItem("punct.activeTuningId");
  if (savedTuningId) {
    activeTuningId = savedTuningId;
    setTuningRunning(true);
    pollTuning();
  }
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
