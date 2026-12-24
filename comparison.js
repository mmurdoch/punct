(function () {
  "use strict";

  const Storage = window.PunctStorage;
  const BEST_AI_PLAYER_ID = "connection-neural-normalized-search-4-6-1000";
  const elements = {
    tuningTrials: document.getElementById("tuning-trials"),
    tuningPairs: document.getElementById("tuning-pairs"),
    tuningWorkers: document.getElementById("tuning-workers"),
    tuningSeed: document.getElementById("tuning-seed"),
    tuningRun: document.getElementById("run-tuning"),
    tuningPause: document.getElementById("pause-tuning"),
    tuningResume: document.getElementById("resume-tuning"),
    tuningCancel: document.getElementById("cancel-tuning"),
    tuningProgress: document.getElementById("tuning-progress"),
    tuningStatus: document.getElementById("tuning-status"),
    tuningResults: document.getElementById("tuning-results")
  };
  let tuningRunning = false;
  let activeTuningId = null;
  let displayedTuningId = null;
  let resumableTuningId = null;
  let pausedTuningId = null;
  let tuningStopping = false;
  let tuningControlPending = false;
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

  function setTuningRunning(value) {
    tuningRunning = value;
    updateBusyState();
  }

  function updateBusyState() {
    const busy = tuningRunning;
    elements.tuningRun.disabled = busy || !!pausedTuningId;
    elements.tuningPause.hidden = !busy || !activeTuningId || !!resumableTuningId;
    elements.tuningPause.disabled = tuningStopping || tuningControlPending;
    elements.tuningResume.hidden = !resumableTuningId;
    elements.tuningResume.disabled = busy || tuningControlPending;
    elements.tuningCancel.hidden = !(busy && activeTuningId) && !pausedTuningId;
    elements.tuningCancel.disabled = tuningControlPending || (tuningStopping && !pausedTuningId);
    [
      elements.tuningTrials,
      elements.tuningPairs,
      elements.tuningWorkers,
      elements.tuningSeed
    ].forEach(function (input) {
      input.disabled = busy || !!pausedTuningId;
    });
    elements.tuningProgress.hidden = !tuningRunning;
  }

  function formatPercent(value) {
    return (value * 100).toFixed(1) + "%";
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

  function renderTuningResult(result, progress, tuningActive, tuningPaused) {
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
          ? "Neural model:\n" + JSON.stringify(result.best.model, null, 2)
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
        ? "Best AI was updated with the latest winning tuning baseline. Validate it on fresh seeds before drawing conclusions."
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
    ["Candidate", "Changed parameters", "Games", "Moves", "Wall clock", "Wins", "Draws", "Losses", "Score", "Outcome"]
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
            (unfinished ? (tuningPaused ? " (paused)" : " (unfinished)") : ""),
        null,
        games + (partial ? "/" + candidate.totalGames : ""),
        candidate.moves,
        Number.isFinite(durationMs) ? formatDuration(durationMs) : "—",
        score.wins,
        score.draws,
        score.losses,
        games ? formatPercent(score.value) : "—",
        inProgress
          ? "Testing vs " + baselineName(candidate.baselineCandidateIndex)
          : unfinished
            ? (tuningPaused ? "Paused before all games completed" : "Stopped before all games completed")
            : candidate.promoted ? "New baseline" : "Not promoted"
      ];
      values.forEach(function (value, index) {
        const cell = document.createElement("td");
        if (index === 1) cell.appendChild(parameters);
        else if (index === 3) {
          cell.textContent = String(value) + " total";
          const breakdown = document.createElement("div");
          breakdown.className = "tuning-game-moves";
          candidate.gameMoves.forEach(function (game) {
            const line = document.createElement("a");
            line.textContent = "Pair " + (game.pairIndex + 1) + ", game " + (game.gameIndex + 1) +
              " (candidate " + (game.gameIndex === 0 ? "black" : "white") + "): " +
              game.moves + " · " + (!tuningActive && game.status === "running"
                ? (tuningPaused ? "paused" : "interrupted") : game.status);
            line.className = "tuning-game-link";
            line.href = "index.html?tuning=" + encodeURIComponent(displayedTuningId) +
              "&candidate=" + candidate.index + "&pair=" + game.pairIndex + "&game=" + game.gameIndex;
            line.target = "_blank";
            line.rel = "noopener";
            line.addEventListener("click", function (event) {
              if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
              const viewer = window.open(line.href, "_blank", "popup,width=1200,height=900");
              if (viewer) {
                viewer.opener = null;
                event.preventDefault();
              }
            });
            breakdown.appendChild(line);
            if (game.gameState || game.hasGameState) {
              const copy = document.createElement("button");
              copy.type = "button";
              copy.className = "text-button";
              copy.textContent = "Copy game state";
              const status = document.createElement("small");
              status.setAttribute("role", "status");
              copy.addEventListener("click", async function () {
                try {
                  if (!window.navigator || !window.navigator.clipboard || !window.navigator.clipboard.writeText) {
                    throw new Error("Clipboard access is unavailable.");
                  }
                  let gameState = game.gameState;
                  if (!gameState) {
                    if (!displayedTuningId) throw new Error("The tuning job is unavailable.");
                    const response = await Storage.request("/tuning/" + encodeURIComponent(displayedTuningId) +
                      "/candidates?limit=1&offset=" + candidate.index);
                    const saved = response.candidates[0];
                    const savedGame = saved && saved.index === candidate.index && saved.gameMoves.find(function (entry) {
                      return entry.pairIndex === game.pairIndex && entry.gameIndex === game.gameIndex;
                    });
                    if (!savedGame || !savedGame.gameState) throw new Error("The saved game state is unavailable.");
                    gameState = savedGame.gameState;
                  }
                  await window.navigator.clipboard.writeText(JSON.stringify(gameState, null, 2));
                  status.textContent = "Game state copied.";
                } catch (error) {
                  status.textContent = "Game state could not be copied: " + error.message;
                }
              });
              breakdown.appendChild(copy);
              breakdown.appendChild(status);
            }
          });
          cell.appendChild(breakdown);
        }
        else if (index >= 5 && index <= 7) {
          cell.textContent = String(value);
          const colorBreakdown = document.createElement("small");
          colorBreakdown.className = "tuning-color-breakdown";
          const whiteCount = index === 5
            ? score.winsAsWhite
            : index === 6 ? score.drawsAsWhite : score.lossesAsWhite;
          const blackCount = index === 5
            ? score.winsAsBlack
            : index === 6 ? score.drawsAsBlack : score.lossesAsBlack;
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
    if (job.id) displayedTuningId = job.id;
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
    const finished = ["completed", "cancelled", "failed", "interrupted", "paused"].includes(job.status);
    elements.tuningProgress.max = isContinuous ? 1 : Math.max(1, total);
    elements.tuningProgress.value = isContinuous
      ? candidateFraction
      : Math.min(total, completed + candidateFraction);
    renderTuningResult(job.result, progress, !finished, job.status === "paused");

    if (finished) {
      activeTuningId = null;
      pausedTuningId = job.status === "paused" ? job.id : null;
      if (pausedTuningId) {
        elements.tuningTrials.value = job.options.trials === null ? "" : String(job.options.trials);
        elements.tuningPairs.value = String(job.options.pairs);
        elements.tuningWorkers.value = String(job.options.workerCount);
        elements.tuningSeed.value = String(job.options.seed);
      }
      resumableTuningId = ["interrupted", "paused"].includes(job.status) && job.canResume ? job.id : null;
      tuningStopping = false;
      window.sessionStorage.removeItem("punct.activeTuningId");
      setTuningRunning(false);
      elements.tuningStatus.textContent = job.status === "completed"
        ? job.result && job.result.modelAutoUpdated
          ? "Tuning complete; Best AI was updated with the latest winning tuning baseline."
          : "Tuning complete; no candidate beat the previous Best AI baseline."
        : job.status === "cancelled"
          ? "Tuning finished; completed games and candidates are shown below."
          : job.status === "paused"
            ? job.canResume
              ? "Tuning paused. Resume to continue from saved moves." +
                (job.resumeWarning ? " " + job.resumeWarning : "")
              : "Tuning is paused and cannot be resumed: " + (job.resumeError || "saved state is unavailable.")
          : job.status === "interrupted"
            ? job.canResume
              ? "Tuning was interrupted by a server restart. Resume to continue from saved moves." +
                (job.resumeWarning ? " " + job.resumeWarning : "")
              : "Tuning was interrupted and cannot be resumed: " + (job.resumeError || "saved state is unavailable.")
          : "Tuning failed: " + (job.error || "see the server log.");
      return false;
    }

    tuningStopping = job.status === "pausing" || job.status === "cancelling";
    updateBusyState();
    const candidateText = currentCandidate
      ? " · candidate " + (currentCandidate.index + 1) + " vs baseline " +
        (Number.isInteger(currentCandidate.baselineCandidateIndex)
          ? "candidate " + (currentCandidate.baselineCandidateIndex + 1)
          : "starting model") + ", game " +
        currentCandidate.completedGames + " of " + currentCandidate.totalGames +
        ", " + currentCandidate.moves + " moves" +
        " (" + currentCandidate.score.wins + " wins, " +
        currentCandidate.score.draws + " draws, " +
        currentCandidate.score.losses + " losses)"
      : "";
    elements.tuningStatus.textContent = (job.error ? job.error + " · " : "") + (isContinuous
      ? "Completed " + completed + " candidates"
      : "Completed " + completed + " of " + total + " candidate settings") +
      " · active baseline: " + (Number.isInteger(progress.baselineCandidateIndex)
        ? "candidate " + (progress.baselineCandidateIndex + 1)
        : "starting model") +
      candidateText +
      " · " + job.options.workerCount + " workers" +
      (job.status === "pausing" ? " · pausing…"
        : job.status === "cancelling" ? " · finishing…" : "…");
    return true;
  }

  async function pollTuning() {
    if (!activeTuningId) return;
    try {
      const job = await Storage.request("/tuning/" + encodeURIComponent(activeTuningId));
      if (job.options.playerId !== BEST_AI_PLAYER_ID) throw new Error("This is not a Best AI tuning run.");
      if (showTuning(job)) window.setTimeout(pollTuning, 500);
    } catch (error) {
      elements.tuningStatus.textContent = "Could not read tuning progress: " + error.message;
      activeTuningId = null;
      window.sessionStorage.removeItem("punct.activeTuningId");
      setTuningRunning(false);
    }
  }

  async function loadLatestTuning() {
    setTuningRunning(true);
    try {
      const response = await Storage.request("/tuning?limit=1&playerId=" + encodeURIComponent(BEST_AI_PLAYER_ID));
      if (!response.jobs.length) {
        elements.tuningStatus.textContent = "No saved player tuning results are available yet.";
        setTuningRunning(false);
        return;
      }
      const job = response.jobs[0];
      if (job.options.playerId !== BEST_AI_PLAYER_ID) throw new Error("This is not a Best AI tuning run.");
      activeTuningId = job.id;
      if (showTuning(job)) {
        window.sessionStorage.setItem("punct.activeTuningId", job.id);
        setTuningRunning(true);
        window.setTimeout(pollTuning, 500);
      }
    } catch (error) {
      elements.tuningStatus.textContent = "Player tuning history could not be loaded: " + error.message;
      setTuningRunning(false);
    }
  }

  async function startTuning() {
    if (tuningRunning) return;
    const trialsValue = elements.tuningTrials.value.trim();
    const trials = trialsValue ? Number(trialsValue) : null;
    const pairs = Number(elements.tuningPairs.value);
    const workerCount = Number(elements.tuningWorkers.value);
    const seed = Number(elements.tuningSeed.value);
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
          playerId: BEST_AI_PLAYER_ID,
          trials: trials,
          pairs: pairs,
          workerCount: workerCount,
          seed: seed
        })
      });
      resumableTuningId = null;
      pausedTuningId = null;
      activeTuningId = job.id;
      window.sessionStorage.setItem("punct.activeTuningId", activeTuningId);
      updateBusyState();
      pollTuning();
    } catch (error) {
      elements.tuningStatus.textContent = "Tuning could not start: " + error.message;
      setTuningRunning(false);
    }
  }

  async function resumeTuning() {
    if (tuningRunning || !resumableTuningId) return;
    const id = resumableTuningId;
    setTuningRunning(true);
    elements.tuningStatus.textContent = "Resuming tuning…";
    try {
      const job = await Storage.request("/tuning/" + encodeURIComponent(id) + "/resume", { method: "POST" });
      if (job.options.playerId !== BEST_AI_PLAYER_ID) throw new Error("This is not a Best AI tuning run.");
      elements.tuningTrials.value = job.options.trials === null ? "" : String(job.options.trials);
      elements.tuningPairs.value = String(job.options.pairs);
      elements.tuningWorkers.value = String(job.options.workerCount);
      elements.tuningSeed.value = String(job.options.seed);
      resumableTuningId = null;
      pausedTuningId = null;
      activeTuningId = id;
      window.sessionStorage.setItem("punct.activeTuningId", id);
      updateBusyState();
      pollTuning();
    } catch (error) {
      elements.tuningStatus.textContent = "Tuning could not resume: " + error.message;
      setTuningRunning(false);
    }
  }

  async function pauseTuning() {
    if (!activeTuningId || tuningStopping || tuningControlPending) return;
    const id = activeTuningId;
    tuningControlPending = true;
    updateBusyState();
    elements.tuningStatus.textContent = "Pausing tuning and saving progress…";
    try {
      await Storage.request("/tuning/" + encodeURIComponent(id) + "/pause", { method: "POST" });
      if (activeTuningId === id) tuningStopping = true;
    } catch (error) {
      elements.tuningStatus.textContent = "Could not pause tuning: " + error.message;
    } finally {
      tuningControlPending = false;
      updateBusyState();
    }
  }

  async function finishTuning() {
    const id = activeTuningId || pausedTuningId;
    if (!id || tuningControlPending || tuningStopping) return;
    tuningControlPending = true;
    updateBusyState();
    elements.tuningStatus.textContent =
      "Finishing tuning; current moves will finish first…";
    try {
      await Storage.request("/tuning/" + encodeURIComponent(id), {
        method: "DELETE"
      });
      if (pausedTuningId) {
        showTuning(await Storage.request("/tuning/" + encodeURIComponent(id)));
      } else if (activeTuningId === id) {
        tuningStopping = true;
      }
    } catch (error) {
      elements.tuningStatus.textContent = "Could not finish tuning: " + error.message;
    } finally {
      tuningControlPending = false;
      updateBusyState();
    }
  }

  elements.tuningRun.addEventListener("click", startTuning);
  elements.tuningPause.addEventListener("click", pauseTuning);
  elements.tuningResume.addEventListener("click", resumeTuning);
  elements.tuningCancel.addEventListener("click", finishTuning);
  const savedTuningId = window.sessionStorage.getItem("punct.activeTuningId");
  if (window.location.protocol !== "file:") {
    loadLatestTuning();
  } else if (savedTuningId) {
    activeTuningId = savedTuningId;
    setTuningRunning(true);
    pollTuning();
  }
  Storage.migrateLegacyStorage().catch(function (error) {
    elements.tuningStatus.textContent = "Local SQLite storage is unavailable: " + error.message;
  });
})();
