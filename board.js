(function (root) {
  "use strict";

  const Game = root.PunctGame;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const COLORS = {
    white: { fill: "#eeeae0", strokeDark: "#77786f", punct: "#355848", pattern: "punct-white-stone" },
    black: { fill: "#292e2b", strokeDark: "#090c0a", punct: "#d1a65f", pattern: "punct-black-stone" }
  };
  const PIXELS_PER_STEP = 56;

  function ownerOf(pieceId) {
    return pieceId.charAt(0) === "W" ? "white" : "black";
  }

  function orientationIsOnBoard(action, anchor, orientation) {
    const definition = Game.getDefinition(action.pieceId);
    return Game.translateCells(anchor, definition, orientation).every(function (cellKey) {
      return !!Game.BOARD_BY_KEY[cellKey];
    });
  }

  function orientationIsLegal(state, action, anchor, orientation) {
    return Game.validateAction(state, {
      type: action.type,
      pieceId: action.pieceId,
      anchor: { q: anchor.q, r: anchor.r },
      orientation: orientation
    }, state.turn).valid;
  }

  function nearestLegalOrientation(state, action, anchor, orientation) {
    const candidates = [
      orientation,
      (orientation + 1) % 6,
      (orientation + 5) % 6,
      (orientation + 2) % 6,
      (orientation + 4) % 6,
      (orientation + 3) % 6
    ];
    return candidates.find(function (candidate) {
      return orientationIsLegal(state, action, anchor, candidate);
    });
  }

  function nextLegalOrientation(state, action, direction) {
    if (!action.anchor) return (action.orientation + direction + 6) % 6;
    for (let distance = 1; distance <= 6; distance += 1) {
      const candidate = (action.orientation + direction * distance + 6 * 6) % 6;
      if (candidate !== action.orientation &&
          orientationIsLegal(state, action, action.anchor, candidate)) {
        return candidate;
      }
    }
    return null;
  }

  function rejectedAnchorMessage(state, action, anchor) {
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

  // Returns { action } when a piece can be picked up from the space, or { message } explaining why not.
  function selectPiece(state, cellKey) {
    const top = Game.getTop(state, cellKey);
    if (!top || top.owner !== state.turn) {
      return { message: "Select an uncovered piece of your color, or choose one from reserve." };
    }
    const piece = state.pieces[top.id];
    if (!Game.pieceIsMovable(state, piece)) {
      return { message: "That piece is covered and cannot move." };
    }
    return { action: { type: "move", pieceId: piece.id, anchor: null, orientation: piece.orientation } };
  }

  // Returns { action } with a legal orientation at the space, or { message } explaining why it is rejected.
  function positionAction(state, action, cellKey) {
    const cell = Game.BOARD_BY_KEY[cellKey];
    if (action.type === "move" && !Game.alignedMove(state.pieces[action.pieceId].anchor, cell)) {
      return { message: "The PÜNCT must move in a straight line. Choose another space." };
    }
    const orientation = nearestLegalOrientation(state, action, cell, action.orientation);
    if (orientation === undefined) return { message: rejectedAnchorMessage(state, action, cell) };
    return { action: Object.assign({}, action, {
      anchor: { q: cell.q, r: cell.r }, orientation: orientation
    }) };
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
      x: cell.r * Math.sqrt(3) / 2 * PIXELS_PER_STEP,
      y: -(cell.q + cell.r / 2) * PIXELS_PER_STEP
    };
  }

  const FRAME_INNER = 7.45 * PIXELS_PER_STEP;
  const FRAME_OUTER = 8.35 * PIXELS_PER_STEP;
  const FRAME_NORMALS = [0, 1, 2].map(function (index) {
    const angle = index * Math.PI / 3;
    return [Math.cos(angle), Math.sin(angle)];
  });

  function frameHexPath(apothem) {
    const radius = apothem / (Math.sqrt(3) / 2);
    return [0, 1, 2, 3, 4, 5].map(function (index) {
      const angle = Math.PI / 2 + index * Math.PI / 3;
      return (index === 0 ? "M " : "L ") + radius * Math.cos(angle) + " " + radius * Math.sin(angle);
    }).join(" ") + " Z";
  }

  function frameExit(point, direction, apothem) {
    let distance = Infinity;
    FRAME_NORMALS.forEach(function (normal) {
      [1, -1].forEach(function (sign) {
        const along = sign * (normal[0] * direction.x + normal[1] * direction.y);
        if (along <= 1e-9) return;
        const reach = (apothem - sign * (normal[0] * point.x + normal[1] * point.y)) / along;
        if (reach < distance) distance = reach;
      });
    });
    return { x: point.x + direction.x * distance, y: point.y + direction.y * distance };
  }

  // Each board line extended outwards through both ends; "backward" is towards the first cell.
  function frameLines() {
    const families = [
      { step: [1, 0], group: function (cell) { return cell.r; }, order: function (cell) { return cell.q; } },
      { step: [0, 1], group: function (cell) { return cell.q; }, order: function (cell) { return cell.r; } },
      { step: [-1, 1], group: function (cell) { return cell.q + cell.r; }, order: function (cell) { return cell.r; } }
    ];
    return families.map(function (family) {
      const groups = new Map();
      Game.BOARD.forEach(function (cell) {
        const key = family.group(cell);
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(cell);
      });
      const origin = pointFor("0,0");
      const next = pointFor(family.step[0] + "," + family.step[1]);
      const direction = { x: next.x - origin.x, y: next.y - origin.y };
      return Array.from(groups.keys()).sort(function (a, b) { return a - b; }).map(function (key) {
        const cells = groups.get(key).sort(function (a, b) { return family.order(a) - family.order(b); });
        return {
          key: key,
          first: pointFor(cells[0].key),
          last: pointFor(cells[cells.length - 1].key),
          forward: direction,
          backward: { x: -direction.x, y: -direction.y }
        };
      });
    });
  }

  function drawFrame(board) {
    board.appendChild(svgElement("path", {
      d: frameHexPath(FRAME_OUTER) + " " + frameHexPath(FRAME_INNER),
      "fill-rule": "evenodd",
      class: "board-frame",
      "aria-hidden": "true"
    }));
    const extensions = svgElement("g", { "aria-hidden": "true" });
    frameLines().forEach(function (lines) {
      lines.forEach(function (line) {
        [[line.first, line.backward], [line.last, line.forward]].forEach(function (end) {
          const exit = frameExit(end[0], end[1], FRAME_INNER);
          extensions.appendChild(svgElement("line", {
            x1: end[0].x, y1: end[0].y, x2: exit.x, y2: exit.y,
            stroke: "#5a7861", "stroke-width": "1.15", opacity: "0.78"
          }));
        });
      });
    });
    board.appendChild(extensions);
  }

  function drawCellGrid(board) {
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
    board.appendChild(defs);

    drawFrame(board);

    const zoneVertices = [[2.5, 0], [0, 2.5], [-2.5, 2.5], [-2.5, 0], [0, -2.5], [2.5, -2.5]];
    const zonePath = zoneVertices.map(function (point, index) {
      const position = pointFor(point[0] + "," + point[1]);
      return (index === 0 ? "M " : "L ") + position.x + " " + position.y;
    }).join(" ") + " Z";
    board.appendChild(svgElement("path", {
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
    board.appendChild(links);

    const spaces = svgElement("g", { "aria-hidden": "true" });
    Game.BOARD.forEach(function (cell) {
      const point = pointFor(cell.key);
      const circle = svgElement("circle", {
        cx: point.x, cy: point.y, r: "5.5",
        class: "board-space" + (Game.CENTER[cell.key] ? " center-space" : "")
      });
      spaces.appendChild(circle);
    });
    board.appendChild(spaces);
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

  function drawPiece(board, piece, faded) {
    const definition = Game.getDefinition(piece.id);
    const group = svgElement("g", {
      "data-piece": piece.id,
      opacity: faded ? "0.22" : "1",
      "aria-hidden": "true",
      class: "physical-piece " + piece.owner + "-piece"
    });
    drawPieceShape(group, piece.cells, definition.shape, definition.punctIndex, COLORS[piece.owner], null);
    board.appendChild(group);
    return group;
  }

  function drawStacks(board, position, animation, fadedPieceIds) {
    let animatedGroup = null;
    Object.keys(position.pieces).map(function (pieceId) {
      return position.pieces[pieceId];
    }).sort(function (a, b) {
      return a.level - b.level;
    }).forEach(function (piece) {
      const group = drawPiece(board, piece, fadedPieceIds.includes(piece.id));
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
      board.appendChild(label);
    });

    if (animatedGroup) {
      const effect = animatePiece(animatedGroup, animation);
      const next = animatedGroup.nextSibling;
      if (effect && next) {
        board.appendChild(animatedGroup);
        effect.onfinish = function () {
          if (animatedGroup.parentNode === board && next.parentNode === board) {
            board.insertBefore(animatedGroup, next);
          }
        };
      }
    }
  }

  function drawPreview(board, preview) {
    const action = preview.action;
    const definition = Game.getDefinition(action.pieceId);
    const cells = Game.translateCells(action.anchor, definition, action.orientation);
    const group = svgElement("g", {
      "aria-hidden": "true",
      class: "piece-preview physical-piece"
    });
    drawPieceShape(group, cells, definition.shape, definition.punctIndex, COLORS[ownerOf(action.pieceId)],
      preview.valid ? "#214f35" : "#a64c3c");
    board.appendChild(group);
  }

  function drawAlternatives(board, alternatives) {
    const labels = svgElement("g", { class: "move-alternative-labels", "aria-hidden": "true" });
    alternatives.forEach(function (alternative) {
      const action = alternative.action;
      const definition = Game.getDefinition(action.pieceId);
      const cells = Game.translateCells(action.anchor, definition, action.orientation);
      const points = cells.map(pointFor);
      const group = svgElement("g", {
        class: "move-alternative move-alternative-" + alternative.kind,
        "data-alternative": alternative.kind,
        "aria-hidden": "true"
      });
      group.appendChild(svgElement("path", {
        class: "move-alternative-outline",
        d: piecePath(points, definition.shape), fill: "none", "stroke-width": "51",
        "stroke-linecap": "round", "stroke-linejoin": "round"
      }));
      drawPieceShape(group, cells, definition.shape, definition.punctIndex, COLORS[ownerOf(action.pieceId)], null);
      board.appendChild(group);

      const above = alternative.kind === "preferred";
      const rows = points.map(function (point) { return point.y; });
      const y = above ? Math.min.apply(null, rows) - 40 : Math.max.apply(null, rows) + 42;
      const label = svgElement("text", {
        class: "move-alternative-label move-alternative-label-" + alternative.kind,
        x: points.reduce(function (total, point) { return total + point.x; }, 0) / points.length,
        y: Math.max(-462, Math.min(462, y))
      });
      label.textContent = alternative.label;
      labels.appendChild(label);
    });
    board.appendChild(labels);
  }

  function drawHighlight(board, position, highlightedPieceId, animation) {
    const piece = position.pieces[highlightedPieceId];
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
    board.appendChild(group);
    if (animation && animation.pieceId === piece.id) animatePiece(group, animation);
  }

  function drawHitTargets(board) {
    const group = svgElement("g", { class: "hit-targets" });
    Game.BOARD.forEach(function (cell) {
      const point = pointFor(cell.key);
      const hit = svgElement("circle", {
        cx: point.x, cy: point.y, r: "18",
        class: "board-hit",
        "data-cell": cell.key,
        tabindex: "0",
        role: "gridcell",
        "aria-label": "Space " + Game.labelOf(cell.q, cell.r)
      });
      group.appendChild(hit);
    });
    board.appendChild(group);
  }

  function drawCoordinates(board) {
    const group = svgElement("g", { class: "board-coordinates", "aria-hidden": "true" });
    const lines = frameLines();
    const middle = (FRAME_INNER + FRAME_OUTER) / 2;
    lines[0].forEach(function (line) {
      const point = frameExit(line.first, line.backward, middle);
      const letter = svgElement("text", { x: point.x, y: point.y, "data-axis": "column" });
      letter.textContent = String.fromCharCode(65 + line.key + 8);
      group.appendChild(letter);
    });
    lines[2].forEach(function (line) {
      const point = frameExit(line.first, line.backward, middle);
      const number = svgElement("text", { x: point.x, y: point.y, "data-axis": "row" });
      number.textContent = String(line.key + 9);
      group.appendChild(number);
    });
    board.appendChild(group);
  }

  function draw(board, position, options) {
    options = options || {};
    board.replaceChildren();
    drawCellGrid(board);
    drawStacks(board, position, options.animation, options.fadedPieceIds || []);
    if (options.preview) drawPreview(board, options.preview);
    if (options.alternatives) drawAlternatives(board, options.alternatives);
    drawHighlight(board, position, options.highlightedPieceId, options.animation);
    if (options.keyHighlight) {
      const group = svgElement("g", { class: "key-highlights", "aria-hidden": "true" });
      options.keyHighlight.forEach(function (cellKey) {
        const point = pointFor(cellKey);
        group.appendChild(svgElement("circle", {
          cx: point.x, cy: point.y, r: "18", class: "key-highlight", "data-cell": cellKey
        }));
      });
      board.appendChild(group);
    }
    drawCoordinates(board);
    if (options.interactive) drawHitTargets(board);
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

  function groupInventory(position, player, includeEmpty) {
    const groups = Object.create(null);
    if (includeEmpty) {
      Game.DEFINITIONS.forEach(function (definition) {
        const type = definition.shape + ":" + definition.punctIndex;
        if (!groups[type]) groups[type] = { definition: definition, ids: [] };
      });
    }
    position.inventory[player].forEach(function (pieceId) {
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

  function createReserveItem(tagName, group, player, countLabel) {
    const item = document.createElement(tagName);
    item.className = "reserve-piece";
    item.appendChild(miniPiece(group.definition, player));
    const text = document.createElement("span");
    text.className = "reserve-piece-text";
    const title = document.createElement("strong");
    title.textContent = pieceGroupLabel(group.definition);
    const count = document.createElement("small");
    count.textContent = group.ids.length + " " + countLabel;
    text.appendChild(title);
    text.appendChild(count);
    item.appendChild(text);
    return item;
  }

  function renderReadOnlyReserve(position, player, list, total) {
    total.textContent = String(position.inventory[player].length);
    list.replaceChildren();
    groupInventory(position, player, true).forEach(function (group) {
      const item = createReserveItem("div", group, player, "remaining");
      item.className += " opponent-reserve-piece" + (group.ids.length === 0 ? " empty" : "");
      item.setAttribute("role", "listitem");
      list.appendChild(item);
    });
  }

  function describeAction(action, position, imperative) {
    const piece = position.pieces[action.pieceId];
    const definition = piece || Game.getDefinition(action.pieceId);
    const type = definition.shape === "straight" ? "straight" : definition.shape === "angle" ? "angular" : "triangular";
    const article = type === "angular" ? "an" : "a";
    const verb = action.type === "place" ? (imperative ? "Place" : "placed") : (imperative ? "Move" : "moved");
    const from = action.type === "move" && piece
      ? " from PÜNCT " + Game.labelOf(piece.anchor.q, piece.anchor.r) : "";
    return verb + " " + article + " " + type + " piece" + from + ": " +
      Game.describePieceLocation(definition, action.anchor, action.orientation);
  }

  root.PunctBoard = {
    createReserveItem: createReserveItem,
    describeAction: describeAction,
    draw: draw,
    groupInventory: groupInventory,
    nextLegalOrientation: nextLegalOrientation,
    pieceGroupLabel: pieceGroupLabel,
    positionAction: positionAction,
    renderReadOnlyReserve: renderReadOnlyReserve,
    selectPiece: selectPiece
  };
})(window);
