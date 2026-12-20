(function (root, factory) {
  "use strict";

  const Shared = root.PunctComputerPlayerShared || (typeof module !== "undefined" && module.exports
    ? require("./shared.js")
    : null);
  const player = factory(Shared);

  if (typeof module !== "undefined" && module.exports) module.exports = player;
  if (root) {
    root.PunctComputerPlayerModules = root.PunctComputerPlayerModules || Object.create(null);
    root.PunctComputerPlayerModules[player.id] = player;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (Shared) {
  "use strict";

  const INPUTS = Shared.getFeatureKeys();
  const LEGACY_INPUT_SIZE = 5;
  const ACTION_INPUT_MODEL_SIZE = 18;
  const INITIAL_MODEL = {
    "hiddenWeights": [
      [
        0.9507234947068268,
        0,
        -0.06710278391838075,
        -0.08946945792995394,
        0.07431914764456451,
        0.07025353610515594,
        -0.043118411069735886,
        -0.35787783171981574,
        0,
        0,
        0,
        0.057723079435527326,
        0,
        0
      ],
      [
        -0.851369401672855,
        0,
        -0.021627000486478212,
        0.07381400875747204,
        0,
        0,
        0,
        0,
        0.052561110677197584,
        -0.15274324398487807,
        0,
        0,
        0,
        0.14330382850021126
      ],
      [
        -0.22447234820574524,
        1.2358717805473134,
        0.1408027761615813,
        -0.20426242244429887,
        0.29402817985974256,
        0,
        0.1815064551308751,
        0,
        -0.11337868613190949,
        -0.04675521915778518,
        0,
        0,
        0,
        0
      ],
      [
        -0.07051182417199016,
        -1,
        -0.05991518786177039,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0.02384138246998191,
        0,
        0,
        0
      ],
      [
        -0.2508602548390627,
        0,
        1,
        0,
        0.07054635812528433,
        0,
        0,
        0,
        -0.0038206424564123155,
        0,
        0.14236350944265724,
        0,
        0,
        0
      ],
      [
        0.06310129971243442,
        0,
        -1,
        0.07337494264356793,
        0.31606940999627114,
        -0.06905253226868809,
        0,
        0.010139172757044436,
        0.20703232912346722,
        0.08029031842015684,
        0,
        0,
        0,
        0
      ],
      [
        0.09090641574002803,
        -0.015575508167967201,
        -0.13771337452344595,
        0.49885292805581377,
        0,
        0.025409480696544053,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        0
      ],
      [
        0.24568690466694534,
        -0.04729002313688398,
        0,
        -1,
        -0.05920442896895111,
        0,
        0,
        0,
        0.020486943097785117,
        0,
        0,
        0.07828764957375825,
        -0.04269300079904497,
        -0.09835651456378401
      ],
      [
        0,
        0,
        0,
        -0.024167936155572535,
        1,
        0,
        0,
        -0.04350642273202539,
        0,
        0,
        0,
        0,
        0,
        0
      ],
      [
        -0.03298954959027469,
        0,
        0,
        0,
        -1,
        0,
        0,
        0,
        0,
        0,
        0,
        0.04685164927504957,
        0,
        0.10077324085868895
      ],
      [
        0.18522554659284654,
        0,
        0.10531370495446027,
        0,
        0,
        -0.03630072246305645,
        0,
        0.0623971619643271,
        0,
        0,
        0.1835878245532513,
        0,
        0,
        0
      ],
      [
        0.1568849451839924,
        -0.09894023314118386,
        -0.09894023314118386,
        -0.06123307878151536,
        -0.0785438905004412,
        0,
        0,
        0,
        0.09253358757123352,
        0,
        0,
        -0.01904088337905705,
        0,
        0
      ]
    ],
    "hiddenBiases": [
      0,
      0.07948518153280021,
      -0.011505320947617293,
      0,
      0,
      0,
      0.007220263872295622,
      0,
      0.3487731427885592,
      0,
      -0.04246048904024065,
      0
    ],
    "outputWeights": [
      400,
      -396.9056746456772,
      -423.635277503826,
      400,
      1.52,
      -0.5147894921655762,
      -0.08311240044422448,
      0.0261874670162797,
      -0.012022699834778905,
      -0.008078335551545027,
      0,
      0
    ],
    "outputBias": 0
  };

  function createInitialModel() {
    return copyModel(validateModel(INITIAL_MODEL));
  }

  function copyModel(model) {
    const copy = {
      hiddenWeights: model.hiddenWeights.map(function (weights) { return weights.slice(); }),
      hiddenBiases: model.hiddenBiases.slice(),
      outputWeights: model.outputWeights.slice(),
      outputBias: model.outputBias
    };
    if (model.extraHiddenLayers) {
      copy.extraHiddenLayers = model.extraHiddenLayers.map(function (layer) {
        return {
          weights: layer.weights.map(function (weights) { return weights.slice(); }),
          biases: layer.biases.slice()
        };
      });
    }
    return copy;
  }

  function validateModel(model) {
    if (!model || !Array.isArray(model.hiddenWeights) ||
        model.hiddenWeights.length < 1 ||
        !Array.isArray(model.hiddenBiases) ||
        model.hiddenBiases.length !== model.hiddenWeights.length ||
        !Array.isArray(model.outputWeights) ||
        !Number.isFinite(model.outputBias)) {
      throw new Error("Neural model must contain hidden units with finite weights.");
    }
    const inputCount = model.hiddenWeights[0] && model.hiddenWeights[0].length;
    if (inputCount !== INPUTS.length && inputCount !== LEGACY_INPUT_SIZE &&
        inputCount !== ACTION_INPUT_MODEL_SIZE) {
      throw new Error("Neural model has an unsupported number of input features.");
    }
    model.hiddenWeights.forEach(function (weights) {
      if (!Array.isArray(weights) || weights.length !== inputCount ||
          !weights.every(Number.isFinite)) {
        throw new Error("Neural model weights must be finite and have a consistent input shape.");
      }
    });
    if (!model.hiddenBiases.every(Number.isFinite) ||
        !model.outputWeights.every(Number.isFinite)) {
      throw new Error("Neural model weights and biases must be finite numbers.");
    }
    let previousSize = model.hiddenWeights.length;
    if (model.extraHiddenLayers !== undefined) {
      if (!Array.isArray(model.extraHiddenLayers)) {
        throw new Error("Neural model extra hidden layers must be an array.");
      }
      model.extraHiddenLayers.forEach(function (layer) {
        if (!layer || !Array.isArray(layer.weights) || layer.weights.length < 1 ||
            !Array.isArray(layer.biases) || layer.biases.length !== layer.weights.length ||
            !layer.biases.every(Number.isFinite) ||
            !layer.weights.every(function (weights) {
              return Array.isArray(weights) && weights.length === previousSize &&
                weights.every(Number.isFinite);
            })) {
          throw new Error("Neural model extra hidden layers must have consistent finite weights.");
        }
        previousSize = layer.weights.length;
      });
    }
    if (model.outputWeights.length !== previousSize) {
      throw new Error("Neural model output weights must match the final hidden layer.");
    }
    if (inputCount !== INPUTS.length) {
      const migrated = copyModel(model);
      migrated.hiddenWeights = model.hiddenWeights.map(function (weights) {
        return inputCount === LEGACY_INPUT_SIZE
          ? weights.concat(new Array(INPUTS.length - weights.length).fill(0))
          : weights.slice(0, 9).concat(weights.slice(13));
      });
      return migrated;
    }
    return model;
  }

  function predict(features, model) {
    let inputs = INPUTS.map(function (name) { return features[name]; });
    const layers = [{ weights: model.hiddenWeights, biases: model.hiddenBiases }]
      .concat(model.extraHiddenLayers || []);
    layers.forEach(function (layer) {
      inputs = layer.weights.map(function (weights, unit) {
        let activation = layer.biases[unit];
        for (let input = 0; input < inputs.length; input += 1) {
          activation += weights[input] * inputs[input];
        }
        return Math.max(0, activation);
      });
    });
    return inputs.reduce(function (score, activation, unit) {
      return score + activation * model.outputWeights[unit];
    }, model.outputBias);
  }

  function createModel(widths, random, initialization) {
    if (!Array.isArray(widths) || widths.length < 1 || widths.length > 4 ||
        !widths.every(function (width) {
          return Number.isInteger(width) && width >= 1 && width <= 64;
        })) {
      throw new Error("Choose one to four hidden layers with 1 to 64 units each.");
    }
    if (typeof random !== "function" || !["he", "xavier"].includes(initialization)) {
      throw new Error("Model initialization requires a random function and he or xavier initialization.");
    }
    function normal() {
      const first = random();
      const second = random();
      if (!Number.isFinite(first) || first < 0 || first >= 1 ||
          !Number.isFinite(second) || second < 0 || second >= 1) {
        throw new Error("The model random function must return values in [0, 1).");
      }
      return Math.sqrt(-2 * Math.log(1 - first)) * Math.cos(2 * Math.PI * second);
    }
    let fanIn = INPUTS.length;
    const layers = widths.map(function (width) {
      const scale = initialization === "he"
        ? Math.sqrt(2 / fanIn)
        : Math.sqrt(2 / (fanIn + width));
      const weights = Array.from({ length: width }, function () {
        return Array.from({ length: fanIn }, function () { return normal() * scale; });
      });
      fanIn = width;
      return { weights: weights, biases: new Array(width).fill(0) };
    });
    const first = layers.shift();
    const outputScale = Math.sqrt(2 / (fanIn + 1));
    const model = {
      hiddenWeights: first.weights,
      hiddenBiases: first.biases,
      outputWeights: Array.from({ length: fanIn }, function () { return normal() * outputScale; }),
      outputBias: 0
    };
    if (layers.length) model.extraHiddenLayers = layers;
    return model;
  }

  function normalizeOutputWeights(model) {
    const normalized = copyModel(validateModel(model));
    const last = normalized.extraHiddenLayers && normalized.extraHiddenLayers.length
      ? normalized.extraHiddenLayers[normalized.extraHiddenLayers.length - 1]
      : { weights: normalized.hiddenWeights, biases: normalized.hiddenBiases };
    normalized.outputWeights.forEach(function (weight, unit) {
      const factor = Math.abs(weight);
      if (factor <= 1) return;
      last.weights[unit] = last.weights[unit].map(function (value) { return value * factor; });
      last.biases[unit] *= factor;
      normalized.outputWeights[unit] = weight / factor;
    });
    return validateModel(normalized);
  }

  let defaultModel = createInitialModel();

  function chooseAction(state, player, options) {
    options = options || {};
    const random = options.random || Math.random;
    const model = validateModel(options.model || defaultModel);
    const rankedActions = Shared.rankActions(
      state,
      player,
      player,
      null,
      random,
      true
    );
    if (rankedActions.length === 0) return null;

    const winningAction = rankedActions.find(function (candidate) {
      return candidate.score >= 100000;
    });
    if (winningAction) return winningAction.action;

    rankedActions.forEach(function (candidate) {
      candidate.neuralScore = candidate.score <= -100000
        ? candidate.score
        : predict(candidate.features, model) + random() * 0.4;
    });
    rankedActions.sort(function (left, right) {
      return right.neuralScore - left.neuralScore;
    });
    return rankedActions[0].action;
  }

  return {
    id: "connection-neural-1",
    name: "Neural connection evaluator",
    chooseAction: chooseAction,
    createInitialModel: createInitialModel,
    createModel: createModel,
    normalizeOutputWeights: normalizeOutputWeights,
    validateModel: validateModel,
    getInputNames: function () { return INPUTS.slice(); },
    getDefaultModel: function () { return copyModel(defaultModel); },
    setDefaultModel: function (model) {
      defaultModel = copyModel(validateModel(model));
    },
    predict: function (features, model) {
      return predict(features, validateModel(model || defaultModel));
    }
  };
});
