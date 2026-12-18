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

  const INPUTS = [
    "opponentConnection",
    "ownConnection",
    "centralSpace",
    "mobility",
    "stacking"
  ];
  const HIDDEN_SIZE = 12;
  const INITIAL_MODEL = {
    hiddenWeights: [
      [1, 0, -0.06710278391838075, 0, 0.07431914764456451],
      [-0.851369401672855, 0, 0, 0.07381400875747204, 0],
      [-0.09177389997057617, 1.2358717805473134, 0.1408027761615813,
        -0.20426242244429887, 0.06914359712973238],
      [-0.07051182417199016, -1, -0.05991518786177039, 0, 0],
      [-0.06271506370976568, 0, 1, 0, -0.0038206424564123155],
      [0, 0, -1, 0.05621849265880883, 0.07901735249906779],
      [0, 0, 0, 1, 0],
      [0.08154056430794299, -0.04729002313688398, 0, -1,
        -0.05920442896895111],
      [0, 0, 0, 0, 1],
      [0, 0, 0, 0, -1],
      [-0.09740089951083064, 0, 0.10531370495446027, 0, 0],
      [0.1568849451839924, -0.09894023314118386, 0, 0.0036922425497323275, 0]
    ],
    hiddenBiases: [
      0, 0, -0.011505320947617293, 0, 0, 0,
      -0.03522689510136843, 0, 0.059070306736975914, 0, 0, 0
    ],
    outputWeights: [
      400, -400, -348.19758711382747, 400, 1.52, -1.4438087723289137,
      -0.08311240044422448, 0, -0.012022699834778905,
      -0.010508015472441913, 0, 0
    ],
    outputBias: 0
  };

  function createInitialModel() {
    return copyModel(INITIAL_MODEL);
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
    model.hiddenWeights.forEach(function (weights) {
      if (!Array.isArray(weights) || weights.length !== INPUTS.length ||
          !weights.every(Number.isFinite)) {
        throw new Error("Neural model weights must be finite 12-by-5 and 12-element arrays.");
      }
    });
    if (!model.hiddenBiases.every(Number.isFinite) ||
        !model.outputWeights.every(Number.isFinite)) {
      throw new Error("Neural model weights and biases must be finite numbers.");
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
    getDefaultModel: function () { return copyModel(defaultModel); },
    setDefaultModel: function (model) {
      defaultModel = copyModel(validateModel(model));
    },
    predict: function (features, model) {
      return predict(features, validateModel(model || defaultModel));
    }
  };
});
