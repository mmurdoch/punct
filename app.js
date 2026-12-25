(function () {
  "use strict";

  const Game = window.PunctGame;
  const ComputerPlayers = window.PunctComputerPlayers;
  const Storage = window.PunctStorage;
  const liveParams = window.location && window.location.search
    ? new URLSearchParams(window.location.search) : null;
  const liveTuning = liveParams && liveParams.has("tuning") ? {
    id: liveParams.get("tuning"),
    candidate: liveParams.get("candidate"),
    pair: liveParams.get("pair"),
    game: liveParams.get("game")
  } : null;
  const SAVED_FINALIST_ID = "connection-neural-normalized-search-4-6-1000";
  const CURRENT_RECORD_KEY = "punct.standard.current-record.v1";
  const QUESTIONABLE_NOTES = ["Does not move towards a win", "Does not hinder opponent"];
  const SVG_NS = "http://www.w3.org/2000/svg";
  const COLORS = {
    white: { fill: "#eeeae0", strokeDark: "#77786f", punct: "#355848", pattern: "punct-white-stone" },
    black: { fill: "#292e2b", strokeDark: "#090c0a", punct: "#d1a65f", pattern: "punct-black-stone" }
  };
  const PIXELS_PER_STEP = 56;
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
    historyPrevious: document.getElementById("history-previous"),
    historyNext: document.getElementById("history-next"),
    historyPosition: document.getElementById("history-position"),
    historyAnnotation: document.getElementById("history-annotation"),
    historyNoteLabel: document.getElementById("history-note-label"),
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
  let currentRecord = null;
  let storageWarning = "";
  let recordSaveQueue = Promise.resolve();
  let aiTimer = null;
  let thinkingTimer = null;
  let aiPaused = false;
  let cancelSearch = null;
  let searchGeneration = 0;
  let resultDismissed = false;
  let gameStateRandom = null;
  let liveSnapshot = null;
  let liveRecord = null;
  let loadedGame = false;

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

  function orientationIsOnBoard(action, anchor, orientation) {
    const definition = Game.getDefinition(action.pieceId);
    return Game.translateCells(anchor, definition, orientation).every(function (cellKey) {
      return !!Game.BOARD_BY_KEY[cellKey];
    });
  }

  function orientationIsLegal(action, anchor, orientation) {
    return Game.validateAction(state, {
      type: action.type,
      pieceId: action.pieceId,
      anchor: { q: anchor.q, r: anchor.r },
      orientation: orientation
    }, state.turn).valid;
  }

  function nearestLegalOrientation(action, anchor, orientation) {
    const candidates = [
      orientation,
      (orientation + 1) % 6,
      (orientation + 5) % 6,
      (orientation + 2) % 6,
      (orientation + 4) % 6,
      (orientation + 3) % 6
    ];
    return candidates.find(function (candidate) {
      return orientationIsLegal(action, anchor, candidate);
    });
  }

  function nextLegalOrientation(action, direction) {
    if (!action.anchor) return (action.orientation + direction + 6) % 6;
    for (let distance = 1; distance <= 6; distance += 1) {
      const candidate = (action.orientation + direction * distance + 6 * 6) % 6;
      if (candidate !== action.orientation &&
          orientationIsLegal(action, action.anchor, candidate)) {
        return candidate;
      }
    }
    return null;
  }

  function rejectedAnchorMessage(action, anchor) {
    const onBoard = [];
    for (let orientation = 0; orientation < 6; orientation += 1) {
      if (orientationIsOnBoard(action, anchor, orientation)) onBoard.push(orientation);
    }
    if (onBoard.length === 0) {
      return "No orientation keeps all three dots on the board from that space.";
    }
    const validations = onBoard.map(function (orientation) {
      return Game.validateAction(state, {
        type: action.type,
        pieceId: action.pieceId,
        anchor: { q: anchor.q, r: anchor.r },
        orientation: orientation
      }, state.turn);
    });
    if (action.type === "place") {
      if (validations.every(function (validation) {
        return /central hexagon/.test(validation.reason);
      })) {
        return "New pieces cannot be placed in the central hexagon.";
      }
      return "A new piece must occupy only empty spaces. Choose another space.";
    }
    const invalid = validations.find(function (validation) { return !validation.valid; });
    return invalid ? invalid.reason : "That move is not legal.";
  }

  function svgElement(name, attributes) {
    const element = document.createElementNS(SVG_NS, name);
    Object.keys(attributes || {}).forEach(function (key) {
      element.setAttribute(key, attributes[key]);
    });
    return element;
  }

  function pointFor(cellKey) {
    const cell = Game.BOARD_BY_KEY[cellKey] || (function () {
      const coordinates = cellKey.split(",");
      return { q: Number(coordinates[0]), r: Number(coordinates[1]) };
    })();
    return {
      x: (cell.q + cell.r / 2) * PIXELS_PER_STEP,
      y: cell.r * Math.sqrt(3) / 2 * PIXELS_PER_STEP
    };
  }

  function drawCellGrid() {
    const defs = svgElement("defs");
    [
      {
        id: "punct-white-stone",
        base: "#efede4",
        speckles: ["#aaa99f", "#c0bdb1", "#ffffff", "#96978f", "#d7d3c7"]
      },
      {
        id: "punct-black-stone",
        base: "#2b302d",
        speckles: ["#111512", "#4a504b", "#171c19", "#626963", "#080a09"]
      }
    ].forEach(function (stone) {
      const pattern = svgElement("pattern", {
        id: stone.id,
        width: "24",
        height: "24",
        patternUnits: "userSpaceOnUse"
      });
      pattern.appendChild(svgElement("rect", {
        width: "24", height: "24", fill: stone.base
      }));
      const flecks = [
        [3, 4, 1.2], [9, 2, 0.8], [16, 5, 1.1], [21, 3, 0.7],
        [6, 10, 0.9], [13, 8, 0.6], [19, 12, 1.2], [23, 18, 0.8],
        [2, 17, 1.0], [8, 15, 0.7], [12, 21, 1.1], [17, 18, 0.6],
        [21, 23, 1.0], [4, 22, 0.7]
      ];
      flecks.forEach(function (fleck, index) {
        pattern.appendChild(svgElement("circle", {
          cx: fleck[0], cy: fleck[1], r: fleck[2],
          fill: stone.speckles[index % stone.speckles.length],
          opacity: "0.78"
        }));
      });
      defs.appendChild(pattern);
    });
    elements.board.appendChild(defs);

    const zoneVertices = [[2.5, 0], [2.5, -2.5], [0, -2.5], [-2.5, 0], [-2.5, 2.5], [0, 2.5]];
    const zonePath = zoneVertices.map(function (point, index) {
      const x = (point[0] + point[1] / 2) * PIXELS_PER_STEP;
      const y = point[1] * Math.sqrt(3) / 2 * PIXELS_PER_STEP;
      return (index === 0 ? "M " : "L ") + x + " " + y;
    }).join(" ") + " Z";
    elements.board.appendChild(svgElement("path", {
      d: zonePath,
      class: "central-zone",
      "aria-hidden": "true"
    }));

    const links = svgElement("g", { "aria-hidden": "true" });
    const drawn = Object.create(null);
    Game.BOARD.forEach(function (cell) {
      const start = pointFor(cell.key);
      cell.neighbors.forEach(function (neighborKey) {
        const edgeKey = [cell.key, neighborKey].sort().join("|");
        if (drawn[edgeKey]) return;
        drawn[edgeKey] = true;
        const end = pointFor(neighborKey);
        links.appendChild(svgElement("line", {
          x1: start.x, y1: start.y, x2: end.x, y2: end.y,
          stroke: "#5a7861", "stroke-width": "1.15", opacity: "0.78"
        }));
      });
    });
    elements.board.appendChild(links);

    const spaces = svgElement("g", { "aria-hidden": "true" });
    Game.BOARD.forEach(function (cell) {
      const point = pointFor(cell.key);
      const circle = svgElement("circle", {
        cx: point.x, cy: point.y, r: "5.5",
        class: "board-space" + (Game.CENTER[cell.key] ? " center-space" : "")
      });
      spaces.appendChild(circle);
    });
    elements.board.appendChild(spaces);
  }

  function cellsTouch(first, second) {
    const a = Game.BOARD_BY_KEY[first] || parseCellKey(first);
    const b = Game.BOARD_BY_KEY[second] || parseCellKey(second);
    return Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.q + a.r - b.q - b.r)) === 1;
  }

  function parseCellKey(cellKey) {
    const coordinates = cellKey.split(",");
    return { q: Number(coordinates[0]), r: Number(coordinates[1]) };
  }

  function piecePath(points, shape) {
    return "M " + points.map(function (point) {
      return point.x + " " + point.y;
    }).join(" L ") + (shape === "triangle" ? " Z" : "");
  }

  function drawPieceShape(group, cells, shape, punctIndex, palette, outline) {
    const points = cells.map(pointFor);
    const path = piecePath(points, shape);
    const triangle = shape === "triangle";
    const fill = triangle ? "url(#" + palette.pattern + ")" : "none";

    if (outline) {
      group.appendChild(svgElement("path", {
        d: path,
        fill: "none",
        stroke: outline,
        "stroke-width": "45",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        class: "piece-outline"
      }));
    }
    group.appendChild(svgElement("path", {
      d: path,
      fill: fill,
      stroke: palette.strokeDark,
      "stroke-width": "39",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      class: "piece-base"
    }));
    group.appendChild(svgElement("path", {
      d: path,
      fill: fill,
      stroke: "url(#" + palette.pattern + ")",
      "stroke-width": "35",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      class: "piece-surface"
    }));

    const punct = points[punctIndex];
    group.appendChild(svgElement("circle", {
      cx: punct.x, cy: punct.y, r: "4",
      fill: palette.punct,
      stroke: palette.strokeDark,
      "stroke-width": "0.8",
      class: "piece-punct"
    }));
  }

  function animatePiece(group, animation) {
    if (animation && animation.from && animation.to && group.animate &&
        !(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) {
      const from = pointFor(Game.keyOf(animation.from.anchor.q, animation.from.anchor.r));
      const to = pointFor(Game.keyOf(animation.to.anchor.q, animation.to.anchor.r));
      const definition = Game.getDefinition(animation.pieceId);
      // A straight piece with a central PÜNCT is unchanged by a half-turn.
      const period = definition.shape === "straight" && definition.punctIndex === 1 ? 180 : 360;
      let rotation = (animation.from.orientation - animation.to.orientation) * 60;
      while (rotation > period / 2) rotation -= period;
      while (rotation < -period / 2) rotation += period;
      return group.animate([
        { transform: "translate(" + (from.x - to.x) + "px, " + (from.y - to.y) +
            "px) rotate(" + rotation + "deg)", transformOrigin: to.x + "px " + to.y + "px" },
        { transform: "translate(0px, 0px) rotate(0deg)", transformOrigin: to.x + "px " + to.y + "px" }
      ], { duration: 400, easing: "ease-in-out" });
    }
  }

  function drawPiece(piece, faded) {
    const definition = Game.getDefinition(piece.id);
    const group = svgElement("g", {
      "data-piece": piece.id,
      opacity: faded ? "0.22" : "1",
      "aria-hidden": "true",
      class: "physical-piece " + piece.owner + "-piece"
    });
    drawPieceShape(group, piece.cells, definition.shape, definition.punctIndex, COLORS[piece.owner], null);
    elements.board.appendChild(group);
    return group;
  }

  function drawStacks(animation) {
    const position = displayedState();
    let animatedGroup = null;
    Object.keys(position.pieces).map(function (pieceId) {
      return position.pieces[pieceId];
    }).sort(function (a, b) {
      return a.level - b.level;
    }).forEach(function (piece) {
      const group = drawPiece(piece, activeAction && activeAction.type === "move" && activeAction.pieceId === piece.id);
      if (animation && animation.pieceId === piece.id) animatedGroup = group;
    });

    Game.BOARD.forEach(function (cell) {
      const top = Game.getTop(position, cell.key);
      if (!top || top.level === 0) return;
      const point = pointFor(cell.key);
      const label = svgElement("text", {
        x: point.x + 7, y: point.y - 7,
        class: "stack-label",
        fill: top.owner === "white" ? "#4c5149" : "#f4efe4"
      });
      label.textContent = String(top.level + 1);
      elements.board.appendChild(label);
    });

    if (animatedGroup) {
      const effect = animatePiece(animatedGroup, animation);
      const next = animatedGroup.nextSibling;
      if (effect && next) {
        elements.board.appendChild(animatedGroup);
        effect.onfinish = function () {
          if (animatedGroup.parentNode === elements.board && next.parentNode === elements.board) {
            elements.board.insertBefore(animatedGroup, next);
          }
        };
      }
    }
  }

  function drawPreview() {
    if (!activeAction || !activeAction.anchor) return;
    const action = currentAction();
    const validation = Game.validateAction(state, action, state.turn);
    const definition = Game.getDefinition(action.pieceId);
    const cells = Game.translateCells(action.anchor, definition, action.orientation);
    const valid = validation.valid;
    const group = svgElement("g", {
      "aria-hidden": "true",
      class: "piece-preview physical-piece"
    });
    const owner = action.pieceId.charAt(0) === "W" ? "white" : "black";
    const outline = valid ? "#214f35" : "#a64c3c";
    drawPieceShape(group, cells, definition.shape, definition.punctIndex, COLORS[owner], outline);
    elements.board.appendChild(group);
  }

  function drawHistoryHighlight(animation) {
    const piece = displayedState().pieces[highlightedPieceId];
    if (!piece) return;
    const shape = Game.getDefinition(piece.id).shape;
    const path = piecePath(piece.cells.map(pointFor), shape);
    const mask = svgElement("mask", {
      id: "history-highlight-mask", maskUnits: "userSpaceOnUse",
      x: "-500", y: "-500", width: "1000", height: "1000"
    });
    mask.appendChild(svgElement("rect", {
      x: "-500", y: "-500", width: "1000", height: "1000", fill: "white"
    }));
    mask.appendChild(svgElement("path", {
      d: path, fill: shape === "triangle" ? "black" : "none",
      stroke: "black", "stroke-width": "39",
      "stroke-linecap": "round", "stroke-linejoin": "round"
    }));
    const group = svgElement("g", {
      class: "history-highlight",
      "data-highlighted-piece": piece.id,
      "aria-hidden": "true"
    });
    group.appendChild(mask);
    group.appendChild(svgElement("path", {
      class: "history-highlight-outline",
      d: path, fill: shape === "triangle" ? "currentColor" : "none",
      stroke: "currentColor", "stroke-width": "47",
      "stroke-linecap": "round", "stroke-linejoin": "round",
      mask: "url(#history-highlight-mask)"
    }));
    elements.board.appendChild(group);
    if (animation && animation.pieceId === piece.id) animatePiece(group, animation);
  }

  function drawHitTargets() {
    const group = svgElement("g", { class: "hit-targets" });
    Game.BOARD.forEach(function (cell) {
      const point = pointFor(cell.key);
      const hit = svgElement("circle", {
        cx: point.x, cy: point.y, r: "18",
        class: "board-hit",
        "data-cell": cell.key,
        tabindex: "0",
        role: "gridcell",
        "aria-label": "Space " + cell.q + ", " + cell.r
      });
      group.appendChild(hit);
    });
    elements.board.appendChild(group);
  }

  function drawCoordinates() {
    const group = svgElement("g", { class: "board-coordinates", "aria-hidden": "true" });
    const values = Array.from(new Set(Game.BOARD.map(function (cell) { return cell.q; })));
    const edge = Math.max.apply(null, values);
    values.forEach(function (value) {
      const lower = pointFor(Game.keyOf(value, Math.min(edge, edge - value)));
      const qLabel = svgElement("text", {
        x: lower.x + PIXELS_PER_STEP * 0.34,
        y: lower.y + PIXELS_PER_STEP * Math.sqrt(3) / 2 * 0.68,
        "data-axis": "q"
      });
      qLabel.textContent = String(value);
      group.appendChild(qLabel);

      const left = Game.BOARD.filter(function (cell) { return cell.r === value; })
        .reduce(function (first, cell) { return cell.q < first.q ? cell : first; });
      const point = pointFor(left.key);
      const rLabel = svgElement("text", {
        x: point.x - 45, y: point.y, "data-axis": "r"
      });
      rLabel.textContent = String(value);
      group.appendChild(rLabel);
    });
    elements.board.appendChild(group);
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

  function miniPiece(definition, owner) {
    const group = svgElement("svg", {
      viewBox: "-8 -8 42 24",
      class: "mini-piece " + owner + "-mini",
      "aria-hidden": "true"
    });
    const palette = COLORS[owner];
    const defs = svgElement("defs");
    const patternId = "mini-" + owner + "-stone";
    const pattern = svgElement("pattern", {
      id: patternId, width: "8", height: "8", patternUnits: "userSpaceOnUse"
    });
    pattern.appendChild(svgElement("rect", {
      width: "8", height: "8", fill: palette.fill
    }));
    [
      [1, 2, 0.5], [5, 1, 0.35], [7, 5, 0.55],
      [2, 7, 0.4], [5, 6, 0.3]
    ].forEach(function (fleck, index) {
      pattern.appendChild(svgElement("circle", {
        cx: fleck[0], cy: fleck[1], r: fleck[2],
        fill: owner === "white"
          ? ["#a6a79e", "#c8c5ba", "#96988f"][index % 3]
          : ["#111512", "#5b625d", "#171c19"][index % 3],
        opacity: "0.85"
      }));
    });
    defs.appendChild(pattern);
    group.appendChild(defs);
    const cells = Game.offsetsFor(definition, 0);
    const x = function (point) { return point[0] * 8 + point[1] * 4; };
    const y = function (point) { return point[1] * 7; };
    const points = cells.map(function (point) {
      return { x: x(point), y: y(point) };
    });
    const shapePath = piecePath(points, definition.shape);
    const shapeFill = definition.shape === "triangle" ? "url(#" + patternId + ")" : "none";
    group.appendChild(svgElement("path", {
      d: shapePath,
      fill: shapeFill,
      stroke: palette.strokeDark,
      "stroke-width": "11",
      "stroke-linecap": "round",
      "stroke-linejoin": "round"
    }));
    group.appendChild(svgElement("path", {
      d: shapePath,
      fill: shapeFill,
      stroke: "url(#" + patternId + ")",
      "stroke-width": "9",
      "stroke-linecap": "round",
      "stroke-linejoin": "round"
    }));
    const punct = points[definition.punctIndex];
    group.appendChild(svgElement("circle", {
      cx: punct.x, cy: punct.y, r: "1.35",
      fill: palette.punct,
      class: "mini-punct-center"
    }));
    return group;
  }

  function groupInventory(player, includeEmpty) {
    const groups = Object.create(null);
    if (includeEmpty) {
      Game.DEFINITIONS.forEach(function (definition) {
        const type = definition.shape + ":" + definition.punctIndex;
        if (!groups[type]) groups[type] = { definition: definition, ids: [] };
      });
    }
    displayedState().inventory[player].forEach(function (pieceId) {
      const definition = Game.getDefinition(pieceId);
      const type = definition.shape + ":" + definition.punctIndex;
      if (!groups[type]) groups[type] = { definition: definition, ids: [] };
      groups[type].ids.push(pieceId);
    });
    return Object.keys(groups).map(function (key) { return groups[key]; });
  }

  function pieceGroupLabel(definition) {
    if (definition.shape === "straight") {
      return definition.punctIndex === 1
        ? "Straight · PÜNCT middle" : "Straight · PÜNCT end";
    }
    if (definition.shape === "angle") {
      return definition.punctIndex === 1
        ? "Angular · PÜNCT middle"
        : "Angular · PÜNCT " + (definition.punctIndex === 0 ? "end A" : "end B");
    }
    return "Triangular";
  }

  function renderReserve() {
    const position = displayedState();
    const humanTurn = replayPly === null && !isGameOver() && !isComputer(state.turn);
    const groups = groupInventory(position.turn);
    elements.reserveList.replaceChildren();
    groups.forEach(function (group) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "reserve-piece";
      button.disabled = !humanTurn;
      const chosen = activeAction && activeAction.type === "place" &&
        Game.getDefinition(activeAction.pieceId).shape === group.definition.shape &&
        Game.getDefinition(activeAction.pieceId).punctIndex === group.definition.punctIndex;
      if (chosen) button.classList.add("selected");
      button.appendChild(miniPiece(group.definition, position.turn));
      const text = document.createElement("span");
      text.className = "reserve-piece-text";
      const title = document.createElement("strong");
      title.textContent = pieceGroupLabel(group.definition);
      const count = document.createElement("small");
      count.textContent = group.ids.length + " available";
      text.appendChild(title);
      text.appendChild(count);
      button.appendChild(text);
      button.addEventListener("click", function () {
        if (!humanTurn) return;
        activeAction = {
          type: "place",
          pieceId: group.ids[0],
          anchor: null,
          orientation: 0
        };
        updateStatus("Click a board space to place the PÜNCT.");
        render();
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

  function renderReadOnlyReserve(player, list, total) {
    const groups = groupInventory(player, true);
    total.textContent = String(displayedState().inventory[player].length);
    list.replaceChildren();

    groups.forEach(function (group) {
      const item = document.createElement("div");
      item.className = "reserve-piece opponent-reserve-piece";
      item.setAttribute("role", "listitem");
      if (group.ids.length === 0) item.classList.add("empty");
      item.appendChild(miniPiece(group.definition, player));

      const text = document.createElement("span");
      text.className = "reserve-piece-text";
      const title = document.createElement("strong");
      title.textContent = pieceGroupLabel(group.definition);
      const count = document.createElement("small");
      count.textContent = group.ids.length + " remaining";
      text.appendChild(title);
      text.appendChild(count);
      item.appendChild(text);
      list.appendChild(item);
    });
  }

  function renderReserves() {
    if (liveTuning) {
      renderReadOnlyReserve("white", elements.whiteReserveList, elements.whiteReserveCount);
      renderReadOnlyReserve("black", elements.opponentReserveList, elements.opponentReserveCount);
      return;
    }
    renderReserve();
    const opponent = displayedState().turn === "white" ? "black" : "white";
    elements.opponentReservePlayer.textContent = opponent === "white" ? "White" : "Black";
    elements.opponentReserveDot.className = "player-dot " + opponent + "-dot";
    renderReadOnlyReserve(opponent, elements.opponentReserveList, elements.opponentReserveCount);
  }

  function updateStatus(message) {
    if (message) elements.status.textContent = message;
  }

  function renderActionTools() {
    const selected = !!activeAction;
    const humanTurn = !isGameOver() && !isComputer(state.turn);
    elements.pieceTools.hidden = !selected;
    elements.cancel.disabled = !selected || !humanTurn;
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
    elements.rotateLeft.disabled = !humanTurn || nextLegalOrientation(activeAction, -1) === null;
    elements.rotateRight.disabled = !humanTurn || nextLegalOrientation(activeAction, 1) === null;
    if (validation && !validation.valid) updateStatus(validation.reason);
    else if (activeAction.anchor) updateStatus(activeAction.type === "place" ? "Ready to place." : "Ready to move.");
  }

  function renderTurn() {
    const position = displayedState();
    const whiteActive = position.turn === "white" && !position.result;
    const blackActive = position.turn === "black" && !position.result;
    elements.whiteChip.classList.toggle("active", whiteActive);
    elements.blackChip.classList.toggle("active", blackActive);
    const finishedTuning = liveTuning && position.result;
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
    const moveNumber = liveTuning
      ? position.moveCount + (position.result ? 0 : 1)
      : Math.floor(position.moveCount / 2) + 1;
    elements.moveCount.textContent = "Move " + moveNumber;
    elements.aiControl.hidden = gameMode() !== "ai-ai" || isGameOver();
    elements.aiControl.textContent = aiPaused ? "Resume computers" : "Pause computers";
    if (!isGameOver() && isComputer(state.turn)) {
      updateStatus(aiPaused ? "Computer game paused." :
        "Computer is choosing a move. This search can take several minutes.");
    }
    else if (!isGameOver() && !activeAction) updateStatus(label + " (" + playerType + ") — place a piece or move one already in play.");
    if (replayPly !== null) updateStatus("Viewing ply " + replayPly + " of " + history.length +
      ". " + (isGameOver() ? "Live game complete." : "Live: " + label + " to move.") +
      " Select the latest move to return to live play.");
    elements.overlay.hidden = replayPly !== null || !isGameOver() || resultDismissed;
    if (isGameOver()) elements.result.textContent = state.result;
  }

  function actionDescription(action, position) {
    const piece = (position || state).pieces[action.pieceId];
    const definition = piece || Game.getDefinition(action.pieceId);
    const type = definition.shape === "straight" ? "straight" : definition.shape === "angle" ? "angular" : "triangular";
    const article = type === "angular" ? "an" : "a";
    const verb = action.type === "place" ? "placed" : "moved";
    const from = action.type === "move" && piece
      ? " from PÜNCT (" + piece.anchor.q + ", " + piece.anchor.r + ")" : "";
    return verb + " " + article + " " + type + " piece" + from + ": " +
      Game.describePieceLocation(definition, action.anchor, action.orientation);
  }

  function renderHistory() {
    elements.history.replaceChildren();
    elements.historyCount.textContent = String(history.length);
    const ply = replayPly === null ? history.length : replayPly;
    elements.historyPrevious.disabled = ply === 0;
    elements.historyNext.disabled = ply === history.length;
    elements.historyPosition.textContent = replayPly === null ? "Live" : "Ply " + ply + " / " + history.length;
    if (!history.length) {
      const empty = document.createElement("li");
      empty.className = "history-empty";
      empty.textContent = "Moves will appear here.";
      elements.history.appendChild(empty);
      return;
    }
    history.slice().reverse().forEach(function (entry, reverseIndex) {
      const index = history.length - reverseIndex - 1;
      const record = liveTuning ? liveRecord : currentRecord;
      const actionRecord = record && record.actions[index];
      const annotation = actionRecord && actionRecord.annotation;
      const questionable = annotation && annotation.questionable === true;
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
      if (questionable) {
        text.textContent += " — Questionable" +
          (typeof annotation.note === "string" && annotation.note ? ": " + annotation.note : "");
      }
      text.addEventListener("click", function () {
        navigateHistory(history.length - reverseIndex);
      });
      item.appendChild(number);
      item.appendChild(dot);
      item.appendChild(text);
      const mark = document.createElement("button");
      mark.type = "button";
      mark.className = "history-mark";
      mark.disabled = annotationBusy || (liveTuning && !liveAnnotationsLoaded);
      mark.textContent = questionable ? "Edit ?" : "Mark ?";
      mark.setAttribute("aria-label", (questionable ? "Edit questionable mark on" : "Mark questionable") +
        " move " + (index + 1));
      mark.addEventListener("click", function () {
        annotationIndex = index;
        annotationActions = liveTuning
          ? Game.createGameState(history.slice(0, index + 1).map(function (item) { return item.action; })).actions
          : null;
        elements.historyNoteLabel.textContent = "Questionable move " + (index + 1) + " — note (optional)";
        const note = questionable && typeof annotation.note === "string" ? annotation.note : "";
        elements.historyNote.replaceChildren();
        ["", ...QUESTIONABLE_NOTES].forEach(function (value) {
          const option = document.createElement("option");
          option.value = value;
          option.textContent = value || "No note";
          elements.historyNote.appendChild(option);
        });
        if (note && !QUESTIONABLE_NOTES.includes(note)) {
          const option = document.createElement("option");
          option.value = note;
          option.textContent = "Existing note: " + note;
          elements.historyNote.appendChild(option);
        }
        elements.historyNote.value = note;
        elements.historyNoteRemove.hidden = !questionable;
        elements.historyAnnotation.hidden = false;
        elements.historyNote.focus();
      });
      item.appendChild(mark);
      elements.history.appendChild(item);
    });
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
    renderTurn();
    renderReserves();
    renderActionTools();
    renderHistory();
    drawBoard(animation);
  }

  function selectBoardPiece(cellKey) {
    const top = Game.getTop(state, cellKey);
    if (!top || top.owner !== state.turn) {
      updateStatus("Select an uncovered piece of your color, or choose one from reserve.");
      return;
    }
    const piece = state.pieces[top.id];
    if (!Game.pieceIsMovable(state, piece)) {
      updateStatus("That piece is covered and cannot move.");
      return;
    }
    activeAction = {
      type: "move",
      pieceId: piece.id,
      anchor: null,
      orientation: piece.orientation
    };
    updateStatus("Click a destination along a straight line from its PÜNCT.");
    render();
  }

  function handleBoardSpace(cellKey) {
    if (liveTuning || replayPly !== null || isGameOver() || isComputer(state.turn)) return;
    const cell = Game.BOARD_BY_KEY[cellKey];
    if (!activeAction) {
      selectBoardPiece(cellKey);
      return;
    }
    if (activeAction.type === "move" && !Game.alignedMove(
      state.pieces[activeAction.pieceId].anchor,
      cell
    )) {
      updateStatus("The PÜNCT must move in a straight line. Choose another space.");
      return;
    }
    const orientation = nearestLegalOrientation(activeAction, cell, activeAction.orientation);
    if (orientation === undefined) {
      updateStatus(rejectedAnchorMessage(activeAction, cell));
      return;
    }
    activeAction.anchor = { q: cell.q, r: cell.r };
    activeAction.orientation = orientation;
    render();
  }

  function finishAction() {
    if (replayPly !== null) return;
    const action = currentAction();
    if (!action) return;
    const player = state.turn;
    const description = actionDescription(action);
    const actionRecord = makeActionRecord(action, player);
    const result = Game.applyAction(state, action, player);
    if (!result.valid) {
      updateStatus(result.reason);
      render();
      return;
    }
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
      const worker = new Worker("game-search-worker.js");
      let finished = false;
      function finish(error, response) {
        if (finished) return;
        finished = true;
        cancelSearch = null;
        worker.terminate();
        if (error) reject(error);
        else resolve(response);
      }
      cancelSearch = function () {
        searchGeneration += 1;
        finish(null, null);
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
      const description = actionDescription(action);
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
    render();
    scheduleComputerTurn();
  }

  async function copyGameState() {
    const status = liveTuning ? elements.liveGameStateStatus : elements.gameStateStatus;
    try {
      if (!window.navigator || !window.navigator.clipboard || !window.navigator.clipboard.writeText) {
        throw new Error("Clipboard access is unavailable.");
      }
      if (liveTuning && !liveSnapshot) throw new Error("No saved position is available yet.");
      const snapshot = liveTuning
        ? JSON.parse(liveSnapshot)
        : Game.createGameState(currentRecord.actions, gameStateRandom ? gameStateRandom.state : undefined);
      await window.navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2));
      status.textContent = "Game state copied.";
    } catch (error) {
      status.textContent = "Game state could not be copied: " + error.message;
    }
  }

  async function copyFullRecord() {
    const status = liveTuning ? elements.liveGameStateStatus : elements.gameStateStatus;
    try {
      if (!window.navigator || !window.navigator.clipboard || !window.navigator.clipboard.writeText) {
        throw new Error("Clipboard access is unavailable.");
      }
      if (liveTuning && !liveRecord) throw new Error("No saved position is available yet.");
      await window.navigator.clipboard.writeText(JSON.stringify(liveTuning ? liveRecord : currentRecord, null, 2));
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
        const description = actionDescription(action, replay);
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
      id: newRecord.id, status: "in-progress", endedAt: null, outcome: null, winMethod: "unfinished"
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
    const orientation = nextLegalOrientation(activeAction, -1);
    if (orientation === null) return;
    activeAction.orientation = orientation;
    render();
  });
  elements.rotateRight.addEventListener("click", function () {
    if (!activeAction || isComputer(state.turn)) return;
    const orientation = nextLegalOrientation(activeAction, 1);
    if (orientation === null) return;
    activeAction.orientation = orientation;
    render();
  });
  elements.confirm.addEventListener("click", finishAction);
  elements.cancel.addEventListener("click", function () {
    activeAction = null;
    updateStatus("Choose a piece to place or move.");
    render();
  });
  elements.newGame.addEventListener("click", newGame);
  elements.copyGameState.addEventListener("click", copyGameState);
  elements.copyFullRecord.addEventListener("click", copyFullRecord);
  elements.copyLiveFullRecord.addEventListener("click", copyFullRecord);
  elements.copyLiveGameState.addEventListener("click", copyGameState);
  elements.loadGameState.addEventListener("click", loadGameState);
  elements.historyPrevious.addEventListener("click", function () {
    navigateHistory((replayPly === null ? history.length : replayPly) - 1);
  });
  elements.historyNext.addEventListener("click", function () {
    navigateHistory((replayPly === null ? history.length : replayPly) + 1);
  });
  elements.historyNoteSave.addEventListener("click", function () {
    if (annotationIndex === null || annotationBusy) return;
    if (liveTuning) {
      return saveLiveAnnotation({ questionable: true, note: elements.historyNote.value });
    }
    if (!currentRecord || !currentRecord.actions[annotationIndex]) return;
    currentRecord.actions[annotationIndex].annotation = {
      questionable: true,
      note: elements.historyNote.value
    };
    annotationIndex = null;
    elements.historyAnnotation.hidden = true;
    persistRecords();
    renderHistory();
  });
  elements.historyNoteRemove.addEventListener("click", function () {
    if (annotationIndex === null || annotationBusy) return;
    if (liveTuning) return saveLiveAnnotation(null);
    if (!currentRecord || !currentRecord.actions[annotationIndex]) return;
    delete currentRecord.actions[annotationIndex].annotation;
    annotationIndex = null;
    elements.historyAnnotation.hidden = true;
    persistRecords();
    renderHistory();
  });
  elements.historyNoteCancel.addEventListener("click", function () {
    annotationIndex = null;
    elements.historyAnnotation.hidden = true;
  });
  elements.playAgain.addEventListener("click", newGame);
  elements.whitePlayer.addEventListener("change", changePlayers);
  elements.blackPlayer.addEventListener("change", changePlayers);
  elements.aiControl.addEventListener("click", function () {
    aiPaused = !aiPaused;
    searchGeneration += 1;
    if (aiTimer) window.clearTimeout(aiTimer);
    aiTimer = null;
    if (cancelSearch) cancelSearch();
    if (isComputer(state.turn) || isGameOver()) stopThinking();
    render();
    if (!aiPaused && isComputer(state.turn)) scheduleComputerTurn();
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
          const description = actionDescription(action, replay);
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

  if (liveTuning) {
    document.body.classList.add("tuning-live-view");
    elements.liveGameTools.hidden = false;
    elements.whiteReserve.hidden = false;
    elements.opponentReserveTitle.textContent = "Black's reserve";
    elements.opponentReservePlayer.hidden = true;
    elements.opponentReserveDot.className = "player-dot black-dot";
    resultDismissed = true;
    render();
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
  render();
  scheduleComputerTurn();
})();
