use crate::board::Board;
use crate::movegen::{self, DIRECTIONS, PUNCT};
use crate::{routes, PathScratch, Route};
use std::collections::HashMap;
use std::sync::OnceLock;

#[derive(Clone, Hash, PartialEq, Eq)]
pub(crate) struct Piece {
    pub(crate) kind: usize,
    pub(crate) owner: u8,
    pub(crate) anchor: Option<usize>,
    pub(crate) orientation: usize,
    pub(crate) level: i32,
    pub(crate) cells: [usize; 3],
}

#[derive(Clone, Copy, Hash, PartialEq, Eq)]
pub(crate) struct Action {
    pub(crate) moving: bool,
    pub(crate) piece: usize,
    pub(crate) anchor: usize,
    pub(crate) orientation: usize,
}

#[derive(Clone, Hash, PartialEq, Eq)]
pub(crate) struct State {
    pub(crate) pieces: Vec<Piece>,
    pub(crate) placed: Vec<usize>,
    pub(crate) reserves: [Vec<usize>; 2],
    pub(crate) stacks: Vec<Vec<usize>>,
    pub(crate) turn: u8,
    pub(crate) result: Option<u8>,
    pub(crate) last: Option<Action>,
}

impl State {
    pub(crate) fn surface(&self, ignored: Option<usize>) -> movegen::Surface {
        let mut owners = Vec::with_capacity(self.stacks.len());
        let mut levels = Vec::with_capacity(self.stacks.len());
        for stack in &self.stacks {
            let top = stack.iter().rev().find(|&&id| Some(id) != ignored);
            owners.push(top.map_or(0, |&id| self.pieces[id].owner));
            levels.push(top.map_or(-1, |&id| self.pieces[id].level));
        }
        movegen::Surface { owners, levels }
    }

    pub(crate) fn movable(&self, id: usize) -> bool {
        self.pieces[id]
            .cells
            .iter()
            .all(|&cell| self.stacks[cell].last() == Some(&id))
    }

    pub(crate) fn cells(&self, board: &Board, action: Action) -> Option<[usize; 3]> {
        movegen::geometry(board)[self.pieces[action.piece].kind][action.anchor][action.orientation]
    }

    fn legal(&self, board: &Board, action: Action, player: u8) -> bool {
        let piece = &self.pieces[action.piece];
        if piece.owner != player {
            return false;
        }
        if action.moving {
            if piece.anchor.is_none() || !self.movable(action.piece) {
                return false;
            }
            let (q, r) = board.cells[piece.anchor.unwrap()];
            let (nq, nr) = board.cells[action.anchor];
            let (dq, dr) = (nq - q, nr - r);
            if dq != 0 && dr != 0 && dq + dr != 0 {
                return false;
            }
        } else if !self.reserves[(player - 1) as usize].contains(&action.piece) {
            return false;
        }
        let Some(cells) = self.cells(board, action) else {
            return false;
        };
        let surface = self.surface(if action.moving {
            Some(action.piece)
        } else {
            None
        });
        movegen::fits(board, &surface, cells, piece.kind, player, action.moving)
    }

    pub(crate) fn apply(&mut self, board: &Board, action: Action, player: u8) -> bool {
        if self.turn != player || !self.legal(board, action, player) {
            return false;
        }
        let cells = self.cells(board, action).unwrap();
        let surface = self.surface(if action.moving {
            Some(action.piece)
        } else {
            None
        });
        let punct = cells[PUNCT[self.pieces[action.piece].kind]];
        let level = if surface.owners[punct] == 0 {
            0
        } else {
            surface.levels[punct] + 1
        };
        if action.moving {
            for cell in self.pieces[action.piece].cells {
                let index = self.stacks[cell]
                    .iter()
                    .position(|&id| id == action.piece)
                    .unwrap();
                self.stacks[cell].remove(index);
            }
        } else {
            let reserve = &mut self.reserves[(player - 1) as usize];
            let index = reserve.iter().position(|&id| id == action.piece).unwrap();
            reserve.remove(index);
            self.placed.push(action.piece);
        }
        let piece = &mut self.pieces[action.piece];
        piece.anchor = Some(action.anchor);
        piece.orientation = action.orientation;
        piece.level = level;
        piece.cells = cells;
        for cell in cells {
            self.stacks[cell].push(action.piece);
            self.stacks[cell].sort_by_key(|&id| self.pieces[id].level);
        }
        self.turn = 3 - player;
        self.last = Some(action);
        let owners = self.surface(None).owners;
        self.result = if board.connected(&owners, 1) {
            Some(1)
        } else if board.connected(&owners, 2) {
            Some(2)
        } else if self.reserves[0].is_empty() || self.reserves[1].is_empty() {
            let scores = self.center_scores(board);
            Some(if scores[0] > scores[1] {
                1
            } else if scores[1] > scores[0] {
                2
            } else {
                0
            })
        } else {
            None
        };
        true
    }

