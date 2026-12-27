"use strict";

const Shared = require("../../computer-players/shared.js");
const Rust = require("./player.js");

Shared.generateCandidates = Rust.generateCandidates;
Shared.findImmediateWinningAction = Rust.findImmediateWinningAction;
Shared.hasUnavoidableImmediateWin = Rust.hasUnavoidableImmediateWin;
Shared.findForcedWin = Rust.findForcedWin;

require("../../tests/tactical.test.js");
