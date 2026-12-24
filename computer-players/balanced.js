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

  const weights = {
    opponentWeight: 1,
    centralSpaceWeight: 0.08,
    ownConnectionWeight: 1,
    mobilityWeight: 0,
    stackingWeight: 0
  };

  return {
    id: "connection-heuristic-1",
    name: "Balanced connection heuristic",
    getEffectiveOptions: function (options) {
      return { weights: Shared.resolveWeights(options, weights) };
    },
    chooseAction: function (state, player, options) {
      options = options || {};
      return Shared.chooseGreedy(
        state,
        player,
        Shared.resolveWeights(options, weights),
        options.random
      );
    }
  };
});