    fn center_scores(&self, board: &Board) -> [usize; 2] {
        let mut scores = [0; 2];
        for (cell, stack) in self.stacks.iter().enumerate() {
            if board.center[cell] {
                if let Some(&id) = stack.last() {
                    scores[(self.pieces[id].owner - 1) as usize] += 1;
                }
            }
        }
        scores
    }

    pub(crate) fn representatives(&self, player: u8) -> Vec<usize> {
        let mut seen = [false; 6];
        self.reserves[(player - 1) as usize]
            .iter()
            .copied()
            .filter(|&id| {
                let kind = self.pieces[id].kind;
                if seen[kind] {
                    false
                } else {
                    seen[kind] = true;
                    true
                }
            })
            .collect()
    }

    pub(crate) fn all_actions(&self, board: &Board, player: u8) -> Vec<Action> {
        let geometry = movegen::geometry(board);
        let base = self.surface(None);
        let mut actions = Vec::new();
        let representatives = self.representatives(player);
        for anchor in 0..board.cells.len() {
            for &id in &representatives {
                let kind = self.pieces[id].kind;
                for orientation in 0..6 {
                    if let Some(cells) = geometry[kind][anchor][orientation] {
                        if movegen::fits(board, &base, cells, kind, player, false) {
                            actions.push(Action {
                                moving: false,
                                piece: id,
                                anchor,
                                orientation,
                            });
                        }
                    }
                }
            }
        }
        actions.extend(self.moving_actions(board, player));
        actions
    }

    pub(crate) fn moving_actions(&self, board: &Board, player: u8) -> Vec<Action> {
        let geometry = movegen::geometry(board);
        let mut actions = Vec::new();
        for &id in &self.placed {
            let piece = &self.pieces[id];
            if piece.owner != player || !self.movable(id) {
                continue;
            }
            let surface = self.surface(Some(id));
            let (q, r) = board.cells[piece.anchor.unwrap()];
            for (dq, dr) in DIRECTIONS {
                for distance in 1..=16 {
                    let Some(anchor) = board.index(q + dq * distance, r + dr * distance) else {
                        break;
                    };
                    for orientation in 0..6 {
                        if let Some(cells) = geometry[piece.kind][anchor][orientation] {
                            if movegen::fits(board, &surface, cells, piece.kind, player, true) {
                                actions.push(Action {
                                    moving: true,
                                    piece: id,
                                    anchor,
                                    orientation,
                                });
                            }
                        }
                    }
                }
            }
            for orientation in 0..6 {
                let anchor = piece.anchor.unwrap();
                if let Some(cells) = geometry[piece.kind][anchor][orientation] {
                    if movegen::fits(board, &surface, cells, piece.kind, player, true) {
                        actions.push(Action {
                            moving: true,
                            piece: id,
                            anchor,
                            orientation,
                        });
                    }
                }
            }
        }
        actions
    }

