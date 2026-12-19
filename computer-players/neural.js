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
  const HIDDEN_SIZE = 12;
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
    return {
      hiddenWeights: model.hiddenWeights.map(function (weights) { return weights.slice(); }),
      hiddenBiases: model.hiddenBiases.slice(),
      outputWeights: model.outputWeights.slice(),
      outputBias: model.outputBias
    };
  }

  function validateModel(model) {
    if (!model || !Array.isArray(model.hiddenWeights) ||
        model.hiddenWeights.length !== HIDDEN_SIZE ||
        !Array.isArray(model.hiddenBiases) ||
        model.hiddenBiases.length !== HIDDEN_SIZE ||
        !Array.isArray(model.outputWeights) ||
        model.outputWeights.length !== HIDDEN_SIZE ||
        !Number.isFinite(model.outputBias)) {
      throw new Error("Neural model must contain 12 hidden units with finite weights.");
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
    if (inputCount !== INPUTS.length) {
      return {
        hiddenWeights: model.hiddenWeights.map(function (weights) {
          return inputCount === LEGACY_INPUT_SIZE
            ? weights.concat(new Array(INPUTS.length - weights.length).fill(0))
            : weights.slice(0, 9).concat(weights.slice(13));
        }),
        hiddenBiases: model.hiddenBiases.slice(),
        outputWeights: model.outputWeights.slice(),
        outputBias: model.outputBias
      };
    }
    return model;
  }

  function predict(features, model) {
    const inputs = INPUTS.map(function (name) { return features[name]; });
    let score = model.outputBias;
    for (let unit = 0; unit < HIDDEN_SIZE; unit += 1) {
      let activation = model.hiddenBiases[unit];
      for (let input = 0; input < inputs.length; input += 1) {
        activation += model.hiddenWeights[unit][input] * inputs[input];
      }
      score += Math.max(0, activation) * model.outputWeights[unit];
    }
    return score;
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
