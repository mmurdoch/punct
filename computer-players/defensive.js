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
    opponentWeight: 1.25,
    centralSpaceWeight: 0.25,
    ownConnectionWeight: 1,
    mobilityWeight: 0,
    stackingWeight: 0
  };

  return {
    id: "connection-heuristic-2-defense",
    name: "Defensive connection heuristic",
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
