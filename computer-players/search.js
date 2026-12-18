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

  const ROOT_WIDTH = 6;
  const weights = {
    opponentWeight: 1.25,
    centralSpaceWeight: 0.25,
    ownConnectionWeight: 1,
    mobilityWeight: 0,
    stackingWeight: 0
  };

  function chooseAction(state, player, options) {
    options = options || {};
    const random = options.random || Math.random;
    const rankedActions = Shared.rankActions(state, player, player, weights, random);
    if (rankedActions.length === 0) return null;
    if (rankedActions[0].score >= 100000) return rankedActions[0].action;

    const opponent = player === "white" ? "black" : "white";
    let bestAction = rankedActions[0].action;
    let bestScore = -Infinity;
    rankedActions.slice(0, ROOT_WIDTH).forEach(function (candidate) {
      const replies = Shared.rankActions(candidate.state, opponent, player, weights, random);
      const score = replies.length ? replies[replies.length - 1].score : candidate.score;
      if (score > bestScore) {
        bestScore = score;
        bestAction = candidate.action;
      }
    });
    return bestAction;
  }

  return {
    id: "connection-search-1",
    name: "Two-ply connection search",
    chooseAction: chooseAction
  };
});
