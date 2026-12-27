mod board;
mod movegen;
mod search;
mod tactical;

use board::Board;
use std::sync::OnceLock;

const HEADER: usize = 8;
const PIECE_WORDS: usize = 6;
const CANDIDATE_WORDS: usize = 7;
const OUTPUT_WORDS: usize = 12;

struct Piece {
    id: i32,
    owner: u8,
    level: i32,
    cells: [usize; 3],
}

struct Route {
    best: u16,
    from_start: Vec<u16>,
    from_end: Vec<u16>,
}

struct Surface {
    owners: Vec<u8>,
    levels: Vec<i32>,
    ids: Vec<i32>,
    routes: [Option<[Route; 3]>; 2],
}

fn step(owner: u8, player: u8) -> u16 {
    if owner == player {
        0
    } else if owner == 0 {
        1
    } else {
        3
    }
}

struct PathScratch {
    distances: Vec<u16>,
    buckets: [Vec<usize>; 64],
}

impl PathScratch {
    fn new(size: usize) -> Self {
        Self {
            distances: vec![64; size],
            buckets: std::array::from_fn(|_| Vec::new()),
        }
    }

    fn reset(&mut self) {
        self.distances.fill(64);
        for bucket in &mut self.buckets {
            bucket.clear();
        }
    }

    fn add(&mut self, cell: usize, cost: u16) {
        self.distances[cell] = cost;
        self.buckets[cost as usize].push(cell);
    }

    fn shortest(&mut self, board: &Board, owners: &[u8], player: u8, side: usize) -> u16 {
        self.reset();
        for &cell in &board.starts[side] {
            self.add(cell, 0);
        }
        for cost in 0..64 {
            let mut offset = 0;
            while offset < self.buckets[cost].len() {
                let cell = self.buckets[cost][offset];
                offset += 1;
                if self.distances[cell] != cost as u16 {
                    continue;
                }
                if board.targets[side][cell] {
                    return cost as u16;
                }
                for &neighbor in &board.neighbors[cell] {
                    let next = cost as u16 + step(owners[neighbor], player);
                    if next < self.distances[neighbor] {
                        self.add(neighbor, next);
                    }
                }
            }
        }
        unreachable!("board sides must be connected")
    }

    fn approaches(
        &mut self,
        board: &Board,
        owners: &[u8],
        player: u8,
        side: usize,
        start: bool,
    ) -> Vec<u16> {
        self.reset();
        let mut result = vec![64; owners.len()];
        for cell in 0..owners.len() {
            let selected = if start {
                board.starts[side].contains(&cell)
            } else {
                board.targets[side][cell]
            };
            if selected {
                result[cell] = 0;
                self.add(cell, if start { 0 } else { step(owners[cell], player) });
            }
        }
        for cost in 0..64 {
            let mut offset = 0;
            while offset < self.buckets[cost].len() {
                let cell = self.buckets[cost][offset];
                offset += 1;
                if self.distances[cell] != cost as u16 {
                    continue;
                }
                for &neighbor in &board.neighbors[cell] {
                    result[neighbor] = result[neighbor].min(cost as u16);
                    let next = cost as u16 + step(owners[neighbor], player);
                    if next < self.distances[neighbor] {
                        self.add(neighbor, next);
                    }
                }
            }
        }
        result
    }
}

fn routes(board: &Board, owners: &[u8], player: u8, scratch: &mut PathScratch) -> [Route; 3] {
    std::array::from_fn(|side| Route {
        best: scratch.shortest(board, owners, player, side),
        from_start: scratch.approaches(board, owners, player, side, true),
        from_end: scratch.approaches(board, owners, player, side, false),
    })
}

fn costs_after(
    board: &Board,
    surface: &mut Surface,
    next: &[u8],
    cells: [usize; 3],
    actor: u8,
    player: u8,
    scratch: &mut PathScratch,
) -> [u16; 3] {
    let index = (player - 1) as usize;
    let routes = surface.routes[index]
        .get_or_insert_with(|| routes(board, &surface.owners, player, scratch));
    std::array::from_fn(|side| {
        let route = &routes[side];
        if actor == player {
            let from_start = cells
                .iter()
                .map(|&cell| route.from_start[cell])
                .min()
                .unwrap();
            let from_end = cells
                .iter()
                .map(|&cell| route.from_end[cell])
                .min()
                .unwrap();
            route.best.min(from_start + from_end)
        } else {
            let blocks = cells.iter().any(|&cell| {
                let cost = if board.starts[side].contains(&cell) {
                    0
                } else {
                    step(surface.owners[cell], player)
                };
                route.from_start[cell] + cost + route.from_end[cell] <= route.best
            });
            if blocks {
                scratch.shortest(board, next, player, side)
            } else {
                route.best
            }
        }
    })
}

