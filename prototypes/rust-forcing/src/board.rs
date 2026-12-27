pub(crate) struct Board {
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub(crate) cells: Vec<(i32, i32)>,
    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    indices: [[Option<usize>; 17]; 17],
    pub(crate) neighbors: Vec<Vec<usize>>,
    pub(crate) starts: [Vec<usize>; 3],
    pub(crate) targets: [Vec<bool>; 3],
    pub(crate) sides: Vec<u8>,
    pub(crate) center: Vec<bool>,
}

impl Board {
    pub(crate) fn new() -> Self {
        let mut cells = Vec::new();
        let mut indices = [[None; 17]; 17];
        for q in -8i32..=8 {
            for r in -8i32..=8 {
                if q.abs().max(r.abs()).max((q + r).abs()) > 8
                    || [(8, 0), (0, 8), (-8, 8), (-8, 0), (0, -8), (8, -8)].contains(&(q, r))
                {
                    continue;
                }
                indices[(q + 8) as usize][(r + 8) as usize] = Some(cells.len());
                cells.push((q, r));
            }
        }
        let directions = [(1, 0), (0, 1), (-1, 1), (-1, 0), (0, -1), (1, -1)];
        let mut neighbors = Vec::new();
        let mut starts: [Vec<usize>; 3] = Default::default();
        let mut targets: [Vec<bool>; 3] = std::array::from_fn(|_| vec![false; cells.len()]);
        let mut sides = Vec::new();
        let mut center = Vec::new();
        for (index, &(q, r)) in cells.iter().enumerate() {
            neighbors.push(
                directions
                    .iter()
                    .filter_map(|&(dq, dr)| {
                        let (nq, nr) = (q + dq, r + dr);
                        if !(-8..=8).contains(&nq) || !(-8..=8).contains(&nr) {
                            return None;
                        }
                        indices[(nq + 8) as usize][(nr + 8) as usize]
                    })
                    .collect(),
            );
            let mut bits = 0;
            for (side, axis) in [q, r, q + r].iter().enumerate() {
                if *axis == 8 {
                    starts[side].push(index);
                    bits |= 1 << (side * 2);
                }
                if *axis == -8 {
                    targets[side][index] = true;
                    bits |= 1 << (side * 2 + 1);
                }
            }
            sides.push(bits);
            center.push(q.abs().max(r.abs()).max((q + r).abs()) <= 2);
        }
        Self {
            cells,
            indices,
            neighbors,
            starts,
            targets,
            sides,
            center,
        }
    }

    #[cfg_attr(not(target_arch = "wasm32"), allow(dead_code))]
    pub(crate) fn index(&self, q: i32, r: i32) -> Option<usize> {
        if !(-8..=8).contains(&q) || !(-8..=8).contains(&r) {
            None
        } else {
            self.indices[(q + 8) as usize][(r + 8) as usize]
        }
    }

    pub(crate) fn connected(&self, owners: &[u8], player: u8) -> bool {
        let mut seen = vec![false; owners.len()];
        let mut queue = Vec::with_capacity(owners.len());
        for start in 0..owners.len() {
            if owners[start] != player || seen[start] {
                continue;
            }
            queue.clear();
            queue.push(start);
            seen[start] = true;
            let mut bits = 0;
            let mut offset = 0;
            while offset < queue.len() {
                let cell = queue[offset];
                offset += 1;
                bits |= self.sides[cell];
                if bits & 3 == 3 || bits & 12 == 12 || bits & 48 == 48 {
                    return true;
                }
                for &neighbor in &self.neighbors[cell] {
                    if owners[neighbor] == player && !seen[neighbor] {
                        seen[neighbor] = true;
                        queue.push(neighbor);
                    }
                }
            }
        }
        false
    }
}