    fn masks(
        &self,
        board: &Board,
        player: u8,
        ignored: Option<usize>,
    ) -> (movegen::Surface, Vec<u8>, bool) {
        let surface = self.surface(ignored);
        let mut components = vec![None; board.cells.len()];
        let mut bits = Vec::new();
        for start in 0..board.cells.len() {
            if components[start].is_some() || surface.owners[start] != player {
                continue;
            }
            let component = bits.len();
            let mut queue = vec![start];
            components[start] = Some(component);
            let mut side_bits = 0;
            let mut offset = 0;
            while offset < queue.len() {
                let cell = queue[offset];
                offset += 1;
                side_bits |= board.sides[cell];
                for &neighbor in &board.neighbors[cell] {
                    if components[neighbor].is_none() && surface.owners[neighbor] == player {
                        components[neighbor] = Some(component);
                        queue.push(neighbor);
                    }
                }
            }
            bits.push(side_bits);
        }
        let connected = bits.iter().any(|&value| connects(value));
        let masks = (0..board.cells.len())
            .map(|cell| {
                let mut value = board.sides[cell];
                if let Some(component) = components[cell] {
                    value |= bits[component];
                }
                for &neighbor in &board.neighbors[cell] {
                    if let Some(component) = components[neighbor] {
                        value |= bits[component];
                    }
                }
                value
            })
            .collect();
        (surface, masks, connected)
    }

    pub(crate) fn immediate(&self, board: &Board, player: u8) -> Option<Action> {
        if self.turn != player {
            return None;
        }
        let geometry = movegen::geometry(board);
        let scores = self.center_scores(board);
        let final_placement_wins = self.reserves[(player - 1) as usize].len() == 1
            && scores[(player - 1) as usize] > scores[(2 - player) as usize];
        let (surface, masks, already_connected) = self.masks(board, player, None);
        for id in self.representatives(player) {
            let kind = self.pieces[id].kind;
            for anchor in 0..board.cells.len() {
                for orientation in 0..6 {
                    let Some(cells) = geometry[kind][anchor][orientation] else {
                        continue;
                    };
                    if !final_placement_wins
                        && !already_connected
                        && !connects(masks[cells[0]] | masks[cells[1]] | masks[cells[2]])
                    {
                        continue;
                    }
                    if !movegen::fits(board, &surface, cells, kind, player, false) {
                        continue;
                    }
                    let action = Action {
                        moving: false,
                        piece: id,
                        anchor,
                        orientation,
                    };
                    let mut trial = self.clone();
                    if trial.apply(board, action, player) && trial.result == Some(player) {
                        return Some(action);
                    }
                }
            }
        }
        for &id in &self.placed {
            let piece = &self.pieces[id];
            if piece.owner != player || !self.movable(id) {
                continue;
            }
            let (surface, masks, already_connected) = self.masks(board, player, Some(id));
            let (q, r) = board.cells[piece.anchor.unwrap()];
            for anchor in 0..board.cells.len() {
                let (nq, nr) = board.cells[anchor];
                let (dq, dr) = (nq - q, nr - r);
                if dq != 0 && dr != 0 && dq + dr != 0 {
                    continue;
                }
                for orientation in 0..6 {
                    let Some(cells) = geometry[piece.kind][anchor][orientation] else {
                        continue;
                    };
                    if !already_connected
                        && !connects(masks[cells[0]] | masks[cells[1]] | masks[cells[2]])
                    {
                        continue;
                    }
                    if !movegen::fits(board, &surface, cells, piece.kind, player, true) {
                        continue;
                    }
                    let action = Action {
                        moving: true,
                        piece: id,
                        anchor,
                        orientation,
                    };
                    let mut trial = self.clone();
                    if trial.apply(board, action, player) && trial.result == Some(player) {
                        return Some(action);
                    }
                }
            }
        }
        None
    }

    fn wins_with(&self, board: &Board, action: Action, player: u8) -> bool {
        if !self.legal(board, action, player) {
            return false;
        }
        let mut trial = self.clone();
        trial.apply(board, action, player) && trial.result == Some(player)
    }

