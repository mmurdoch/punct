(function (root, factory) {
  "use strict";
  const isNode = typeof module !== "undefined" && module.exports;
  const api = factory(
    isNode ? require("../../game.js") : root.PunctGame,
    isNode ? require("../../computer-players/shared.js") : root.PunctComputerPlayerShared,
    isNode ? require("node:child_process").spawnSync : null,
    isNode ? require("node:path").join(__dirname, "target", "release",
      "punct-forcing-prototype" + (process.platform === "win32" ? ".exe" : "")) : null
  );
  if (isNode) module.exports = api;
  else root.PunctRustForcing = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (Game, Shared, spawnSync, binary) {
  "use strict";

const boardIndices = new Map(Game.BOARD.map(function (cell, index) { return [cell.key, index]; }));

function rankAttacks(state, player) {
  if (!spawnSync) throw new Error("The native forcing scorer requires Node.js.");
  if ((player !== "white" && player !== "black") || state.turn !== player || state.result) {
    throw new Error("A forcing attack requires an unfinished position with the attacker to move.");
  }
  const actions = Shared.generateCandidates(state, player, null, true);
  const surfaceIndices = new Map();
  const surfaces = [];
  const candidates = actions.map(function (action) {
    const lifted = action.type === "move" ? action.pieceId : "";
    if (!surfaceIndices.has(lifted)) {
      surfaceIndices.set(lifted, surfaces.length);
      surfaces.push(Game.BOARD.map(function (cell) {
        const top = Game.getTop(state, cell.key, lifted || undefined);
        return top ? (top.owner === "white" ? 1 : 2) : 0;
      }));
    }
    const cells = Game.translateCells(action.anchor, Game.getDefinition(action.pieceId), action.orientation)
      .map(function (cell) {
        const index = boardIndices.get(cell);
        if (index === undefined) throw new Error("Generated action leaves the board.");
        return index;
      });
    return [surfaceIndices.get(lifted), ...cells, action.type === "place" ? 1 : 0];
  });
  const header = [1, player === "white" ? 1 : 2, state.inventory.white.length,
    state.inventory.black.length, surfaces.length, actions.length];
  // There are no surfaces when there are no legal actions.
  if (!actions.length) return [];
  const input = [header.join(" ")]
    .concat(surfaces.map(function (surface) { return surface.join(" "); }))
    .concat(candidates.map(function (candidate) { return candidate.join(" "); }))
    .join("\n");
  const result = spawnSync(binary, [], { input: input, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw new Error("Could not run Rust prototype: " + result.error.message);
  if (result.status !== 0) throw new Error("Rust prototype failed: " + result.stderr.trim());
  const lines = result.stdout.trim().split("\n");
  const count = Number(lines.shift());
  if (!Number.isInteger(count) || count !== lines.length) throw new Error("Invalid Rust prototype output.");
  const seen = new Set();
  return lines.map(function (line) {
    const fields = line.trim().split(/\s+/).map(Number);
    const index = fields[0];
    if (fields.length !== 3 || fields.some(function (value) { return !Number.isInteger(value); }) ||
        index < 0 || index >= actions.length || seen.has(index)) {
      throw new Error("Invalid Rust prototype ranking.");
    }
    seen.add(index);
    return { action: actions[index], bestRoute: fields[1], connection: fields[2] };
  });
}

function analyzeWithRanking(state, player, maxCandidates, rank) {
  if ((player !== "white" && player !== "black") || state.turn !== player || state.result) {
    throw new Error("A forcing attack requires an unfinished position with the attacker to move.");
  }
  if (!Number.isInteger(maxCandidates) || maxCandidates < 1) {
    throw new Error("The forcing attack limit must be a positive integer.");
  }
  const attacks = rank(state, player);
  const limit = Math.min(maxCandidates, attacks.length);
  for (let index = 0; index < limit; index += 1) {
    const action = attacks[index].action;
    const trial = Game.cloneState(state);
    const applied = Game.applyAction(trial, action, player);
    if (!applied.valid) throw new Error("Generated invalid attack: " + applied.reason);
    if (trial.winner === player || (!trial.result && Shared.hasUnavoidableImmediateWin(trial, player))) {
      return { status: "confirmed", attack: action, checked: index + 1, total: attacks.length };
    }
  }
  return {
    status: limit === attacks.length ? "none" : "unknown",
    attack: null,
    checked: limit,
    total: attacks.length
  };
}

function analyzeForcingWinningAction(state, player, maxCandidates) {
  return analyzeWithRanking(state, player, maxCandidates, rankAttacks);
}

return {
  rankAttacks: rankAttacks,
  analyzeWithRanking: analyzeWithRanking,
  analyzeForcingWinningAction: analyzeForcingWinningAction
};
});
