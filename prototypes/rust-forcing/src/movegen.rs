use crate::board::Board;
use std::sync::OnceLock;

pub(crate) const DIRECTIONS: [(i32, i32); 6] = [(1, 0), (0, 1), (-1, 1), (-1, 0), (0, -1), (1, -1)];
pub(crate) const PUNCT: [usize; 6] = [1, 0, 1, 0, 2, 0];

pub(crate) struct Surface {
    pub(crate) owners: Vec<u8>,
    pub(crate) levels: Vec<i32>,
}

#[derive(Clone, Copy)]
struct Action {
    moving: bool,
    piece: usize,
    anchor: usize,
    orientation: usize,
    cells: [usize; 3],
}

struct Moving {
    anchor: usize,
    kind: usize,
    surface: Surface,
}

pub(crate) type Footprints = Vec<Vec<[Option<[usize; 3]>; 6]>>;

fn footprints(board: &Board) -> Footprints {
    (0..6)
        .map(|kind| {
            let points = match kind {
                0 => [(-1, 0), (0, 0), (1, 0)],
                1 => [(0, 0), (1, 0), (2, 0)],
                2..=4 => {
                    let chain = [(0, 0), (1, 0), (1, 1)];
                    let punct = chain[PUNCT[kind]];
                    chain.map(|(q, r)| (q - punct.0, r - punct.1))
                }
                _ => [(0, 0), (1, 0), (0, 1)],
            };
            board
                .cells
                .iter()
                .map(|&(q, r)| {
                    std::array::from_fn(|orientation| {
                        let mut cells = [0; 3];
                        for (index, &(mut dq, mut dr)) in points.iter().enumerate() {
                            for _ in 0..orientation {
                                (dq, dr) = (-dr, dq + dr);
                            }
                            cells[index] = board.index(q + dq, r + dr)?;
                        }
                        Some(cells)
                    })
                })
                .collect()
        })
        .collect()
}

pub(crate) fn geometry(board: &Board) -> &'static Footprints {
    static FOOTPRINTS: OnceLock<Footprints> = OnceLock::new();
    FOOTPRINTS.get_or_init(|| footprints(board))
}

pub(crate) fn fits(
    board: &Board,
    surface: &Surface,
    cells: [usize; 3],
    kind: usize,
    player: u8,
    moving: bool,
) -> bool {
    if !moving {
        return cells
            .iter()
            .all(|&cell| !board.center[cell] && surface.owners[cell] == 0);
    }
    let punct = cells[PUNCT[kind]];
    if surface.owners[punct] == 0 {
        return cells.iter().all(|&cell| surface.owners[cell] == 0);
    }
    if surface.owners[punct] != player {
        return false;
    }
    let support = surface.levels[punct];
    cells.iter().enumerate().all(|(index, &cell)| {
        surface.levels[cell] == support
            || (kind != 5 && index == 1 && surface.levels[cell] < support)
    })
}

fn parse_surface(input: &[i32], offset: &mut usize, size: usize) -> Result<Surface, &'static str> {
    let owners = &input[*offset..*offset + size];
    if owners.iter().any(|&owner| !(0..=2).contains(&owner)) {
        return Err("invalid surface");
    }
    let levels = input[*offset + size..*offset + size * 2].to_vec();
    *offset += size * 2;
    Ok(Surface {
        owners: owners.iter().map(|&owner| owner as u8).collect(),
        levels,
    })
}