    fn stops_wins(
        &self,
        board: &Board,
        defense: Action,
        player: u8,
        hypothetical: &State,
        known: &mut Vec<Action>,
        win_cells: &mut Vec<[usize; 3]>,
    ) -> bool {
        let mut reply = self.clone();
        assert!(reply.apply(board, defense, 3 - player));
        if let Some(result) = reply.result {
            return result != player;
        }
        if known
            .iter()
            .any(|&action| reply.wins_with(board, action, player))
        {
            return false;
        }
        let Some(winning) = reply.immediate(board, player) else {
            return true;
        };
        known.push(winning);
        if hypothetical.wins_with(board, winning, player) {
            win_cells.push(hypothetical.cells(board, winning).unwrap());
        }
        false
    }

    fn unavoidable(&self, board: &Board, player: u8, refutations: &mut Vec<Action>) -> bool {
        let defender = 3 - player;
        let mut hypothetical = self.clone();
        hypothetical.turn = player;
        let Some(first) = hypothetical.immediate(board, player) else {
            return false;
        };
        if self.immediate(board, defender).is_some() {
            return false;
        }
        let mut known = vec![first];
        let mut win_cells = vec![self.cells(board, first).unwrap()];
        for defense in refutations.iter().copied() {
            if self.legal(board, defense, defender)
                && self.stops_wins(
                    board,
                    defense,
                    player,
                    &hypothetical,
                    &mut known,
                    &mut win_cells,
                )
            {
                return false;
            }
        }
        let defenses = self.all_actions(board, defender);
        if defenses.is_empty() {
            return false;
        }
        let touches = |defense: Action, cells: &[usize; 3]| {
            self.cells(board, defense)
                .unwrap()
                .iter()
                .any(|cell| cells.contains(cell))
        };
        let mut blocking = Vec::new();
        let mut others = Vec::new();
        for defense in defenses {
            if touches(defense, &win_cells[0]) {
                blocking.push(defense);
            } else {
                others.push(defense);
            }
        }
        let placement_ends_game = self.reserves[(defender - 1) as usize].len() == 1;
        for defense in blocking.into_iter().chain(others) {
            if !defense.moving
                && !placement_ends_game
                && win_cells.iter().any(|cells| !touches(defense, cells))
            {
                continue;
            }
            if self.stops_wins(
                board,
                defense,
                player,
                &hypothetical,
                &mut known,
                &mut win_cells,
            ) {
                refutations.insert(0, defense);
                return false;
            }
        }
        true
    }

    fn forced(&self, board: &Board, player: u8, limit: usize) -> (Option<Action>, usize) {
        let mut scratch = PathScratch::new(board.cells.len());
        let mut route_cache: HashMap<usize, [Route; 3]> = HashMap::new();
        let mut moves = Vec::new();
        for action in self.all_actions(board, player) {
            let ignored = if action.moving {
                action.piece
            } else {
                usize::MAX
            };
            let cached = route_cache.entry(ignored).or_insert_with(|| {
                let surface = self.surface(if action.moving {
                    Some(action.piece)
                } else {
                    None
                });
                routes(board, &surface.owners, player, &mut scratch)
            });
            let cells = self.cells(board, action).unwrap();
            let costs: [u16; 3] = std::array::from_fn(|side| {
                let route = &cached[side];
                cells
                    .iter()
                    .map(|&cell| route.from_start[cell])
                    .min()
                    .unwrap()
                    + cells
                        .iter()
                        .map(|&cell| route.from_end[cell])
                        .min()
                        .unwrap()
            });
            let shortest = *costs.iter().min().unwrap();
            if shortest <= 3 {
                moves.push((action, shortest, costs.iter().sum::<u16>()));
            }
        }
        moves.sort_by_key(|&(_, shortest, total)| (shortest, total));
        let mut refutations = Vec::new();
        let mut checked = 0;
        for (action, _, _) in moves {
            let mut next = self.clone();
            assert!(next.apply(board, action, player));
            if next.result.is_some() {
                continue;
            }
            let mut undefended = next.clone();
            undefended.turn = player;
            if undefended.immediate(board, player).is_none() {
                continue;
            }
            checked += 1;
            if next.unavoidable(board, player, &mut refutations) {
                return (Some(action), checked);
            }
            if checked >= limit {
                break;
            }
        }
        (None, checked)
    }
}

