use crate::board::Board;
use crate::movegen;
use crate::tactical::{self, Action, State};
use crate::{score, PathScratch};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::OnceLock;

const WIN: f64 = 100000.0;

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "env")]
extern "C" {
    fn sample_anchors(owners: *const i32, anchors: *mut i32) -> usize;
    fn random_values(values: *mut f64, count: usize);
}

#[cfg(not(target_arch = "wasm32"))]
unsafe fn sample_anchors(_: *const i32, _: *mut i32) -> usize {
    panic!("search requires the WebAssembly host")
}

#[cfg(not(target_arch = "wasm32"))]
unsafe fn random_values(_: *mut f64, _: usize) {
    panic!("search requires the WebAssembly host")
}

#[derive(Clone)]
struct Entry {
    score: f64,
    line: Vec<Action>,
    flag: u8,
}

struct Ranked {
    action: Action,
    initial: f64,
    neural: f64,
    terminal: bool,
}

pub struct Search {
    board: &'static Board,
    root: State,
    player: u8,
    width: usize,
    limit: usize,
    check_wins: bool,
    heuristic_width: usize,
    weights: Vec<(usize, f64)>,
    model: Vec<f64>,
    nodes: usize,
    table: HashMap<(usize, usize, State), Entry>,
}

fn features(row: &[i32], state: &State, player: u8, action: Option<Action>) -> [f64; 14] {
    let mut remaining = [state.reserves[0].len(), state.reserves[1].len()];
    if let Some(action) = action {
        if !action.moving {
            remaining[(state.turn - 1) as usize] -= 1;
        }
    }
    let own = remaining[(player - 1) as usize] as f64;
    let other = remaining[(2 - player) as usize] as f64;
    let center = row[7] as f64 / 19.0;
    [
        (row[4] + row[5] + row[6]) as f64 / 40.0,
        (row[1] + row[2] + row[3]) as f64 / 40.0,
        center,
        row[8] as f64 / 18.0,
        row[9] as f64 / 324.0,
        row[4] as f64 / 40.0,
        row[5] as f64 / 40.0,
        row[1] as f64 / 40.0,
        row[2] as f64 / 40.0,
        row[10] as f64 / state.stacks.len() as f64,
        row[11] as f64 / 18.0,
        (own - other) / 18.0,
        center * own / 18.0,
        center * other / 18.0,
    ]
}

impl Search {
    fn predict(&self, input: &[f64; 14]) -> f64 {
        let mut values = input.to_vec();
        let layers = self.model[0] as usize;
        let mut offset = 1;
        for _ in 0..layers {
            let width = self.model[offset] as usize;
            offset += 1;
            let biases = &self.model[offset..offset + width];
            offset += width;
            let mut next = Vec::with_capacity(width);
            for &bias in biases {
                let mut activation = bias;
                for &value in &values {
                    activation += self.model[offset] * value;
                    offset += 1;
                }
                next.push(activation.max(0.0));
            }
            values = next;
        }
        let mut result = self.model[offset];
        offset += 1;
        for value in values {
            result += value * self.model[offset];
            offset += 1;
        }
        assert!(result.is_finite(), "non-finite neural score");
        result.clamp(-WIN + 100.0, WIN - 100.0)
    }

    fn position_features(&self, state: &State) -> [f64; 14] {
        let surface = state.surface(None);
        let mut scratch = PathScratch::new(self.board.cells.len());
        let mut own: Vec<i32> = (0..3)
            .map(|side| scratch.shortest(self.board, &surface.owners, self.player, side) as i32)
            .collect();
        let mut other: Vec<i32> = (0..3)
            .map(|side| scratch.shortest(self.board, &surface.owners, 3 - self.player, side) as i32)
            .collect();
        own.sort();
        other.sort();
        let mut row = [0; 12];
        row[1..4].copy_from_slice(&own);
        row[4..7].copy_from_slice(&other);
        for cell in 0..surface.owners.len() {
            let owner = surface.owners[cell];
            if owner == 0 {
                continue;
            }
            let sign = if owner == self.player { 1 } else { -1 };
            if self.board.center[cell] {
                row[7] += sign;
            }
            row[9] += sign * surface.levels[cell];
            if surface.levels[cell] > 0 {
                row[10] += sign;
            }
        }
        for &id in &state.placed {
            if state.movable(id) {
                let piece = &state.pieces[id];
                let sign = if piece.owner == self.player { 1 } else { -1 };
                row[8] += sign;
                if piece.level > 0 {
                    row[11] += sign;
                }
            }
        }
        features(&row, state, self.player, None)
    }

