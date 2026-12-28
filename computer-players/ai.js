(function (root, factory) {
  "use strict";

  const search = typeof module !== "undefined" && module.exports
    ? require("./neural-search.js")
    : root.PunctComputerPlayerModules["connection-neural-search-1"];
  const player = factory(search);

  if (typeof module !== "undefined" && module.exports) module.exports = player;
  if (root) {
    root.PunctComputerPlayerModules = root.PunctComputerPlayerModules || Object.create(null);
    root.PunctComputerPlayerModules[player.id] = player;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (search) {
  "use strict";

  // Default model from the normalized baseline 4/6/1000 finalist.
  const MODEL = {
    "hiddenWeights": [
      [
        380.2893978827307,
        0,
        -26.8411135673523,
        -35.78778317198157,
        29.727659057825807,
        28.101414442062378,
        -17.247364427894354,
        -143.1511326879263,
        0,
        0,
        0,
        23.08923177421093,
        0,
        0
      ],
      [
        -337.91334674365106,
        0,
        -8.583879218648024,
        29.297198944186366,
        0,
        0,
        0,
        0,
        20.861803093459216,
        -60.62466030138731,
        0,
        0,
        0,
        56.87810273018477
      ],
      [
        -95.09440552407634,
        523.5588847113087,
        59.649023152520584,
        -86.53276801579429,
        124.5607095688269,
        0,
        76.89253748810401,
        0,
        -48.031211162510665,
        -19.807160242660526,
        0,
        0,
        0,
        0
      ],
      [
        -28.204729668796062,
        -400,
        -23.966075144708157,
        0,
        0,
        0,
        0,
        0,
        0,
        0,
        9.536552987992764,
        0,
        0,
        0
      ],
      [
        -0.38130758735537534,
        0,
        1.52,
        0,
        0.10723046435043218,
        0,
        0,
        0,
        -0.00580737653374672,
        0,
        0.216392534352839,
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
      31.54811960061019,
      -4.874059832414434,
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
      1,
      -1,
      -1,
      1,
      1,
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

  const CODE_VERSION = "best-ai-implementation-7";
  // Fitted to recorded game outcomes, in units of the model's score.
  const HEURISTIC_WEIGHTS = Object.freeze({
    earlyElevation: -106, coverableElevation: -5.8, lateCenter: 27
  });

  function getSearchParameters(options) {
    options = options || {};
    for (const [name, maximum] of [["experimentalRootWidth", 700], ["experimentalNodeLimit", 100000]]) {
      if (options[name] !== undefined &&
          (!Number.isInteger(options[name]) || options[name] < 1 || options[name] > maximum)) {
        throw new Error(name + " must be an integer from 1 to " + maximum + ".");
      }
    }
    if (options.experimentalRootAll !== undefined && typeof options.experimentalRootAll !== "boolean") {
      throw new Error("experimentalRootAll must be a boolean.");
    }
    return {
      rootWidth: options.experimentalRootWidth === undefined ? 8 : options.experimentalRootWidth,
      rootAll: options.experimentalRootAll !== false,
      searchWidth: options.searchWidth === undefined ? 2 : options.searchWidth,
      searchDepth: 6, nodeLimit: options.experimentalNodeLimit === undefined ? 1000 : options.experimentalNodeLimit,
      timeBudgetMs: options.timeBudgetMs === undefined ? 1500 : options.timeBudgetMs,
      nodeBudgetOnly: true, checkImmediateWins: true, checkImmediateDefenses: true,
      checkForcingThreats: true, forcedWinLimit: 64, heuristicWidth: 24,
      heuristicWeights: HEURISTIC_WEIGHTS
    };
  }

  function chooseActionWithModel(state, player, options) {
    if (!options || !options.model) throw new Error("A tuning model is required.");
    return search.chooseAction(state, player, Object.assign({}, options, getSearchParameters(options)));
  }

  return {
    id: "connection-neural-normalized-search-4-6-1000",
    name: "Best AI (normalized baseline search 8/6/1000)",
    codeVersion: CODE_VERSION,
    getSearchParameters: getSearchParameters,
    hidden: true,
    getModel: function () { return JSON.parse(JSON.stringify(MODEL)); },
    chooseActionWithModel: chooseActionWithModel,
    chooseAction: function (state, player, options) {
      return chooseActionWithModel(state, player, Object.assign({ model: MODEL }, options));
    }
  };
});
