//! Integer s-t cut by Dinic blocking flows. The graph is at most one node
//! per observed solid and two terminals. Never recurse on a long thin build.
use super::Work;
use std::collections::VecDeque;

#[derive(Clone, Copy)]
struct Edge {
    to: usize,
    reverse: usize,
    capacity: u32,
}

pub(super) const SOURCE: usize = 0;
pub(super) const SINK: usize = 1;
pub(super) struct Graph {
    adj: Vec<Vec<Edge>>,
}

impl Graph {
    pub fn new(n: usize) -> Self {
        Self {
            adj: vec![vec![]; n],
        }
    }
    // A symmetric pair represents one undirected cut penalty. Terminal
    // preferences are directed; their initial reverse capacity is zero.
    pub fn pair(&mut self, a: usize, b: usize, forward: u32, back: u32) {
        if a == b {
            return;
        }
        let ai = self.adj[a].len();
        let bi = self.adj[b].len();
        self.adj[a].push(Edge {
            to: b,
            reverse: bi,
            capacity: forward,
        });
        self.adj[b].push(Edge {
            to: a,
            reverse: ai,
            capacity: back,
        });
    }
    pub fn solve(mut self, work: &mut Work) -> Result<Vec<bool>, String> {
        let n = self.adj.len();
        let mut depth = vec![usize::MAX; n];
        let mut cursor = vec![0; n];
        let mut path: Vec<(usize, usize)> = Vec::new();
        let mut queue = VecDeque::new();
        loop {
            depth.fill(usize::MAX);
            depth[SOURCE] = 0;
            queue.push_back(SOURCE);
            while let Some(v) = queue.pop_front() {
                work.tick()?;
                if depth[v] >= depth[SINK] {
                    continue;
                }
                for (k, e) in self.adj[v].iter().enumerate() {
                    // A voxel has at most seven neighbours. Terminals can
                    // have many, so poll the budget inside those lists too.
                    if k % 8 == 7 {
                        work.tick()?;
                    }
                    if e.capacity > 0 && depth[e.to] == usize::MAX {
                        depth[e.to] = depth[v] + 1;
                        queue.push_back(e.to);
                    }
                }
            }
            if depth[SINK] == usize::MAX {
                return Ok(depth.iter().map(|&d| d != usize::MAX).collect());
            }
            cursor.fill(0);
            path.clear();
            let mut v = SOURCE;
            loop {
                work.tick()?;
                if v == SINK {
                    let mut pushed = u32::MAX;
                    let mut stop = 0;
                    for (k, &(u, i)) in path.iter().enumerate() {
                        if k % 8 == 7 {
                            work.tick()?;
                        }
                        if self.adj[u][i].capacity < pushed {
                            pushed = self.adj[u][i].capacity;
                            stop = k;
                        }
                    }
                    for &(u, i) in &path {
                        let e = self.adj[u][i];
                        self.adj[u][i].capacity -= pushed;
                        self.adj[e.to][e.reverse].capacity += pushed;
                    }
                    v = path[stop].0;
                    cursor[v] += 1;
                    path.truncate(stop);
                    continue;
                }
                while cursor[v] < self.adj[v].len() {
                    let e = self.adj[v][cursor[v]];
                    if e.capacity > 0 && depth[e.to] == depth[v] + 1 {
                        break;
                    }
                    cursor[v] += 1;
                    if cursor[v] % 8 == 7 {
                        work.tick()?;
                    }
                }
                if cursor[v] < self.adj[v].len() {
                    path.push((v, cursor[v]));
                    v = self.adj[v][cursor[v]].to;
                } else if let Some((parent, _)) = path.pop() {
                    v = parent;
                    cursor[v] += 1;
                } else {
                    break;
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn residual_labels_match_exhaustive_cut_energy() {
        // Include reverse arcs, asymmetric penalties and tied optima.
        for seed in 1..=48 {
            let mut g = Graph::new(8);
            let mut edges = vec![];
            for i in 0..8 {
                for j in i + 1..8 {
                    let a = ((seed * (i + 7) + j * 13) % 11) as u32;
                    let b = ((seed + j * 3) * (i + 5) % 7) as u32;
                    edges.push((i, j, a, b));
                    g.pair(i, j, a, b);
                }
            }
            let energy = |x: &[bool]| {
                edges
                    .iter()
                    .map(|&(i, j, a, b)| match (x[i], x[j]) {
                        (true, false) => a,
                        (false, true) => b,
                        _ => 0,
                    })
                    .sum::<u32>()
            };
            let best = (0..64)
                .map(|mask| {
                    let mut x = vec![true, false];
                    x.extend((0..6).map(|i| mask & (1 << i) != 0));
                    energy(&x)
                })
                .min()
                .unwrap();
            let actual = g.solve(&mut Work::new(&mut || false).unwrap()).unwrap();
            assert!(actual[SOURCE] && !actual[SINK]);
            assert_eq!(energy(&actual), best);
        }
    }
}
