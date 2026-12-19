(function () {
  "use strict";

  const INPUTS = [
    { key: "opponentConnection", label: "Opponent connection (sum)" },
    { key: "ownConnection", label: "Own connection (sum)" },
    { key: "centralSpace", label: "Central spaces" },
    { key: "mobility", label: "Movable pieces" },
    { key: "stacking", label: "Stacking" },
    { key: "opponentBestRoute", label: "Opponent best route" },
    { key: "opponentSecondBestRoute", label: "Opponent second route" },
    { key: "ownBestRoute", label: "Own best route" },
    { key: "ownSecondBestRoute", label: "Own second route" },
    { key: "elevatedSpaces", label: "Elevated spaces" },
    { key: "movableElevatedPieces", label: "Movable elevated pieces" },
    { key: "remainingPieces", label: "Pieces remaining" },
    { key: "centralSpaceOwnReserve", label: "Central × own reserve" },
    { key: "centralSpaceOpponentReserve", label: "Central × opponent reserve" }
  ];
  const HIDDEN_SIZE = 12;
  const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
  const elements = {
    status: document.getElementById("network-status"),
    refresh: document.getElementById("refresh-network"),
    diagram: document.getElementById("network-diagram")
  };

  function validateModel(model) {
    if (!model || !Array.isArray(model.hiddenWeights) ||
        model.hiddenWeights.length !== HIDDEN_SIZE ||
        !Array.isArray(model.hiddenBiases) ||
        model.hiddenBiases.length !== HIDDEN_SIZE ||
        !Array.isArray(model.outputWeights) ||
        model.outputWeights.length !== HIDDEN_SIZE ||
        !Number.isFinite(model.outputBias)) {
      throw new Error("The server returned a model with an unsupported network shape.");
    }
    model.hiddenWeights.forEach(function (weights) {
      if (!Array.isArray(weights) || weights.length !== INPUTS.length ||
          !weights.every(Number.isFinite)) {
        throw new Error("The server returned invalid neural-network weights.");
      }
    });
    if (!model.hiddenBiases.every(Number.isFinite) ||
        !model.outputWeights.every(Number.isFinite)) {
      throw new Error("The server returned invalid neural-network weights.");
    }
    return model;
  }

  function svgElement(name, attributes, text) {
    const element = document.createElementNS(SVG_NAMESPACE, name);
    Object.keys(attributes || {}).forEach(function (key) {
      element.setAttribute(key, attributes[key]);
    });
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function formatDiagramNumber(value) {
    return value !== 0 && Math.abs(value) < 0.01
      ? value.toExponential(1)
      : value.toFixed(2);
  }

  function formatWeightLabel(value) {
    return String(Number(value.toPrecision(3)));
  }

  function addConnection(group, labels, start, end, weight, layerMaximum, description, labelPosition) {
    const relativeMagnitude = layerMaximum === 0
      ? 0
      : Math.sqrt(Math.abs(weight) / layerMaximum);
    labelPosition = labelPosition === undefined ? 0.5 : labelPosition;
    const connection = svgElement("line", {
      x1: start.x,
      y1: start.y,
      x2: end.x,
      y2: end.y,
      class: weight > 0 ? "network-edge-positive"
        : weight < 0 ? "network-edge-negative" : "network-edge-zero",
      "stroke-width": (0.7 + relativeMagnitude * 2.8).toFixed(2),
      "stroke-opacity": (0.12 + relativeMagnitude * 0.78).toFixed(2)
    });
    connection.appendChild(svgElement("title", {}, description + ": " + String(weight)));
    group.appendChild(connection);

    const label = svgElement("text", {
      x: start.x + (end.x - start.x) * labelPosition,
      y: start.y + (end.y - start.y) * labelPosition,
      class: weight > 0 ? "network-edge-weight-positive"
        : weight < 0 ? "network-edge-weight-negative" : "network-edge-weight-zero",
      "text-anchor": "middle",
      "dominant-baseline": "middle"
    }, formatWeightLabel(weight));
    label.appendChild(svgElement("title", {}, description + ": " + String(weight)));
    labels.appendChild(label);
  }

  function renderNetwork(model) {
    const width = 2200;
    const height = 1000;
    const inputX = 260;
    const hiddenX = 1260;
    const outputX = 2050;
    const inputYs = INPUTS.map(function (input, index) {
      return 80 + index * (height - 160) / (INPUTS.length - 1);
    });
    const hiddenYs = model.hiddenWeights.map(function (weights, index) {
      return 80 + index * (height - 160) / (HIDDEN_SIZE - 1);
    });
    const outputY = height / 2;
    const inputNodes = INPUTS.map(function (input, index) {
      return { x: inputX, y: inputYs[index], label: input.label };
    });
    const hiddenNodes = hiddenYs.map(function (y, index) {
      return { x: hiddenX, y: y, label: "H" + (index + 1) };
    });
    const svg = svgElement("svg", {
      class: "network-svg",
      viewBox: "0 0 " + width + " " + height,
      role: "img",
      "aria-labelledby": "network-svg-title network-svg-description"
    });
    svg.appendChild(svgElement("title", { id: "network-svg-title" },
      "Current neural connection evaluator"));
    svg.appendChild(svgElement("desc", { id: "network-svg-description" },
      "A fully connected network with fourteen position features, twelve ReLU hidden units, and one evaluation output. " +
      "Each connection is labeled with its weight rounded to three significant digits. " +
      "Green lines are positive weights and ochre lines are negative weights."));

    const edges = svgElement("g", { "aria-hidden": "true" });
    const edgeLabels = svgElement("g", { "aria-hidden": "true" });
    const inputLayerMaximum = Math.max.apply(null, model.hiddenWeights.reduce(function (all, weights) {
      return all.concat(weights.map(Math.abs));
    }, []));
    model.hiddenWeights.forEach(function (weights, hiddenIndex) {
      weights.forEach(function (weight, inputIndex) {
        addConnection(
          edges,
          edgeLabels,
          { x: inputX + 14, y: inputYs[inputIndex] },
          { x: hiddenX - 16, y: hiddenYs[hiddenIndex] },
          weight,
          inputLayerMaximum,
          INPUTS[inputIndex].label + " to H" + (hiddenIndex + 1),
          0.17 + inputIndex * 0.66 / (INPUTS.length - 1)
        );
      });
    });
    const outputLayerMaximum = Math.max.apply(null, model.outputWeights.map(Math.abs));
    model.outputWeights.forEach(function (weight, hiddenIndex) {
      addConnection(
        edges,
        edgeLabels,
        { x: hiddenX + 16, y: hiddenYs[hiddenIndex] },
        { x: outputX - 22, y: outputY },
        weight,
        outputLayerMaximum,
        "H" + (hiddenIndex + 1) + " to evaluation output"
      );
    });
    svg.appendChild(edges);
    svg.appendChild(edgeLabels);

    [
      { x: inputX, label: "Position features" },
      { x: hiddenX, label: "ReLU hidden layer" },
      { x: outputX, label: "Position score" }
    ].forEach(function (layer) {
      svg.appendChild(svgElement("text", {
        x: layer.x,
        y: 35,
        class: "network-layer-title",
        "text-anchor": "middle"
      }, layer.label));
    });

    inputNodes.forEach(function (node) {
      svg.appendChild(svgElement("text", {
        x: inputX - 26,
        y: node.y + 4,
        class: "network-input-label",
        "text-anchor": "end"
      }, node.label));
      svg.appendChild(svgElement("circle", {
        cx: node.x,
        cy: node.y,
        r: 14,
        class: "network-node network-input-node"
      }));
    });

    hiddenNodes.forEach(function (node, index) {
      svg.appendChild(svgElement("circle", {
        cx: node.x,
        cy: node.y,
        r: 16,
        class: "network-node network-hidden-node"
      }));
      svg.appendChild(svgElement("text", {
        x: node.x,
        y: node.y + 4,
        class: "network-node-label",
        "text-anchor": "middle"
      }, node.label));
      svg.appendChild(svgElement("text", {
        x: node.x + 27,
        y: node.y + 4,
        class: "network-bias-label"
      }, "bias " + formatDiagramNumber(model.hiddenBiases[index])));
    });

    svg.appendChild(svgElement("circle", {
      cx: outputX,
      cy: outputY,
      r: 22,
      class: "network-node network-output-node"
    }));
    svg.appendChild(svgElement("text", {
      x: outputX + 34,
      y: outputY + 4,
      class: "network-output-label"
    }, "Evaluation"));
    svg.appendChild(svgElement("text", {
      x: outputX,
      y: outputY + 43,
      class: "network-bias-label",
      "text-anchor": "middle"
    }, "bias " + formatDiagramNumber(model.outputBias)));

    elements.diagram.replaceChildren(svg);
  }

  async function loadModel() {
    elements.refresh.disabled = true;
    elements.status.textContent = "Loading the active model…";
    try {
      const response = await window.PunctStorage.request("/neural-model");
      renderNetwork(validateModel(response.model));
      elements.status.textContent = "Showing the current active model from the local server.";
    } catch (error) {
      elements.status.textContent = "The active neural model could not be loaded: " + error.message;
    } finally {
      elements.refresh.disabled = false;
    }
  }

  elements.refresh.addEventListener("click", loadModel);
  loadModel();
})();