    fn heuristic(&self, state: &State) -> f64 {
        let surface = state.surface(None);
        let mut elevated = 0;
        let mut central = 0;
        for cell in 0..surface.owners.len() {
            let owner = surface.owners[cell];
            if owner == 0 {
                continue;
            }
            let sign = if owner == self.player { 1 } else { -1 };
            if surface.levels[cell] > 0 {
                elevated += sign;
            }
            if self.board.center[cell] {
                central += sign;
            }
        }
        let mut coverable = [0i32; 2];
        if self.weights.iter().any(|&(kind, _)| kind == 1) {
            for player in 1..=2 {
                if !surface
                    .owners
                    .iter()
                    .enumerate()
                    .any(|(cell, &owner)| owner != 0 && owner != player && surface.levels[cell] > 0)
                {
                    continue;
                }
                let mut covered = vec![false; surface.owners.len()];
                for action in state.moving_actions(self.board, player) {
                    for cell in state.cells(self.board, action).unwrap() {
                        if surface.owners[cell] != 0
                            && surface.owners[cell] != player
                            && surface.levels[cell] > 0
                        {
                            covered[cell] = true;
                        }
                    }
                }
                coverable[(player - 1) as usize] = covered.iter().filter(|&&v| v).count() as i32;
            }
        }
        let white = state.reserves[0].len() as f64;
        let black = state.reserves[1].len() as f64;
        let values = [
            elevated as f64 * ((white + black) / 36.0 - 0.6).max(0.0),
            (if self.player == 1 { 1 } else { -1 }) as f64 * (coverable[1] - coverable[0]) as f64,
            central as f64 * (1.0 - white.min(black) / 8.0).max(0.0),
        ];
        let mut result = 0.0;
        for &(kind, weight) in &self.weights {
            result += values[kind] * weight;
        }
        result
    }

    fn adjusted(&self, value: f64, state: &State) -> f64 {
        let result = if self.weights.is_empty() {
            value
        } else {
            value + self.heuristic(state)
        };
        assert!(result.is_finite(), "non-finite position score");
        result.clamp(-WIN + 100.0, WIN - 100.0)
    }

    fn terminal(&self, state: &State, ply: usize) -> Option<f64> {
        state.result.map(|winner| {
            if winner == self.player {
                WIN - ply as f64
            } else if winner != 0 {
                -WIN + ply as f64
            } else {
                0.0
            }
        })
    }

    fn moves(&self, state: &State) -> Vec<Action> {
        let surface = state.surface(None);
        let owners: Vec<i32> = surface.owners.iter().map(|&v| v as i32).collect();
        let mut anchors = vec![0i32; owners.len()];
        let count = unsafe { sample_anchors(owners.as_ptr(), anchors.as_mut_ptr()) };
        assert!(count <= anchors.len(), "invalid sampled anchors");
        anchors.truncate(count);
        let representatives = state.representatives(state.turn);
        let moving: Vec<usize> = state
            .placed
            .iter()
            .copied()
            .filter(|&id| state.pieces[id].owner == state.turn && state.movable(id))
            .collect();
        let mut input = vec![
            1,
            state.turn as i32,
            0,
            count as i32,
            representatives.len() as i32,
            moving.len() as i32,
        ];
        input.extend(anchors);
        input.extend(
            representatives
                .iter()
                .map(|&id| state.pieces[id].kind as i32),
        );
        input.extend(owners);
        input.extend(surface.levels);
        for &id in &moving {
            let piece = &state.pieces[id];
            let lifted = state.surface(Some(id));
            input.push(piece.anchor.unwrap() as i32);
            input.push(piece.kind as i32);
            input.extend(lifted.owners.iter().map(|&v| v as i32));
            input.extend(lifted.levels);
        }
        let mut output = vec![0; 700 * 4];
        let count = movegen::generate(&input, &mut output).expect("invalid generated search input");
        output[..count * 4]
            .chunks_exact(4)
            .map(|row| Action {
                moving: row[0] != 0,
                piece: if row[0] != 0 {
                    moving[row[1] as usize]
                } else {
                    representatives[row[1] as usize]
                },
                anchor: row[2] as usize,
                orientation: row[3] as usize,
            })
            .collect()
    }