fn score(input: &[i32], output: &mut [i32]) -> Result<(), &'static str> {
    if input.len() < HEADER
        || input[0] != 1
        || !(1..=2).contains(&input[1])
        || !(1..=2).contains(&input[2])
        || input[3..8].iter().any(|&x| x < 0)
    {
        return Err("invalid header");
    }
    let actor = input[1] as u8;
    let perspective = input[2] as u8;
    let opponent = 3 - perspective;
    let piece_count = input[5] as usize;
    let surface_count = input[6] as usize;
    let candidate_count = input[7] as usize;
    static BOARD: OnceLock<Board> = OnceLock::new();
    let board = BOARD.get_or_init(Board::new);
    let board_size = board.neighbors.len();
    let mut scratch = PathScratch::new(board_size);
    let expected = HEADER
        + piece_count * PIECE_WORDS
        + surface_count * board_size * 3
        + candidate_count * CANDIDATE_WORDS;
    if input.len() != expected || output.len() != candidate_count * OUTPUT_WORDS {
        return Err("invalid input length");
    }
    let mut offset = HEADER;
    let mut pieces = Vec::with_capacity(piece_count);
    for _ in 0..piece_count {
        let row = &input[offset..offset + PIECE_WORDS];
        if row[0] <= 0
            || !(1..=2).contains(&row[1])
            || row[3..6]
                .iter()
                .any(|&cell| cell < 0 || cell as usize >= board_size)
        {
            return Err("invalid piece");
        }
        pieces.push(Piece {
            id: row[0],
            owner: row[1] as u8,
            level: row[2],
            cells: [row[3] as usize, row[4] as usize, row[5] as usize],
        });
        offset += PIECE_WORDS;
    }
    let mut surfaces = Vec::with_capacity(surface_count);
    for _ in 0..surface_count {
        let owners = &input[offset..offset + board_size];
        if owners.iter().any(|&owner| !(0..=2).contains(&owner)) {
            return Err("invalid surface");
        }
        surfaces.push(Surface {
            owners: owners.iter().map(|&owner| owner as u8).collect(),
            levels: input[offset + board_size..offset + board_size * 2].to_vec(),
            ids: input[offset + board_size * 2..offset + board_size * 3].to_vec(),
            routes: [None, None],
        });
        offset += board_size * 3;
    }
    for index in 0..candidate_count {
        let row = &input[offset..offset + CANDIDATE_WORDS];
        offset += CANDIDATE_WORDS;
        if row[0] < 0
            || row[0] as usize >= surface_count
            || row[1] <= 0
            || row[2..5]
                .iter()
                .any(|&cell| cell < 0 || cell as usize >= board_size)
            || !(0..=2).contains(&row[5])
            || !(0..=1).contains(&row[6])
        {
            return Err("invalid candidate");
        }
        let out = &mut output[index * OUTPUT_WORDS..(index + 1) * OUTPUT_WORDS];
        let mut remaining = [input[3], input[4]];
        if row[6] == 1 {
            remaining[(actor - 1) as usize] -= 1;
        }
        if remaining.iter().any(|&count| count <= 0) {
            out[0] = 0;
            continue;
        }
        let surface = &mut surfaces[row[0] as usize];
        let cells = [row[2] as usize, row[3] as usize, row[4] as usize];
        let punct = cells[row[5] as usize];
        let level = if surface.owners[punct] != 0 {
            surface.levels[punct] + 1
        } else {
            0
        };
        let mut owners = surface.owners.clone();
        let mut levels = surface.levels.clone();
        let mut ids = surface.ids.clone();
        for &cell in &cells {
            owners[cell] = actor;
            levels[cell] = level;
            ids[cell] = row[1];
        }
        let mut own = costs_after(
            board,
            surface,
            &owners,
            cells,
            actor,
            perspective,
            &mut scratch,
        );
        let mut other = costs_after(
            board,
            surface,
            &owners,
            cells,
            actor,
            opponent,
            &mut scratch,
        );
        if own.contains(&0) || other.contains(&0) {
            out[0] = 0;
            continue;
        }
        own.sort();
        other.sort();
        let (mut center, mut stacking, mut elevated) = (0, 0, 0);
        for cell in 0..board_size {
            if owners[cell] == 0 {
                continue;
            }
            let sign = if owners[cell] == perspective { 1 } else { -1 };
            if board.center[cell] {
                center += sign;
            }
            stacking += sign * levels[cell];
            if levels[cell] > 0 {
                elevated += sign;
            }
        }
        let (mut mobility, mut movable_elevated) = (0, 0);
        for piece in &pieces {
            if piece.id == row[1] || piece.cells.iter().any(|&cell| ids[cell] != piece.id) {
                continue;
            }
            let sign = if piece.owner == perspective { 1 } else { -1 };
            mobility += sign;
            if piece.level > 0 {
                movable_elevated += sign;
            }
        }
        let sign = if actor == perspective { 1 } else { -1 };
        mobility += sign;
        if level > 0 {
            movable_elevated += sign;
        }
        out.copy_from_slice(&[
            1,
            own[0] as i32,
            own[1] as i32,
            own[2] as i32,
            other[0] as i32,
            other[1] as i32,
            other[2] as i32,
            center,
            mobility,
            stacking,
            elevated,
            movable_elevated,
        ]);
    }
    Ok(())
}

