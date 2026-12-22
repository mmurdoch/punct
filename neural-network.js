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
  const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
  const elements = {
    status: document.getElementById("network-status"),
    refresh: document.getElementById("refresh-network"),
    diagram: document.getElementById("network-diagram"),
    tooltip: document.getElementById("network-tooltip"),
    shape: document.getElementById("network-shape")
  };

  function validateModel(model) {
    return window.PunctComputerPlayerModules["connection-neural-1"].validateModel(model);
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

  function addConnection(group, hitTargets, start, end, weight, layerMaximum, description) {
    const relativeMagnitude = layerMaximum === 0
      ? 0
      : Math.sqrt(Math.abs(weight) / layerMaximum);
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
    const hit = svgElement("line", {
      x1: start.x, y1: start.y, x2: end.x, y2: end.y, class: "network-edge-hit"
    });
    function moveTooltip(event) {
      elements.tooltip.style.left = Math.max(8, Math.min(event.clientX + 12,
        window.innerWidth - elements.tooltip.offsetWidth - 8)) + "px";
      elements.tooltip.style.top = Math.max(8, Math.min(event.clientY + 12,
        window.innerHeight - elements.tooltip.offsetHeight - 8)) + "px";
    }
    hit.addEventListener("mouseenter", function (event) {
      elements.tooltip.textContent = description + ": " + String(weight);
      elements.tooltip.hidden = false;
      moveTooltip(event);
    });
    hit.addEventListener("mousemove", moveTooltip);
    hit.addEventListener("mouseleave", function () { elements.tooltip.hidden = true; });
    hitTargets.appendChild(hit);
  }

  function renderNetwork(model) {
    const layers = [{ weights: model.hiddenWeights, biases: model.hiddenBiases }]
      .concat(model.extraHiddenLayers || []);
    const width = Math.max(2200, 1000 + layers.length * 800);
    const height = Math.max(1000, ...layers.map(function (layer) {
      return layer.weights.length * 50 + 160;
    }));
    const inputX = 260;
    const outputX = width - 150;
    function yPosition(index, length) {
      return length === 1 ? height / 2 : 80 + index * (height - 160) / (length - 1);
    }
    const inputYs = INPUTS.map(function (input, index) {
      return yPosition(index, INPUTS.length);
    });
    const outputY = height / 2;
    const inputNodes = INPUTS.map(function (input, index) {
      return { x: inputX, y: inputYs[index], label: input.label };
    });
    const hiddenLayers = layers.map(function (layer, layerIndex) {
      const x = inputX + (outputX - inputX) * (layerIndex + 1) / (layers.length + 1);
      return layer.weights.map(function (weights, index) {
        return {
          x: x,
          y: yPosition(index, layer.weights.length),
          label: layers.length === 1 ? "H" + (index + 1)
            : "H" + (layerIndex + 1) + "." + (index + 1),
          bias: layer.biases[index]
        };
      });
    });
    const svg = svgElement("svg", {
      class: "network-svg",
      viewBox: "0 0 " + width + " " + height,
      role: "img",
      "aria-labelledby": "network-svg-title network-svg-description"
    });
    svg.appendChild(svgElement("title", { id: "network-svg-title" },
      "Best AI neural connection evaluator"));
    svg.appendChild(svgElement("desc", { id: "network-svg-description" },
      "A fully connected network with fourteen position features, " +
      layers.length + " ReLU hidden layer(s), and one evaluation output. " +
      "Hover over a connection to see its exact weight. " +
      "Green lines are positive weights and ochre lines are negative weights."));

    const edges = svgElement("g", { "aria-hidden": "true" });
    const hitTargets = svgElement("g", { "aria-hidden": "true" });
    layers.forEach(function (layer, layerIndex) {
      const sources = layerIndex === 0 ? inputNodes : hiddenLayers[layerIndex - 1];
      const targets = hiddenLayers[layerIndex];
      const maximum = Math.max(0, ...layer.weights.flat().map(Math.abs));
      layer.weights.forEach(function (weights, unit) {
        weights.forEach(function (weight, index) {
          addConnection(edges, hitTargets,
            { x: sources[index].x + 14, y: sources[index].y },
            { x: targets[unit].x - 16, y: targets[unit].y },
            weight, maximum, sources[index].label + " to " + targets[unit].label);
        });
      });
    });
    const outputLayerMaximum = Math.max.apply(null, model.outputWeights.map(Math.abs));
    const finalNodes = hiddenLayers[hiddenLayers.length - 1];
    model.outputWeights.forEach(function (weight, hiddenIndex) {
      addConnection(
        edges,
        hitTargets,
        { x: finalNodes[hiddenIndex].x + 16, y: finalNodes[hiddenIndex].y },
        { x: outputX - 22, y: outputY },
        weight,
        outputLayerMaximum,
        finalNodes[hiddenIndex].label + " to evaluation output"
      );
    });
    svg.appendChild(edges);
    svg.appendChild(hitTargets);

    [{ x: inputX, label: "Position features" }]
      .concat(hiddenLayers.map(function (nodes, index) {
        return { x: nodes[0].x, label: "ReLU hidden layer " + (index + 1) };
      }))
      .concat([{ x: outputX, label: "Position score" }])
      .forEach(function (layer) {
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

    hiddenLayers.flat().forEach(function (node) {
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
      }, "bias " + formatDiagramNumber(node.bias)));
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
    elements.tooltip.hidden = true;
    elements.status.textContent = "Loading the Best AI model…";
    try {
      const response = await window.PunctStorage.request("/best-ai-model");
      const model = validateModel(response.model);
      renderNetwork(model);
      elements.shape.textContent = [INPUTS.length, model.hiddenWeights.length]
        .concat((model.extraHiddenLayers || []).map(function (layer) {
          return layer.weights.length;
        })).concat([1]).join(" → ");
      elements.status.textContent = "Model loaded.";
    } catch (error) {
      elements.status.textContent = "The Best AI model could not be loaded: " + error.message;
    } finally {
      elements.refresh.disabled = false;
    }
  }

  elements.refresh.addEventListener("click", loadModel);
  loadModel();
})();