    fn ranked(&self, state: &State, ply: usize) -> Vec<Ranked> {
        let actions = self.moves(state);
        if actions.is_empty() {
            return Vec::new();
        }
        let mut surface_indices = HashMap::new();
        let mut surfaces = Vec::new();
        let mut rows = Vec::new();
        for &action in &actions {
            let ignored = if action.moving {
                Some(action.piece)
            } else {
                None
            };
            let surface_index = *surface_indices.entry(ignored).or_insert_with(|| {
                let index = surfaces.len();
                let surface = state.surface(ignored);
                let mut row: Vec<i32> = surface.owners.iter().map(|&v| v as i32).collect();
                row.extend(surface.levels);
                row.extend(state.stacks.iter().map(|stack| {
                    stack
                        .iter()
                        .rev()
                        .find(|&&id| Some(id) != ignored)
                        .map_or(0, |&id| id as i32 + 1)
                }));
                surfaces.push(row);
                index
            });
            let cells = state.cells(self.board, action).unwrap();
            rows.extend([
                surface_index as i32,
                action.piece as i32 + 1,
                cells[0] as i32,
                cells[1] as i32,
                cells[2] as i32,
                movegen::PUNCT[state.pieces[action.piece].kind] as i32,
                (!action.moving) as i32,
            ]);
        }
        let mut input = vec![
            1,
            state.turn as i32,
            self.player as i32,
            state.reserves[0].len() as i32,
            state.reserves[1].len() as i32,
            state.placed.len() as i32,
            surfaces.len() as i32,
            actions.len() as i32,
        ];
        for &id in &state.placed {
            let piece = &state.pieces[id];
            input.extend([
                id as i32 + 1,
                piece.owner as i32,
                piece.level,
                piece.cells[0] as i32,
                piece.cells[1] as i32,
                piece.cells[2] as i32,
            ]);
        }
        for surface in surfaces {
            input.extend(surface);
        }
        input.extend(rows);
        let mut output = vec![0; actions.len() * 12];
        score(&input, &mut output).expect("invalid search scoring input");
        let mut feature_rows = Vec::with_capacity(actions.len());
        for (index, &action) in actions.iter().enumerate() {
            let row = &output[index * 12..index * 12 + 12];
            if row[0] != 0 {
                feature_rows.push((Some(features(row, state, self.player, Some(action))), None));
            } else {
                let mut next = state.clone();
                assert!(next.apply(self.board, action, state.turn));
                let terminal = self.terminal(&next, ply);
                let value = if next.result != Some(1) && next.result != Some(2) {
                    Some(self.position_features(&next))
                } else {
                    None
                };
                feature_rows.push((value, terminal));
            }
        }
        let mut randomness =
            vec![0.0; feature_rows.iter().filter(|(row, _)| row.is_some()).count()];
        unsafe { random_values(randomness.as_mut_ptr(), randomness.len()) };
        let mut random_index = 0;
        let mut ranked = Vec::with_capacity(actions.len());
        for (action, (row, terminal)) in actions.into_iter().zip(feature_rows) {
            let (initial, neural) = if let Some(row) = row {
                let initial = row[0] * 400.0 - row[1] * 400.0
                    + row[2] * 19.0 * 0.08
                    + row[3] * 18.0 * 0.0
                    + row[4] * 324.0 * 0.0
                    + randomness[random_index] * 0.4;
                random_index += 1;
                (initial, terminal.unwrap_or_else(|| self.predict(&row)))
            } else {
                let value = terminal.unwrap();
                (if value > 0.0 { WIN } else { -WIN }, value)
            };
            ranked.push(Ranked {
                action,
                initial,
                neural,
                terminal: terminal.is_some(),
            });
        }
        ranked.sort_by(|a, b| b.initial.partial_cmp(&a.initial).unwrap_or(Ordering::Equal));
        let maximizing = state.turn == self.player;
        let compare = |a: &Ranked, b: &Ranked| {
            if maximizing {
                b.neural.partial_cmp(&a.neural)
            } else {
                a.neural.partial_cmp(&b.neural)
            }
            .unwrap_or(Ordering::Equal)
        };
        ranked.sort_by(compare);
        if !self.weights.is_empty() {
            let end = self.heuristic_width.min(ranked.len());
            for move_ in &mut ranked[..end] {
                if !move_.terminal {
                    let mut next = state.clone();
                    assert!(next.apply(self.board, move_.action, state.turn));
                    move_.neural = self.adjusted(move_.neural, &next);
                }
            }
            ranked[..end].sort_by(compare);
        }
        ranked
    }