fn score_threats(input: &[i32], output: &mut [i32]) -> Result<(), &'static str> {
    if input.len() < 6
        || input[0] != 1
        || !(1..=2).contains(&input[1])
        || input[2..6].iter().any(|&value| value < 0)
    {
        return Err("invalid threat header");
    }
    let player = input[1] as u8;
    let surface_count = input[4] as usize;
    let candidate_count = input[5] as usize;
    static BOARD: OnceLock<Board> = OnceLock::new();
    let board = BOARD.get_or_init(Board::new);
    let size = board.neighbors.len();
    if input.len() != 6 + surface_count * size + candidate_count * 5
        || output.len() != candidate_count * 3
    {
        return Err("invalid threat input length");
    }
    let mut surfaces = Vec::with_capacity(surface_count);
    let mut offset = 6;
    for _ in 0..surface_count {
        let surface = &input[offset..offset + size];
        if surface.iter().any(|&owner| !(0..=2).contains(&owner)) {
            return Err("invalid threat surface");
        }
        surfaces.push(surface.iter().map(|&owner| owner as u8).collect::<Vec<_>>());
        offset += size;
    }
    let mut scratch = PathScratch::new(size);
    for index in 0..candidate_count {
        let row = &input[offset..offset + 5];
        offset += 5;
        if row[0] < 0
            || row[0] as usize >= surface_count
            || row[1..4]
                .iter()
                .any(|&cell| cell < 0 || cell as usize >= size)
            || !(0..=1).contains(&row[4])
        {
            return Err("invalid threat candidate");
        }
        let out = &mut output[index * 3..index * 3 + 3];
        let mut owners = surfaces[row[0] as usize].clone();
        for &cell in &row[1..4] {
            owners[cell as usize] = player;
        }
        let winner = if board.connected(&owners, 1) {
            1
        } else if board.connected(&owners, 2) {
            2
        } else {
            0
        };
        if winner != 0 {
            if winner == player {
                out.copy_from_slice(&[1, -1, -1]);
            }
            continue;
        }
        let reserve_ended =
            input[2] == 0 || input[3] == 0 || (row[4] == 1 && input[1 + player as usize] == 1);
        if reserve_ended {
            let mut center = [0; 3];
            for (cell, &owner) in owners.iter().enumerate() {
                if board.center[cell] {
                    center[owner as usize] += 1;
                }
            }
            let winner = if center[1] > center[2] {
                1
            } else if center[2] > center[1] {
                2
            } else {
                0
            };
            if winner == player {
                out.copy_from_slice(&[1, -1, -1]);
            }
            continue;
        }
        let costs = [
            scratch.shortest(board, &owners, player, 0),
            scratch.shortest(board, &owners, player, 1),
            scratch.shortest(board, &owners, player, 2),
        ];
        out.copy_from_slice(&[
            1,
            *costs.iter().min().unwrap() as i32,
            costs.iter().sum::<u16>() as i32,
        ]);
    }
    Ok(())
}

#[no_mangle]
pub extern "C" fn allocate(words: usize) -> *mut i32 {
    Box::into_raw(vec![0i32; words].into_boxed_slice()) as *mut i32
}

#[no_mangle]
pub unsafe extern "C" fn release(pointer: *mut i32, words: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
        pointer, words,
    )));
}

