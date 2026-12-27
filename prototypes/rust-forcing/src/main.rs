mod board;

use board::Board;
use std::cmp::Reverse;
use std::collections::BinaryHeap;
use std::io::{self, Read};

fn route_cost(board: &Board, owners: &[u8], player: u8, side: usize) -> u16 {
    let mut distances = vec![u16::MAX; owners.len()];
    let mut queue = BinaryHeap::new();
    for &cell in &board.starts[side] {
        distances[cell] = 0;
        queue.push(Reverse((0u16, cell)));
    }
    while let Some(Reverse((cost, cell))) = queue.pop() {
        if distances[cell] != cost {
            continue;
        }
        if board.targets[side][cell] {
            return cost;
        }
        for &neighbor in &board.neighbors[cell] {
            let step = if owners[neighbor] == player {
                0
            } else if owners[neighbor] == 0 {
                1
            } else {
                3
            };
            let next = cost + step;
            if next < distances[neighbor] {
                distances[neighbor] = next;
                queue.push(Reverse((next, neighbor)));
            }
        }
    }
    unreachable!("board sides must be connected")
}

fn read_number<T: std::str::FromStr>(
    input: &mut std::str::SplitWhitespace<'_>,
) -> Result<T, String> {
    input
        .next()
        .ok_or("incomplete input")?
        .parse()
        .map_err(|_| "invalid number".to_owned())
}

fn run() -> Result<(), String> {
    let mut text = String::new();
    io::stdin()
        .read_to_string(&mut text)
        .map_err(|error| error.to_string())?;
    let mut input = text.split_whitespace();
    let version: u8 = read_number(&mut input)?;
    let player: u8 = read_number(&mut input)?;
    let white_reserve: usize = read_number(&mut input)?;
    let black_reserve: usize = read_number(&mut input)?;
    let surface_count: usize = read_number(&mut input)?;
    let candidate_count: usize = read_number(&mut input)?;
    if version != 1 || !(1..=2).contains(&player) || surface_count == 0 {
        return Err("invalid header".to_owned());
    }
    let board = Board::new();
    let mut surfaces = Vec::with_capacity(surface_count);
    for _ in 0..surface_count {
        let mut surface = Vec::with_capacity(board.neighbors.len());
        for _ in 0..board.neighbors.len() {
            let owner: u8 = read_number(&mut input)?;
            if owner > 2 {
                return Err("invalid owner".to_owned());
            }
            surface.push(owner);
        }
        surfaces.push(surface);
    }
    let mut ranked = Vec::new();
    for index in 0..candidate_count {
        let surface: usize = read_number(&mut input)?;
        let cells: [usize; 3] = [
            read_number(&mut input)?,
            read_number(&mut input)?,
            read_number(&mut input)?,
        ];
        let placement: u8 = read_number(&mut input)?;
        if surface >= surface_count
            || cells.iter().any(|&cell| cell >= board.neighbors.len())
            || placement > 1
        {
            return Err("invalid candidate".to_owned());
        }
        let mut owners = surfaces[surface].clone();
        for cell in cells {
            owners[cell] = player;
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
                ranked.push((index, -1i32, -1i32));
            }
            continue;
        }
        let ends_by_reserve = white_reserve == 0
            || black_reserve == 0
            || (placement == 1
                && if player == 1 {
                    white_reserve == 1
                } else {
                    black_reserve == 1
                });
        if ends_by_reserve {
            let mut score = [0; 3];
            for (cell, &owner) in owners.iter().enumerate() {
                if board.center[cell] {
                    score[owner as usize] += 1;
                }
            }
            let winner = if score[1] > score[2] {
                1
            } else if score[2] > score[1] {
                2
            } else {
                0
            };
            if winner == player {
                ranked.push((index, -1, -1));
            }
            continue;
        }
        let costs = [
            route_cost(&board, &owners, player, 0),
            route_cost(&board, &owners, player, 1),
            route_cost(&board, &owners, player, 2),
        ];
        ranked.push((
            index,
            *costs.iter().min().unwrap() as i32,
            costs.iter().sum::<u16>() as i32,
        ));
    }
    if input.next().is_some() {
        return Err("unexpected trailing input".to_owned());
    }
    ranked.sort_by_key(|&(index, best, total)| (best, total, index));
    println!("{}", ranked.len());
    for (index, best, total) in ranked {
        println!("{index} {best} {total}");
    }
    Ok(())
}

fn main() {
    if let Err(error) = run() {
        eprintln!("forcing prototype: {error}");
        std::process::exit(1);
    }
}