    fn search(
        &mut self,
        state: &State,
        depth: usize,
        mut alpha: f64,
        mut beta: f64,
        ply: usize,
    ) -> Option<(f64, Vec<Action>)> {
        if let Some(score) = self.terminal(state, ply) {
            return Some((score, Vec::new()));
        }
        if self.nodes >= self.limit {
            return None;
        }
        if depth == 0 {
            return Some((
                self.adjusted(self.predict(&self.position_features(state)), state),
                Vec::new(),
            ));
        }
        let key = (depth, ply, state.clone());
        let (original_alpha, original_beta) = (alpha, beta);
        if let Some(cached) = self.table.get(&key) {
            if cached.flag == 0 {
                return Some((cached.score, cached.line.clone()));
            }
            if cached.flag == 1 {
                alpha = alpha.max(cached.score);
            } else {
                beta = beta.min(cached.score);
            }
            if alpha >= beta {
                return Some((cached.score, cached.line.clone()));
            }
        }
        self.nodes += 1;
        if self.check_wins {
            if let Some(action) = state.immediate(self.board, state.turn) {
                let value = if state.turn == self.player {
                    WIN - ply as f64 - 1.0
                } else {
                    -WIN + ply as f64 + 1.0
                };
                return Some((value, vec![action]));
            }
        }
        let moves = self.ranked(state, ply + 1);
        if moves.is_empty() {
            return Some((
                self.adjusted(self.predict(&self.position_features(state)), state),
                Vec::new(),
            ));
        }
        let maximizing = state.turn == self.player;
        let mut best = if maximizing {
            f64::NEG_INFINITY
        } else {
            f64::INFINITY
        };
        let mut line = Vec::new();
        for move_ in moves.into_iter().take(self.width) {
            let mut next = state.clone();
            assert!(next.apply(self.board, move_.action, state.turn));
            let (value, child) = self.search(&next, depth - 1, alpha, beta, ply + 1)?;
            if if maximizing {
                value > best
            } else {
                value < best
            } {
                best = value;
                line = vec![move_.action];
                line.extend(child);
            }
            if maximizing {
                alpha = alpha.max(best);
            } else {
                beta = beta.min(best);
            }
            if alpha >= beta {
                break;
            }
        }
        self.table.insert(
            key,
            Entry {
                score: best,
                line: line.clone(),
                flag: if best <= original_alpha {
                    2
                } else if best >= original_beta {
                    1
                } else {
                    0
                },
            },
        );
        Some((best, line))
    }
}

