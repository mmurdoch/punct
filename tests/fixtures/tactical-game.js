"use strict";

const ACTIONS = [
  ["W-line-end-0", 3, 0, 0], ["B-angle-end-a-0", 6, -1, 1],
  ["W-line-end-1", 5, -1, 5], ["B-angle-end-a-1", 8, -4, 1],
  ["W-triangle-0", 7, -4, 4], ["B-line-middle-0", 3, 1, 0],
  ["W-angle-end-a-0", 1, 2, 2], ["B-line-end-0", -6, 2, 0],
  ["W-angle-middle-0", 2, 2, 5], ["B-line-end-1", -2, 3, 3],
  ["W-line-end-2", -2, 4, 3], ["B-line-end-2", -7, 0, 1],
  ["W-angle-middle-1", 0, 4, 0], ["B-angle-middle-0", -5, 5, 1],
  ["W-line-end-3", -1, 6, 2], ["B-angle-end-b-0", -7, 7, 0],
  ["W-line-middle-0", 7, -7, 1], ["B-angle-end-a-0", 7, -2, 2, "move"],
  ["W-triangle-1", 4, -1, 4], ["B-angle-end-a-0", 8, -3, 3, "move"],
  ["W-triangle-2", 6, -4, 1], ["B-angle-end-a-0", 8, -4, 3, "move"],
  ["W-triangle-3", 6, -6, 1], ["B-angle-end-b-1", 5, 1, 1]
].map(function ([pieceId, q, r, orientation, type]) {
  return {
    type: type || "place", pieceId: pieceId,
    anchor: { q: q, r: r }, orientation: orientation
  };
});

module.exports = { ACTIONS: ACTIONS };