pub(crate) fn generate(input: &[i32], output: &mut [i32]) -> Result<usize, &'static str> {
    if input.len() < 6
        || input[0] != 1
        || !(1..=2).contains(&input[1])
        || !(0..=1).contains(&input[2])
        || input[3..6].iter().any(|&value| value < 0)
    {
        return Err("invalid header");
    }
    let player = input[1] as u8;
    let include_all = input[2] == 1;
    let anchor_count = input[3] as usize;
    let representative_count = input[4] as usize;
    let moving_count = input[5] as usize;
    static BOARD: OnceLock<Board> = OnceLock::new();
    let board = BOARD.get_or_init(Board::new);
    let footprints = geometry(board);
    let size = board.cells.len();
    let expected =
        6 + anchor_count + representative_count + size * 2 + moving_count * (2 + size * 2);
    if input.len() != expected || output.len() % 4 != 0 {
        return Err("invalid input length");
    }
    let mut offset = 6;
    let anchors = &input[offset..offset + anchor_count];
    if anchors
        .iter()
        .any(|&cell| cell < 0 || cell as usize >= size)
    {
        return Err("invalid anchor");
    }
    offset += anchor_count;
    let representatives = &input[offset..offset + representative_count];
    if representatives.iter().any(|&kind| !(0..=5).contains(&kind)) {
        return Err("invalid representative");
    }
    offset += representative_count;
    let base = parse_surface(input, &mut offset, size)?;
    let mut moving = Vec::with_capacity(moving_count);
    for _ in 0..moving_count {
        let anchor = input[offset];
        let kind = input[offset + 1];
        offset += 2;
        if anchor < 0 || anchor as usize >= size || !(0..=5).contains(&kind) {
            return Err("invalid moving piece");
        }
        moving.push(Moving {
            anchor: anchor as usize,
            kind: kind as usize,
            surface: parse_surface(input, &mut offset, size)?,
        });
    }
    let mut actions = Vec::new();
    for &anchor in anchors {
        let anchor = anchor as usize;
        for (piece, &kind) in representatives.iter().enumerate() {
            let kind = kind as usize;
            for orientation in 0..6 {
                if let Some(cells) = footprints[kind][anchor][orientation] {
                    if fits(board, &base, cells, kind, player, false) {
                        actions.push(Action {
                            moving: false,
                            piece,
                            anchor,
                            orientation,
                            cells,
                        });
                    }
                }
            }
        }
    }
    for (piece, item) in moving.iter().enumerate() {
        let (q, r) = board.cells[item.anchor];
        for (dq, dr) in DIRECTIONS {
            for distance in 1..=16 {
                let Some(anchor) = board.index(q + dq * distance, r + dr * distance) else {
                    break;
                };
                for orientation in 0..6 {
                    if let Some(cells) = footprints[item.kind][anchor][orientation] {
                        if fits(board, &item.surface, cells, item.kind, player, true) {
                            actions.push(Action {
                                moving: true,
                                piece,
                                anchor,
                                orientation,
                                cells,
                            });
                        }
                    }
                }
            }
        }
        for orientation in 0..6 {
            if let Some(cells) = footprints[item.kind][item.anchor][orientation] {
                if fits(board, &item.surface, cells, item.kind, player, true) {
                    actions.push(Action {
                        moving: true,
                        piece,
                        anchor: item.anchor,
                        orientation,
                        cells,
                    });
                }
            }
        }
    }
    if !include_all && actions.len() > 700 {
        let mut urgent = Vec::new();
        let mut rest = Vec::new();
        for action in actions {
            if action.moving
                && action
                    .cells
                    .iter()
                    .any(|&cell| base.owners[cell] == 3 - player)
            {
                urgent.push(action);
            } else {
                rest.push(action);
            }
        }
        urgent.truncate(200);
        let slots = 700 - urgent.len();
        if rest.len() > slots {
            for index in 0..slots {
                urgent.push(rest[index * rest.len() / slots]);
            }
        } else {
            urgent.extend(rest);
        }
        actions = urgent;
    }
    if output.len() < actions.len() * 4 {
        return Err("output too small");
    }
    for (index, action) in actions.iter().enumerate() {
        output[index * 4..index * 4 + 4].copy_from_slice(&[
            action.moving as i32,
            action.piece as i32,
            action.anchor as i32,
            action.orientation as i32,
        ]);
    }
    Ok(actions.len())
}