fn connects(bits: u8) -> bool {
    bits & 3 == 3 || bits & 12 == 12 || bits & 48 == 48
}

pub(crate) fn run(input: &[i32], output: &mut [i32]) -> Result<(), &'static str> {
    if input.len() < 8
        || input[0] != 1
        || !(1..=3).contains(&input[1])
        || !(1..=2).contains(&input[2])
        || !(1..=2).contains(&input[3])
        || input[4..8].iter().any(|&value| value < 0)
        || output.len() != 6
    {
        return Err("invalid tactical header");
    }
    let (operation, player, turn) = (input[1], input[2] as u8, input[3] as u8);
    let (placed_count, white_count, black_count, limit) = (
        input[4] as usize,
        input[5] as usize,
        input[6] as usize,
        input[7] as usize,
    );
    let count = placed_count + white_count + black_count;
    if input.len() != 8 + count * 8 || (operation == 3 && limit == 0) {
        return Err("invalid tactical input length");
    }
    static BOARD: OnceLock<Board> = OnceLock::new();
    let board = BOARD.get_or_init(Board::new);
    let state = parse_state(
        board,
        &input[8..],
        placed_count,
        white_count,
        black_count,
        turn,
    )?;
    let (action, checked, proof) = match operation {
        1 => (state.immediate(board, player), 0, false),
        2 => {
            if turn != 3 - player {
                return Err("invalid defender turn");
            }
            (None, 0, state.unavoidable(board, player, &mut Vec::new()))
        }
        _ => {
            if turn != player {
                return Err("invalid attacker turn");
            }
            let (action, checked) = state.forced(board, player, limit);
            (action, checked, false)
        }
    };
    output.fill(0);
    if operation == 2 {
        output[0] = proof as i32;
    }
    if let Some(action) = action {
        output.copy_from_slice(&[
            1,
            checked as i32,
            action.moving as i32,
            action.piece as i32,
            action.anchor as i32,
            action.orientation as i32,
        ]);
    } else if operation == 3 {
        output[1] = checked as i32;
    }
    Ok(())
}

pub(crate) fn parse_state(
    board: &Board,
    input: &[i32],
    placed_count: usize,
    white_count: usize,
    black_count: usize,
    turn: u8,
) -> Result<State, &'static str> {
    let count = placed_count + white_count + black_count;
    if input.len() != count * 8 || !(1..=2).contains(&turn) {
        return Err("invalid tactical state length");
    }
    let mut pieces = Vec::with_capacity(count);
    let mut stacks = vec![Vec::new(); board.cells.len()];
    for id in 0..count {
        let row = &input[id * 8..(id + 1) * 8];
        if !(0..=5).contains(&row[0])
            || !(1..=2).contains(&row[1])
            || (id < placed_count
                && (row[2] < 0
                    || row[2] as usize >= board.cells.len()
                    || !(0..=5).contains(&row[3])
                    || row[5..8]
                        .iter()
                        .any(|&cell| cell < 0 || cell as usize >= board.cells.len())))
            || (id >= placed_count && row[2] != -1)
        {
            return Err("invalid tactical piece");
        }
        let cells = if id < placed_count {
            [row[5] as usize, row[6] as usize, row[7] as usize]
        } else {
            [0; 3]
        };
        pieces.push(Piece {
            kind: row[0] as usize,
            owner: row[1] as u8,
            anchor: if id < placed_count {
                Some(row[2] as usize)
            } else {
                None
            },
            orientation: row[3].max(0) as usize,
            level: row[4],
            cells,
        });
        if id < placed_count {
            for cell in cells {
                stacks[cell].push(id);
            }
        }
    }
    for stack in &mut stacks {
        stack.sort_by_key(|&id| pieces[id].level);
    }
    Ok(State {
        pieces,
        placed: (0..placed_count).collect(),
        reserves: [
            (placed_count..placed_count + white_count).collect(),
            (placed_count + white_count..count).collect(),
        ],
        stacks,
        turn,
        result: None,
        last: None,
    })
}