#[no_mangle]
pub unsafe extern "C" fn rank(pointer: *mut i32, input_words: usize, output_words: usize) -> i32 {
    let input = std::slice::from_raw_parts(pointer, input_words);
    let output = std::slice::from_raw_parts_mut(pointer.add(input_words), output_words);
    match score(input, output) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

#[no_mangle]
pub unsafe extern "C" fn rank_threats(
    pointer: *mut i32,
    input_words: usize,
    output_words: usize,
) -> i32 {
    let input = std::slice::from_raw_parts(pointer, input_words);
    let output = std::slice::from_raw_parts_mut(pointer.add(input_words), output_words);
    match score_threats(input, output) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

#[no_mangle]
pub unsafe extern "C" fn generate_moves(
    pointer: *mut i32,
    input_words: usize,
    output_words: usize,
) -> i32 {
    let input = std::slice::from_raw_parts(pointer, input_words);
    let output = std::slice::from_raw_parts_mut(pointer.add(input_words), output_words);
    match movegen::generate(input, output) {
        Ok(count) => count as i32,
        Err(_) => -1,
    }
}

#[no_mangle]
pub unsafe extern "C" fn tactics(
    pointer: *mut i32,
    input_words: usize,
    output_words: usize,
) -> i32 {
    let input = std::slice::from_raw_parts(pointer, input_words);
    let output = std::slice::from_raw_parts_mut(pointer.add(input_words), output_words);
    match tactical::run(input, output) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

#[no_mangle]
pub unsafe extern "C" fn create_search(
    input: *const i32,
    input_words: usize,
    model: *const f64,
    model_words: usize,
    weights: *const f64,
    weight_words: usize,
) -> *mut search::Search {
    if weight_words % 2 != 0 {
        return std::ptr::null_mut();
    }
    let pairs: Vec<(usize, f64)> = std::slice::from_raw_parts(weights, weight_words)
        .chunks_exact(2)
        .map(|pair| (pair[0] as usize, pair[1]))
        .collect();
    match search::create(
        std::slice::from_raw_parts(input, input_words),
        std::slice::from_raw_parts(model, model_words),
        &pairs,
    ) {
        Ok(search) => Box::into_raw(Box::new(search)),
        Err(_) => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub unsafe extern "C" fn release_search(pointer: *mut search::Search) {
    drop(Box::from_raw(pointer));
}

#[no_mangle]
pub unsafe extern "C" fn reset_search(pointer: *mut search::Search) {
    (*pointer).reset();
}

#[no_mangle]
pub unsafe extern "C" fn search_iterations(
    pointer: *mut search::Search,
    actions: *const i32,
    count: usize,
    max_depth: usize,
    output: *mut f64,
    output_words: usize,
) -> i32 {
    if output_words < 4 || count == 0 {
        return 1;
    }
    let rows = std::slice::from_raw_parts(actions, count * 4);
    if rows
        .chunks_exact(4)
        .any(|row| !(0..=1).contains(&row[0]) || row[1..4].iter().any(|&value| value < 0))
    {
        return 1;
    }
    let actions: Vec<tactical::Action> = rows
        .chunks_exact(4)
        .map(|row| tactical::Action {
            moving: row[0] != 0,
            piece: row[1] as usize,
            anchor: row[2] as usize,
            orientation: row[3] as usize,
        })
        .collect();
    match (*pointer).iterate(
        &actions,
        max_depth,
        std::slice::from_raw_parts_mut(output, output_words),
    ) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

#[no_mangle]
pub unsafe extern "C" fn search_root(
    pointer: *mut search::Search,
    moving: i32,
    piece: usize,
    anchor: usize,
    orientation: usize,
    depth: usize,
    alpha: f64,
    beta: f64,
    ply: usize,
    output: *mut f64,
    output_words: usize,
) -> i32 {
    if output_words < 4 || !(0..=1).contains(&moving) {
        return 1;
    }
    let action = tactical::Action {
        moving: moving != 0,
        piece,
        anchor,
        orientation,
    };
    match (*pointer).run(
        action,
        depth,
        alpha,
        beta,
        ply,
        std::slice::from_raw_parts_mut(output, output_words),
    ) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

#[no_mangle]
pub extern "C" fn allocate_f64(words: usize) -> *mut f64 {
    Box::into_raw(vec![0f64; words].into_boxed_slice()) as *mut f64
}

#[no_mangle]
pub unsafe extern "C" fn release_f64(pointer: *mut f64, words: usize) {
    drop(Box::from_raw(std::ptr::slice_from_raw_parts_mut(
        pointer, words,
    )));
}

#[no_mangle]
pub unsafe extern "C" fn predict(pointer: *const f64, words: usize) -> f64 {
    let data = std::slice::from_raw_parts(pointer, words);
    let mut values = data[..14].to_vec();
    let layers = data[14] as usize;
    let mut offset = 15;
    for _ in 0..layers {
        let width = data[offset] as usize;
        offset += 1;
        let biases = &data[offset..offset + width];
        offset += width;
        let mut next = Vec::with_capacity(width);
        for &bias in biases {
            let mut activation = bias;
            for &value in &values {
                activation += data[offset] * value;
                offset += 1;
            }
            next.push(if activation.is_nan() {
                f64::NAN
            } else if activation > 0.0 {
                activation
            } else {
                0.0
            });
        }
        values = next;
    }
    let mut result = data[offset];
    offset += 1;
    for value in values {
        result += value * data[offset];
        offset += 1;
    }
    result
}
