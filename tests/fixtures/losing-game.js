"use strict";

function toAction([type, pieceId, q, r, orientation]) {
  return { type: type, pieceId: pieceId, anchor: { q: q, r: r }, orientation: orientation };
}

// The first 20 moves of a recorded tuning game. White wins next whatever Black plays on move 20.
const ACTIONS = [
  ["place", "W-angle-end-a-0", 4, -4, 4], ["place", "B-angle-end-b-0", 3, -3, 2],
  ["place", "W-angle-end-b-0", 3, -5, 5], ["place", "B-angle-end-a-0", 6, -5, 4],
  ["place", "W-line-end-0", 0, -3, 2], ["place", "B-line-end-0", 4, -2, 1],
  ["place", "W-triangle-0", 6, -8, 0], ["place", "B-angle-end-a-1", 3, 1, 1],
  ["place", "W-line-end-1", -3, 0, 1], ["place", "B-line-end-1", 1, 4, 1],
  ["place", "W-line-end-2", -4, 3, 1], ["place", "B-angle-middle-0", -5, 6, 5],
  ["place", "W-angle-end-b-1", -3, 5, 3], ["move", "B-angle-end-b-0", 7, -7, 0],
  ["place", "W-angle-middle-0", 0, 6, 0], ["place", "B-triangle-0", 5, -3, 3],
  ["place", "W-line-end-3", 2, -6, 4], ["move", "B-triangle-0", -4, 6, 4],
  ["place", "W-angle-middle-1", -7, 7, 4], ["place", "B-line-end-2", -2, 4, 0]
].map(toAction);

// The move a reviewer preferred instead of move 20.
const PREFERRED = toAction(["place", "B-line-end-2", -5, 5, 4]);

module.exports = { ACTIONS: ACTIONS, PREFERRED: PREFERRED };
