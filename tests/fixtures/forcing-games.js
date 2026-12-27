"use strict";

function toAction([type, pieceId, q, r, orientation]) {
  return { type: type, pieceId: pieceId, anchor: { q: q, r: r }, orientation: orientation };
}

// A recorded tuning game in which Black, to move, can force a win that the AI missed.
const FORCED_WIN = [
  ["place", "W-angle-end-a-0", 4, -4, 4], ["place", "B-angle-middle-0", 4, -3, 2],
  ["place", "W-angle-end-a-1", 3, -4, 2], ["place", "B-angle-end-a-0", 6, -7, 1],
  ["place", "W-angle-middle-0", 5, -7, 2], ["place", "B-line-middle-0", 4, 2, 1],
  ["place", "W-line-end-0", 7, -8, 1], ["place", "B-triangle-0", 4, 0, 3],
  ["place", "W-line-middle-0", -3, 0, 5], ["place", "B-line-end-0", -1, -2, 3],
  ["place", "W-line-middle-1", -5, 3, 5], ["place", "B-angle-end-b-0", -6, -1, 2],
  ["place", "W-angle-middle-1", -7, 5, 0], ["place", "B-triangle-1", 5, -2, 4],
  ["place", "W-line-end-1", 7, -4, 1], ["place", "B-line-end-1", 6, -5, 0],
  ["place", "W-line-end-2", 1, -7, 0], ["move", "B-line-end-1", 6, -6, 4],
  ["move", "W-line-end-0", 3, -4, 0], ["move", "B-line-end-1", 3, -3, 3],
  ["place", "W-triangle-0", 2, -4, 3], ["place", "B-angle-end-b-1", 0, -3, 0],
  ["move", "W-line-end-2", 1, -4, 2], ["move", "B-angle-end-a-0", 2, -3, 3],
  ["place", "W-line-end-3", -1, -5, 0], ["place", "B-angle-middle-1", 6, -5, 4],
  ["move", "W-line-end-0", 4, -4, 0], ["place", "B-angle-end-a-1", -3, -5, 0],
  ["move", "W-line-end-0", 4, -5, 1], ["place", "B-triangle-2", 4, -2, 2],
  ["move", "W-line-end-0", -1, -5, 3]
].map(toAction);

// The winning move, found by a reviewer.
const WINNING_MOVE = toAction(["place", "B-triangle-3", -4, -4, 0]);

// A recorded game in which the last player to move threatens to win, but the other player wins first.
const RACE = [
  ["place", "W-line-end-0", 1, -5, 1], ["place", "B-angle-end-a-0", 0, -5, 5],
  ["place", "W-angle-end-b-0", 2, -5, 1], ["place", "B-angle-end-b-0", 4, -8, 5],
  ["place", "W-angle-end-b-1", -1, -5, 3], ["place", "B-line-middle-0", 4, -6, 4],
  ["place", "W-angle-middle-0", -1, -6, 1], ["place", "B-angle-end-b-1", 5, -3, 0],
  ["move", "W-line-end-0", 2, -5, 0], ["place", "B-angle-end-a-1", 1, -5, 1],
  ["place", "W-line-middle-0", 6, -5, 0], ["place", "B-line-end-0", -5, 2, 5],
  ["place", "W-line-end-1", -2, -3, 2], ["place", "B-line-end-1", 8, -3, 3],
  ["move", "W-line-end-1", -1, -4, 0], ["place", "B-line-middle-1", -7, 4, 5],
  ["place", "W-angle-middle-1", -1, -2, 1], ["move", "B-angle-end-a-0", 0, -1, 2],
  ["place", "W-line-middle-1", -4, 0, 5], ["place", "B-angle-middle-0", 6, 0, 3],
  ["place", "W-line-end-2", -6, 2, 2], ["place", "B-angle-middle-1", -7, 6, 4]
].map(toAction);

module.exports = { FORCED_WIN: FORCED_WIN, RACE: RACE, WINNING_MOVE: WINNING_MOVE };
