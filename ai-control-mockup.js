"use strict";

(function () {
  const progress = document.getElementById("mock-overall-progress");
  const progressValue = document.getElementById("mock-progress-value");
  const workflowStatus = document.getElementById("mock-workflow-status");
  const statusPill = document.getElementById("mock-status-pill");
  const phaseProgress = document.getElementById("mock-phase-progress");
  const phaseState = document.getElementById("mock-phase-state");
  const phaseDetail = document.getElementById("mock-phase-detail");
  const remaining = document.getElementById("mock-remaining");
  const overallEta = document.getElementById("mock-overall-eta");
  const liveLabel = document.getElementById("mock-live-label");
  const eventLog = document.getElementById("mock-event-log");
  let running = true;
  let timer = null;
  let overall = 47;
  let phase = 68;

  function setStatus(label, pill) {
    workflowStatus.textContent = label;
    statusPill.textContent = pill;
  }

  function stopTimer() {
    if (timer) window.clearInterval(timer);
    timer = null;
  }

  function addEvent(text) {
    const item = document.createElement("li");
    const time = document.createElement("time");
    const now = new Date();
    time.textContent = now.toLocaleTimeString("en-GB", { hour12: false });
    item.appendChild(time);
    item.appendChild(document.createTextNode(" " + text));
    eventLog.insertBefore(item, eventLog.firstChild);
  }

  function startTimer() {
    stopTimer();
    timer = window.setInterval(function () {
      if (!running) return;
      phase = Math.min(100, phase + 1);
      overall = Math.min(100, overall + (phase < 100 ? 1 : 0));
      if (phase >= 100) {
        running = false;
        stopTimer();
        setStatus("Architecture phase complete", "READY");
        phaseState.textContent = "COMPLETE · 100%";
        phaseDetail.textContent = "Candidate 10/10 completed · awaiting search configuration";
        addEvent("Architecture phase completed.");
      }
      progress.value = overall;
      progressValue.textContent = overall + "%";
      phaseProgress.value = phase;
      phaseState.textContent = running
        ? "RUNNING · " + phase + "%"
        : "COMPLETE · " + phase + "%";
      const minutesRemaining = Math.max(0, Math.round((100 - overall) * 2.5));
      remaining.textContent = minutesRemaining >= 60
        ? "about " + Math.floor(minutesRemaining / 60) + "h " + (minutesRemaining % 60) + "m"
        : "about " + minutesRemaining + "m";
      overallEta.textContent = remaining.textContent.replace("about ", "");
      liveLabel.textContent = "LIVE · UPDATED NOW";
    }, 1200);
  }

  document.getElementById("mock-start").addEventListener("click", function () {
    running = true;
    setStatus("Running: wide and deep architecture tuning", "RUNNING");
    document.getElementById("mock-resume").hidden = true;
    document.getElementById("mock-pause").hidden = false;
    addEvent("Workflow started.");
    startTimer();
  });

  document.getElementById("mock-pause").addEventListener("click", function () {
    running = false;
    stopTimer();
    setStatus("Paused: wide and deep architecture tuning", "PAUSED");
    document.getElementById("mock-pause").hidden = true;
    document.getElementById("mock-resume").hidden = false;
    liveLabel.textContent = "PAUSED";
    addEvent("Workflow paused.");
  });

  document.getElementById("mock-resume").addEventListener("click", function () {
    running = true;
    setStatus("Running: wide and deep architecture tuning", "RUNNING");
    document.getElementById("mock-pause").hidden = false;
    document.getElementById("mock-resume").hidden = true;
    addEvent("Workflow resumed.");
    startTimer();
  });

  document.getElementById("mock-restart").addEventListener("click", function () {
    stopTimer();
    running = true;
    overall = 0;
    phase = 0;
    progress.value = 0;
    progressValue.textContent = "0%";
    phaseProgress.value = 0;
    phaseState.textContent = "RUNNING · 0%";
    phaseDetail.textContent = "Candidate 1/10 · baseline architecture · 0/40 pairs";
    remaining.textContent = "estimating";
    overallEta.textContent = "estimating";
    setStatus("Restarting: baseline snapshot", "RUNNING");
    document.getElementById("mock-pause").hidden = false;
    document.getElementById("mock-resume").hidden = true;
    addEvent("Workflow restarted from baseline.");
    startTimer();
  });

  startTimer();
})();
