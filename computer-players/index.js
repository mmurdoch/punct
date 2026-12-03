(function (root) {
  "use strict";

  const isNode = typeof module !== "undefined" && module.exports;
  const implementations = isNode
    ? [
      require("./balanced.js"),
      require("./defensive.js"),
      require("./search.js"),
      require("./search-2.js"),
      require("./search-3.js")
    ]
    : Object.keys(root.PunctComputerPlayerModules || {}).map(function (id) {
      return root.PunctComputerPlayerModules[id];
    });
  const players = Object.create(null);

  implementations.forEach(function (player) {
    players[player.id] = player;
  });

  const api = {
    DEFAULT_PLAYER_ID: "connection-heuristic-1",
    PLAYERS: players,
    chooseAction: function (state, player, options) {
      options = options || {};
      const playerId = options.playerId || options.strategy || api.DEFAULT_PLAYER_ID;
      const computerPlayer = players[playerId];
      if (!computerPlayer) throw new Error("Unknown computer player: " + playerId);
      return computerPlayer.chooseAction(state, player, options);
    }
  };

  if (root) root.PunctComputerPlayers = api;
  if (isNode) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
