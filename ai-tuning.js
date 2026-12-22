(function () {
  "use strict";

  const Storage = window.PunctStorage;
  const phases = [
    { id: "baseline", name: "Baseline benchmark" },
    { id: "normalization", name: "Normalization and resets" },
    { id: "architecture", name: "Wider and deeper networks" },
    { id: "search", name: "Neural-guided search" },
    { id: "validation", name: "Final validation" }
  ];
  const opponentNames = {
    "connection-heuristic-1": "Balanced heuristic",
    "connection-heuristic-2-defense": "Defensive heuristic",
    "connection-search-1": "Two-ply search",
    "connection-search-2": "Three-ply search",
    "connection-search-3": "Four-ply search"
  };
  const byId = function (id) { return document.getElementById(id); };
  const elements = {
    status: byId("workflow-status"), pill: byId("workflow-pill"), error: byId("workflow-error"),
    progress: byId("overall-progress"), progressValue: byId("overall-value"),
    remaining: byId("overall-remaining"), promotionCount: byId("promotion-count"),
    workers: byId("worker-summary"), start: byId("workflow-start"), pause: byId("workflow-pause"),
    workerPreference: byId("workflow-worker-preference"), workerStatus: byId("workflow-worker-status"),
    saveWorkers: byId("save-workflow-workers"),
    resume: byId("workflow-resume"), restart: byId("workflow-restart"), rollback: byId("workflow-rollback"),
    settings: byId("run-settings"), phaseList: byId("phase-list"), phaseEtas: byId("phase-etas"),
    candidates: byId("candidate-rows"), candidateEmpty: byId("candidate-empty"),
    conclusion: byId("latest-conclusion"), modelStatus: byId("model-status"), modelLabel: byId("model-label"),
    architecture: byId("model-architecture"), parameters: byId("model-parameters"),
    activation: byId("model-activation"), modelPromotion: byId("model-promotion"),
    activeProcesses: byId("active-processes"), candidateEta: byId("candidate-eta"),
    phaseEta: byId("phase-eta"), overallEta: byId("overall-eta"), live: byId("live-label"),
    events: byId("event-log"), processes: byId("process-rows"), processEmpty: byId("process-empty"),
    summaryExport: byId("summary-export"), evidenceExport: byId("evidence-export"),
    modelExport: byId("model-export"), modelEvidence: byId("model-evidence")
  };
  let workflowId = null;
  let pollTimer = null;
  let actionPending = false;
  let generation = 0;

  function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function remaining(milliseconds) {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) return "Unknown";
    if (milliseconds < 60000) return "Under 1 min";
    const minutes = Math.ceil(milliseconds / 60000);
    return minutes < 60 ? "About " + minutes + " min" :
      "About " + Math.floor(minutes / 60) + "h " + (minutes % 60) + "m";
  }

  function percent(value) {
    return Number.isFinite(value) ? (value * 100).toFixed(1) + "%" : "—";
  }

  function phaseStatus(status) {
    return { completed: "COMPLETE", running: "RUNNING", queued: "QUEUED",
      paused: "PAUSED", failed: "FAILED" }[status] || status.toUpperCase();
  }

  function setError(message) {
    elements.error.hidden = !message;
    elements.error.textContent = message || "";
  }

  async function loadWorkerPreference() {
    try {
      const settings = await Storage.request("/settings/worker-count");
      elements.workerPreference.max = String(settings.maxWorkerCount);
      elements.workerPreference.value = String(settings.workerCount);
      elements.workerPreference.disabled = false;
      elements.saveWorkers.disabled = false;
      elements.workerStatus.textContent = "Saved preference: " + settings.workerCount + " workers.";
    } catch (error) {
      elements.workerStatus.textContent = "Worker preference could not be loaded: " + error.message;
    }
  }

  async function saveWorkerPreference() {
    const workerCount = Number(elements.workerPreference.value);
    if (!Number.isInteger(workerCount) || workerCount < 1 ||
        workerCount > Number(elements.workerPreference.max)) {
      elements.workerStatus.textContent = "Choose 1 to " + elements.workerPreference.max + " workers.";
      return;
    }
    elements.saveWorkers.disabled = true;
    try {
      const settings = await Storage.request("/settings/worker-count", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workerCount: workerCount })
      });
      elements.workerPreference.value = String(settings.workerCount);
      elements.workerStatus.textContent = "Saved preference: " + settings.workerCount +
        " workers. Existing runs are unchanged.";
    } catch (error) {
      elements.workerStatus.textContent = "Worker preference could not be saved: " + error.message;
    } finally {
      elements.saveWorkers.disabled = false;
    }
  }

  function renderPhases(items) {
    elements.phaseList.replaceChildren();
    elements.phaseEtas.replaceChildren();
    items.forEach(function (phase, index) {
      const state = phase.status || "queued";
      const progress = Number.isFinite(phase.progress) ? phase.progress : 0;
      const item = node("li", "control-phase control-phase-" + (state === "completed" ? "complete" : state));
      const marker = node("div", "control-phase-marker");
      marker.appendChild(node("span", "", state === "completed" ? "✓" : String(index + 1)));
      const body = node("div", "control-phase-body");
      const heading = node("div", "control-phase-heading");
      heading.append(node("strong", "", phase.name),
        node("span", "", phaseStatus(state) + (phase.totalPairs
          ? " · " + phase.finishedPairs + "/" + phase.totalPairs + " pairs" : "")));
      const bar = document.createElement("progress");
      bar.max = 1;
      bar.value = state === "completed" ? 1 : progress;
      bar.setAttribute("aria-label", phase.name + " progress");
      const detail = phase.conclusion || (state === "running" || state === "paused"
        ? "Phase remaining: " + remaining(phase.estimatedRemainingMs)
        : state === "failed" ? "The workflow failed in this phase." : "Waiting to start.");
      body.append(heading, bar, node("p", "", detail));
      item.append(marker, body);
      elements.phaseList.appendChild(item);

      const chartRow = document.createElement("div");
      const chartBar = document.createElement("i");
      chartBar.style.width = Math.round((state === "completed" ? 1 : progress) * 100) + "%";
      chartRow.append(node("span", "", phase.name), chartBar,
        node("strong", "", state === "completed" ? "Done" : remaining(phase.estimatedRemainingMs)));
      elements.phaseEtas.appendChild(chartRow);
      const change = document.querySelector('.control-change[data-phase="' + phase.id + '"]');
      if (change) {
        change.classList.toggle("control-change-active", state === "running");
        const badge = change.querySelector(".candidate-state");
        badge.className = "candidate-state " + (state === "completed" ? "candidate-state-promoted"
          : state === "running" ? "candidate-state-testing" : "candidate-state-rejected");
        badge.textContent = phaseStatus(state);
      }
    });
  }

  function candidateState(task, workflow) {
    if (workflow.finalist && task.id === workflow.finalist.taskId) {
      if (workflow.promotion && workflow.promotion.rolledBackAt) return "ROLLED BACK";
      if (workflow.promotion && workflow.promotion.status === "promoted") return "PROMOTED";
      return "FINALIST";
    }
    if (task.inFlightPairs) return "RUNNING";
    return task.finishedAt ? "COMPLETE" : "QUEUED";
  }

  function renderCandidates(tasks, workflow) {
    const candidatePhases = ["normalization", "architecture", "search"];
    const candidates = tasks.filter(function (task) { return candidatePhases.includes(task.phase); });
    elements.candidateEmpty.hidden = candidates.length > 0;
    elements.candidates.replaceChildren();
    candidatePhases.forEach(function (phaseId) {
      const group = candidates.filter(function (task) { return task.phase === phaseId; });
      group.sort(function (a, b) {
        const left = a.analysis.challengerScore;
        const right = b.analysis.challengerScore;
        return (right === null ? -1 : right) - (left === null ? -1 : left);
      });
      let rank = 0;
      group.forEach(function (task) {
        const analysis = task.analysis;
        const scored = analysis.challengerScore !== null;
        if (scored) rank += 1;
        const state = candidateState(task, workflow);
        const row = node("tr", state === "PROMOTED" ? "control-candidate-promoted" : "");
        row.appendChild(node("td", "", scored ? String(rank) : "—"));
        const name = node("td");
        name.append(node("strong", "", task.label), node("small", "", phaseId + " · " + task.parameterCount + " parameters"));
        row.appendChild(name);
        const score = node("td");
        score.append(node("strong", "", percent(analysis.challengerScore)),
          node("small", "", scored ? "95%: " + percent(analysis.lowerBound) + "–" + percent(analysis.upperBound) : "No completed pairs"));
        row.appendChild(score);
        const record = node("td", "", task.summary.challengerWins + " / " + task.summary.draws + " / " + task.summary.championWins);
        record.appendChild(node("small", "", analysis.completedPairs + " scored pairs · " + analysis.excludedPairs + " excluded"));
        row.appendChild(record);
        row.appendChild(node("td", "", Number.isFinite(task.summary.medianPlyDurationMs)
          ? task.summary.medianPlyDurationMs.toFixed(1) : "—"));
        const badgeCell = node("td");
        badgeCell.appendChild(node("span", "candidate-state " + (state === "PROMOTED"
          ? "candidate-state-promoted" : state === "RUNNING" || state === "FINALIST"
            ? "candidate-state-testing" : "candidate-state-rejected"), state));
        row.appendChild(badgeCell);
        elements.candidates.appendChild(row);
      });
    });
  }

  function renderProcesses(tasks) {
    elements.processes.replaceChildren();
    elements.processEmpty.hidden = tasks.length > 0;
    tasks.forEach(function (task) {
      const row = document.createElement("tr");
      const values = [task.label, task.finishedPairs + "/" + task.pairs + " pairs",
        String(task.inFlightPairs || 0), task.finishedAt ? "Done" : remaining(task.estimatedRemainingMs),
        percent(task.analysis.challengerScore)];
      values.forEach(function (value) { row.appendChild(node("td", "", value)); });
      elements.processes.appendChild(row);
    });
  }

  function renderEvents(workflow) {
    elements.events.replaceChildren();
    const finished = (workflow.tasks || []).reduce(function (sum, task) { return sum + task.finishedPairs; }, 0);
    const events = [{ at: workflow.updatedAt, text: "Last checkpoint: " + workflow.status +
      " · " + finished + " pairs finished." }]
      .concat((workflow.conclusions || []).slice().reverse())
      .concat([{ at: workflow.startedAt, text: "Workflow started." }]);
    events.forEach(function (event) {
      const item = document.createElement("li");
      const time = node("time", "", new Date(event.at).toLocaleString());
      time.dateTime = event.at;
      item.append(time, document.createTextNode(" " + event.text));
      elements.events.appendChild(item);
    });
  }

  function exportLink(element, workflow, suffix, filename, available) {
    element.hidden = !available;
    if (!available) return;
    element.href = "/api/experiment-workflow/" + encodeURIComponent(workflow.id) + suffix;
    element.download = filename;
  }

  function render(workflow) {
    const items = workflow.phases || [];
    const tasks = workflow.tasks || [];
    const completed = items.filter(function (phase) { return phase.status === "completed"; }).length;
    const current = items.find(function (phase) {
      return ["running", "paused", "failed"].includes(phase.status);
    });
    const fraction = items.length ? (completed + (current ? current.progress : 0)) / items.length : 0;
    const active = tasks.filter(function (task) { return task.inFlightPairs > 0; });
    const promotion = workflow.promotion;
    const promoted = promotion && promotion.status === "promoted" && !promotion.rolledBackAt;
    elements.status.textContent = workflow.status === "failed" ? "Failed: " + workflow.error :
      workflow.status === "pausing" ? "Pausing after in-flight pairs finish" :
        current ? phaseStatus(workflow.status) + ": " + current.name : phaseStatus(workflow.status);
    elements.pill.textContent = workflow.status.toUpperCase();
    elements.pill.classList.toggle("control-running-pill", workflow.status === "running");
    elements.progress.value = fraction;
    elements.progressValue.textContent = Math.round(fraction * 100) + "%";
    elements.remaining.textContent = remaining(workflow.estimatedRemainingMs);
    elements.promotionCount.textContent = promoted ? "1" : "0";
    elements.workers.textContent = (workflow.activeWorkers || 0) + " / " + workflow.workerCount;
    const historical = (!workflow.validationPolicy || !workflow.validationLimitVersion) &&
      ["completed", "restarted"].includes(workflow.status);
    const opponents = workflow.validationOpponents
      ? workflow.validationOpponents.map(function (opponent) { return opponentNames[opponent.playerId] || opponent.playerId; }).join(" and ")
      : "selected from the baseline benchmark";
    elements.settings.textContent = "Run: " + workflow.screeningPairs + " screening pairs, " +
      workflow.finalPairs + " pairs per final opponent, " + workflow.maxPlies + "-ply limit, seed " + workflow.seed +
      " · " + workflow.workerCount + " workers. " + (historical
        ? "This completed run used the previous validation settings."
        : workflow.validationEnginePolicy !== "top-two-50-v1"
          ? "Restart the server to apply the updated validation rules."
          : "Final opponents: " + opponents +
            (!workflow.validationPolicy || !workflow.validationLimitVersion
              ? "; updated rules and the 50-pair limit apply when the run resumes."
              : workflow.previousFinalPairs ? ". Previously saved pairs above 50 are retained." : "."));
    renderPhases(items);
    renderCandidates(tasks, workflow);
    renderProcesses(tasks);
    renderEvents(workflow);
    const last = (workflow.conclusions || []).slice(-1)[0];
    elements.conclusion.textContent = last ? last.text : "No phases have completed yet.";
    const finalist = workflow.finalist;
    elements.modelStatus.textContent = promoted ? "PROMOTED" : finalist ? "EXPLORATORY" : "NO FINALIST";
    elements.modelLabel.textContent = finalist ? finalist.label : "Not selected";
    elements.architecture.textContent = finalist && finalist.architecture ? finalist.architecture.join("–") : "—";
    elements.parameters.textContent = finalist ? String(finalist.parameterCount) : "—";
    elements.activation.textContent = finalist ? "ReLU / linear" : "—";
    elements.modelPromotion.textContent = promotion
      ? (promotion.rolledBackAt ? "Rolled back" : promoted ? "Promoted" : "Not promoted") +
        (Number.isFinite(promotion.score) ? " · " + percent(promotion.score) : "")
      : "Not decided";
    elements.activeProcesses.textContent = String(active.length);
    elements.candidateEta.textContent = active.length === 1 ? remaining(active[0].estimatedRemainingMs)
      : active.length ? "Multiple" : "Unknown";
    elements.phaseEta.textContent = current ? remaining(current.estimatedRemainingMs) : "Unknown";
    elements.overallEta.textContent = remaining(workflow.estimatedRemainingMs);
    elements.live.textContent = workflow.status === "running" || workflow.status === "pausing"
      ? "LIVE · UPDATED " + new Date(workflow.updatedAt).toLocaleTimeString() : workflow.status.toUpperCase();
    exportLink(elements.summaryExport, workflow, "", "punct-summary-" + workflow.id + ".json", true);
    exportLink(elements.evidenceExport, workflow, "/evidence", "punct-evidence-" + workflow.id + ".json", true);
    exportLink(elements.modelExport, workflow, "/candidate-model", "punct-finalist-" + workflow.id + ".json", !!finalist);
    exportLink(elements.modelEvidence, workflow, "/evidence", "punct-evidence-" + workflow.id + ".json", true);
    elements.start.hidden = true;
    elements.pause.hidden = workflow.status !== "running";
    elements.resume.hidden = !["pausing", "paused", "failed"].includes(workflow.status);
    elements.restart.hidden = !["paused", "failed", "completed"].includes(workflow.status);
    elements.rollback.hidden = workflow.status !== "completed" || !promoted;
  }

  function schedule(workflow) {
    window.clearTimeout(pollTimer);
    workflowId = workflow.id;
    render(workflow);
    if (["running", "pausing"].includes(workflow.status)) {
      pollTimer = window.setTimeout(poll, 1500);
    }
  }

  async function poll() {
    if (!workflowId) return;
    const requestGeneration = generation;
    try {
      const workflow = await Storage.request("/experiment-workflow/" + encodeURIComponent(workflowId));
      if (requestGeneration !== generation) return;
      schedule(workflow);
      setError("");
    } catch (error) {
      if (requestGeneration !== generation) return;
      setError("Could not read the tuning plan: " + error.message + " Retrying.");
      pollTimer = window.setTimeout(poll, 5000);
    }
  }

  async function perform(action) {
    if (actionPending) return;
    if (action === "restart" && !window.confirm("Restart from the current model? Existing evidence will be retained.")) return;
    if (action === "rollback" && !window.confirm("Restore the neural player that was active before this plan?")) return;
    actionPending = true;
    generation += 1;
    window.clearTimeout(pollTimer);
    [elements.start, elements.pause, elements.resume, elements.restart, elements.rollback].forEach(function (button) {
      button.disabled = true;
    });
    try {
      const url = action === "start" ? "/experiment-workflow" :
        "/experiment-workflow/" + encodeURIComponent(workflowId) + "/" + action;
      const request = { method: "POST" };
      if (action === "start") {
        request.headers = { "Content-Type": "application/json" };
        request.body = "{}";
      }
      schedule(await Storage.request(url, request));
      setError("");
    } catch (error) {
      setError("Could not " + action + " the tuning plan: " + error.message);
      if (workflowId) pollTimer = window.setTimeout(poll, 1500);
    } finally {
      actionPending = false;
      [elements.start, elements.pause, elements.resume, elements.restart, elements.rollback].forEach(function (button) {
        button.disabled = false;
      });
    }
  }

  elements.start.addEventListener("click", function () { perform("start"); });
  elements.pause.addEventListener("click", function () { perform("pause"); });
  elements.resume.addEventListener("click", function () { perform("resume"); });
  elements.restart.addEventListener("click", function () { perform("restart"); });
  elements.rollback.addEventListener("click", function () { perform("rollback"); });
  elements.saveWorkers.addEventListener("click", saveWorkerPreference);
  loadWorkerPreference();
  renderPhases(phases.map(function (phase) { return Object.assign({ status: "queued" }, phase); }));
  elements.start.disabled = true;
  Storage.request("/experiment-workflow").then(function (response) {
    if (response.workflow) schedule(response.workflow);
  }).catch(function (error) {
    setError("Could not load the tuning plan: " + error.message);
  }).finally(function () {
    elements.start.disabled = false;
  });
})();
