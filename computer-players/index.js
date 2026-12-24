(function (root) {
  "use strict";

  const isNode = typeof module !== "undefined" && module.exports;
  const implementations = isNode
    ? [
      require("./balanced.js"),
      require("./defensive.js"),
      require("./neural.js"),
      require("./neural-search.js"),
      require("./normalized-baseline-search.js"),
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
  const gamePlayer = players["connection-neural-normalized-search-4-6-1000"];
  if (gamePlayer) {
    ["baseline", "candidate"].forEach(function (role) {
      const id = gamePlayer.id + "-tuning-" + role;
      players[id] = {
        id: id,
        name: gamePlayer.name + " tuning " + role,
        hidden: true,
        implementationId: gamePlayer.id,
        codeVersion: gamePlayer.codeVersion,
        getSearchParameters: gamePlayer.getSearchParameters,
        chooseAction: gamePlayer.chooseActionWithModel
      };
    });
  }
  const neuralPlayer = players["connection-neural-1"];
  if (neuralPlayer) {
    function chooseConfiguredNeural(state, player, options) {
      options = options || {};
      const id = options.activePlayerId || "connection-neural-1";
      if (id !== "connection-neural-1" && id !== "connection-neural-search-1") {
        throw new Error("Invalid active neural player: " + id);
      }
      return players[id].chooseAction(state, player, options);
    }
    players["connection-neural-best"] = {
      id: "connection-neural-best",
      name: "Best neural player",
      chooseAction: chooseConfiguredNeural
    };
    players["connection-neural-baseline"] = {
      id: "connection-neural-baseline",
      name: "Active neural player baseline",
      hidden: true,
      chooseAction: chooseConfiguredNeural
    };
  }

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