pub(crate) fn create(
    input: &[i32],
    model: &[f64],
    weights: &[(usize, f64)],
) -> Result<Search, &'static str> {
    if input.len() < 9
        || input[..9].iter().any(|&v| v < 0)
        || !(1..=2).contains(&input[0])
        || !(1..=2).contains(&input[4])
        || input[5] == 0
        || input[6] == 0
        || input[8] == 0
        || model.is_empty()
        || weights
            .iter()
            .any(|&(kind, value)| kind > 2 || !value.is_finite())
    {
        return Err("invalid search header");
    }
    static BOARD: OnceLock<Board> = OnceLock::new();
    let board = BOARD.get_or_init(Board::new);
    let state = tactical::parse_state(
        board,
        &input[9..],
        input[1] as usize,
        input[2] as usize,
        input[3] as usize,
        input[0] as u8,
    )?;
    Ok(Search {
        board,
        root: state,
        player: input[4] as u8,
        width: input[5] as usize,
        limit: input[6] as usize,
        check_wins: input[7] != 0,
        heuristic_width: input[8] as usize,
        weights: weights.to_vec(),
        model: model.to_vec(),
        nodes: 0,
        table: HashMap::new(),
    })
}

impl Search {
    pub(crate) fn reset(&mut self) {
        self.nodes = 0;
        self.table.clear();
    }

    pub(crate) fn iterate(
        &mut self,
        actions: &[Action],
        max_depth: usize,
        output: &mut [f64],
    ) -> Result<(), &'static str> {
        let mut states = Vec::with_capacity(actions.len());
        for &action in actions {
            let mut state = self.root.clone();
            if action.piece >= state.pieces.len()
                || action.anchor >= self.board.cells.len()
                || action.orientation >= 6
                || !state.apply(self.board, action, self.root.turn)
            {
                return Err("invalid root action");
            }
            states.push(state);
        }
        output.fill(0.0);
        output[0] = -1.0;
        let mut offset = 4;
        for depth in 2..=max_depth {
            let mut alpha = f64::NEG_INFINITY;
            let mut best = None;
            let mut scores = Vec::new();
            for (index, state) in states.iter().enumerate() {
                let Some((score, _)) = self.search(state, depth - 1, alpha, f64::INFINITY, 1)
                else {
                    output[2] = self.nodes as f64;
                    return Ok(());
                };
                scores.push((index, score, score > alpha));
                if score > alpha {
                    alpha = score;
                    best = Some(index);
                }
            }
            if output.len() < offset + 2 + scores.len() * 3 {
                return Err("search output too small");
            }
            output[0] = best.ok_or("no root search result")? as f64;
            output[1] = depth as f64;
            output[3] += 1.0;
            output[offset] = depth as f64;
            output[offset + 1] = scores.len() as f64;
            offset += 2;
            for (index, score, exact) in scores {
                output[offset..offset + 3].copy_from_slice(&[
                    index as f64,
                    score,
                    exact as u8 as f64,
                ]);
                offset += 3;
            }
        }
        output[2] = self.nodes as f64;
        Ok(())
    }

    pub(crate) fn run(
        &mut self,
        action: Action,
        depth: usize,
        alpha: f64,
        beta: f64,
        ply: usize,
        output: &mut [f64],
    ) -> Result<(), &'static str> {
        let mut state = self.root.clone();
        if action.piece >= state.pieces.len()
            || action.anchor >= self.board.cells.len()
            || action.orientation >= 6
            || !state.apply(self.board, action, self.root.turn)
        {
            return Err("invalid root action");
        }
        let result = self.search(&state, depth, alpha, beta, ply);
        output.fill(0.0);
        output[1] = self.nodes as f64;
        if let Some((score, line)) = result {
            if output.len() < 4 + line.len() * 4 {
                return Err("search output too small");
            }
            output[0] = 1.0;
            output[2] = score;
            output[3] = line.len() as f64;
            for (index, action) in line.iter().enumerate() {
                let row = &mut output[4 + index * 4..8 + index * 4];
                row.copy_from_slice(&[
                    action.moving as u8 as f64,
                    action.piece as f64,
                    action.anchor as f64,
                    action.orientation as f64,
                ]);
            }
        }
        Ok(())
    }
}
