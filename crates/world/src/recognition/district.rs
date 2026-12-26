//! Read-only overlapping observation tiles. Reconcile block state and provenance
//! first, then stitch structural components on source slots. Neither a tile edge
//! nor a shared bounding rectangle determines the final object boundary.
use super::*;
use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub const MAX_VOLUME: usize = 1_000_000;
pub const MAX_SAMPLES: usize = 2_000_000;
pub const MAX_TILES: usize = 64;
const UNSEEN: usize = usize::MAX - 1;
const EXCLUDED: usize = usize::MAX - 2;

pub struct Tile {
    pub min: Point,
    pub size: Point,
    pub palette: Vec<String>,
    /// X-fast palette indices, -1 for user holes, -2 for blocked observations.
    pub values: Vec<i32>,
    pub restricted: Vec<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct District {
    /// Each candidate uses the global district's X-fast slot index.
    pub candidates: Vec<Candidate>,
    pub min: Point,
    pub size: Point,
    pub restricted: BTreeSet<usize>,
    pub known: usize,
    pub holes: usize,
    pub blocked: usize,
    pub overlap: usize,
    pub tiles: usize,
}

#[derive(Clone, Copy)]
pub(super) struct Window {
    lo: Point,
    hi: Point,
}

impl Window {
    fn touches(self, p: Point) -> bool {
        (0..3).any(|k| p[k] == self.lo[k] || p[k] == self.hi[k])
    }
    fn contains(self, p: Point) -> bool {
        (0..3).all(|k| p[k] >= self.lo[k] && p[k] <= self.hi[k])
    }
    fn intersects(self, other: Self) -> bool {
        (0..3).all(|k| self.lo[k] <= other.hi[k] && self.hi[k] >= other.lo[k])
    }
}

fn volume(size: Point, max_side: i32) -> Result<usize, String> {
    if (0..3).any(|k| !(1..=if k == 1 { 512 } else { max_side }).contains(&size[k])) {
        return Err("街区或分片尺寸无效".into());
    }
    Ok((size[0] * size[1] * size[2]) as usize)
}

pub fn analyze(
    bounds: [Point; 2],
    tiles: Vec<Tile>,
    mut cancel: impl FnMut() -> bool,
) -> Result<District, String> {
    let [min, max] = bounds;
    if tiles.is_empty()
        || tiles.len() > MAX_TILES
        || [0, 2]
            .iter()
            .any(|&k| min[k].unsigned_abs() > 30_000_000 || max[k].unsigned_abs() > 30_000_000)
    {
        return Err("街区需要 1 到 64 个分片，坐标必须位于世界范围内".into());
    }
    let mut size = [0; 3];
    for k in 0..3 {
        size[k] = max[k]
            .checked_sub(min[k])
            .and_then(|v| v.checked_add(1))
            .ok_or("街区坐标溢出")?;
    }
    let n = volume(size, 256)?;
    if n > MAX_VOLUME {
        return Err("街区分析最多 100 万格".into());
    }
    let mut work = Work::new(&mut cancel)?;
    work.limit = 8_388_608usize.saturating_add(n * 88);
    let plane = (size[0] * size[2]) as usize;
    let mut slots = vec![UNSEEN; n];
    let mut policy = vec![false; n];
    let mut palette = vec!["minecraft:air".to_string()];
    let mut lookup = BTreeMap::from([("minecraft:air".to_owned(), 0usize)]);
    let mut windows = vec![];
    let mut samples = 0;
    let mut bytes = 0usize;
    for tile in tiles {
        work.tick()?;
        let count = volume(tile.size, 128)?;
        samples += count;
        if count > MAX_CELLS
            || samples > MAX_SAMPLES
            || count != tile.values.len()
            || tile.restricted.len() > count
            || tile.palette.len() > 8192
            || !matches!(
                tile.palette.first().map(String::as_str),
                Some("minecraft:air" | "air")
            )
        {
            return Err("街区分片范围、调色板或读取总量无效".into());
        }
        let mut lo = [0; 3];
        let mut hi = [0; 3];
        for k in 0..3 {
            if tile.min[k] < min[k] || tile.min[k] > max[k] {
                return Err("分片超出街区".into());
            }
            lo[k] = tile.min[k] - min[k];
            hi[k] = lo[k] + tile.size[k] - 1;
            if hi[k] >= size[k] {
                return Err("分片超出街区".into());
            }
        }
        windows.push(Window { lo, hi });
        let mut local = Vec::with_capacity(tile.palette.len());
        for (i, state) in tile.palette.into_iter().enumerate() {
            bytes = bytes.saturating_add(state.len());
            if bytes > 8_000_000
                || state.is_empty()
                || state.starts_with('[')
                || state.starts_with("minecraft:[")
                || i > 0 && matches!(state.as_str(), "air" | "minecraft:air")
            {
                return Err("分片包含无效状态或调色板超限".into());
            }
            if i == 0 {
                local.push(0);
                continue;
            }
            let index = *lookup.entry(state.clone()).or_insert_with(|| {
                palette.push(state);
                palette.len() - 1
            });
            if index >= 8192 {
                return Err("合并调色板超过 8,192 种状态".into());
            }
            local.push(index);
        }
        let mut flags = vec![false; count];
        for i in tile.restricted {
            if i >= count || tile.values[i] <= 0 || std::mem::replace(&mut flags[i], true) {
                return Err("受限标记必须对应唯一的已知实心格".into());
            }
        }
        let sx = tile.size[0] as usize;
        let sz = tile.size[2] as usize;
        for (i, v) in tile.values.into_iter().enumerate() {
            work.tick()?;
            let s = lo[0] as usize
                + i % sx
                + size[0] as usize * (lo[2] as usize + i / sx % sz)
                + plane * (lo[1] as usize + i / sx / sz);
            let value = match v {
                -2 => UNKNOWN,
                -1 => EXCLUDED,
                _ => *local.get(v as usize).ok_or("分片索引超出调色板")?,
            };
            if slots[s] != UNSEEN && (slots[s] != value || policy[s] != flags[i]) {
                return Err("分片重叠处状态、扣除或可迁移性不一致，请重新读取".into());
            }
            slots[s] = value;
            policy[s] = flags[i];
        }
    }
    // A manifest must form a connected observation graph, even if the seam
    // consists entirely of air. Never invent a connection across an unseen gap.
    let mut reached = BTreeSet::from([0]);
    let mut todo = vec![0];
    while let Some(i) = todo.pop() {
        for (j, w) in windows.iter().enumerate() {
            if w.intersects(windows[i]) && reached.insert(j) {
                todo.push(j);
            }
        }
    }
    if reached.len() != windows.len() {
        return Err("相邻分片缺少重叠校验面".into());
    }
    let mut holes = 0;
    let mut blocked = 0;
    let mut solids = vec![];
    let mut restricted = BTreeSet::new();
    for (s, label) in slots.iter_mut().enumerate() {
        work.tick()?;
        match *label {
            UNSEEN => return Err("街区有未覆盖的分片，未发布局部结果".into()),
            UNKNOWN => blocked += 1,
            EXCLUDED => {
                holes += 1;
                *label = UNKNOWN
            }
            0 => {}
            _ => {
                solids.push(s);
                if policy[s] {
                    restricted.insert(s);
                }
            }
        }
    }
    let known = n - holes - blocked;
    if known == 0 {
        return Err("街区没有可分析的已知方块".into());
    }
    let names = palette
        .iter()
        .map(|s| {
            s.split('[')
                .next()
                .unwrap()
                .trim_start_matches("minecraft:")
        })
        .collect();
    let grid = Grid {
        size,
        plane,
        names,
        states: &palette,
        slots,
        solids,
    };
    let candidates = if grid.solids.is_empty() {
        vec![]
    } else {
        buildings::discover_tiled(&grid, &windows, &mut work)?
    };
    if cancel() {
        return Err("街区分析已取消".into());
    }
    Ok(District {
        min,
        size,
        candidates,
        restricted,
        known,
        blocked,
        holes,
        overlap: samples - n,
        tiles: windows.len(),
    })
}

// Union by size and path compression. Final groups are identified by their
// least source slot, so discovery order and the tiling do not affect public IDs.
struct Forest {
    parent: Vec<usize>,
    weight: Vec<u32>,
}
impl Forest {
    fn root(&mut self, mut s: usize) -> usize {
        while s != self.parent[s] {
            self.parent[s] = self.parent[self.parent[s]];
            s = self.parent[s];
        }
        s
    }
    fn link(&mut self, i: usize, j: usize) {
        let (mut a, mut b) = (self.root(i), self.root(j));
        if a == b {
            return;
        }
        if self.weight[a] < self.weight[b] {
            std::mem::swap(&mut a, &mut b)
        }
        self.parent[b] = a;
        self.weight[a] += self.weight[b];
    }
}

pub(super) fn components(
    g: &Grid,
    windows: &[Window],
    active: &[bool],
    work: &mut Work,
) -> Result<BTreeMap<usize, Vec<usize>>, String> {
    let mut groups = BTreeMap::new();
    if windows.is_empty() {
        return Ok(groups);
    }
    let n = g.slots.len();
    let mut forest = Forest {
        parent: (0..n).collect(),
        weight: vec![1; n],
    };
    let mut seen = vec![0u8; n];
    let mut edges = vec![false; n];
    for (tile, w) in windows.iter().enumerate() {
        let mark = (tile + 1) as u8;
        for y in w.lo[1]..=w.hi[1] {
            for z in w.lo[2]..=w.hi[2] {
                for x in w.lo[0]..=w.hi[0] {
                    work.tick()?;
                    let seed = g.slot([x, y, z]).unwrap();
                    if !active[seed] || seen[seed] == mark {
                        continue;
                    }
                    let mut queue = VecDeque::from([seed]);
                    seen[seed] = mark;
                    while let Some(j) = queue.pop_front() {
                        work.tick()?;
                        forest.link(seed, j);
                        edges[j] |= w.touches(g.point(j));
                        buildings::structural_neighbors(g, j, |s| {
                            if active[s] && seen[s] != mark && w.contains(g.point(s)) {
                                seen[s] = mark;
                                queue.push_back(s)
                            }
                        });
                    }
                }
            }
        }
    }
    // Non-rectangular tile arrangements and a step crossing a corner can
    // place an actual contact on two different faces of the overlaps.
    for &s in &g.solids {
        work.tick()?;
        if edges[s] {
            buildings::structural_neighbors(g, s, |n| {
                if active[n] {
                    forest.link(s, n)
                }
            });
        }
    }
    let mut first = vec![UNKNOWN; n];
    for &s in &g.solids {
        work.tick()?;
        if active[s] {
            let root = forest.root(s);
            if forest.weight[root] < 6 {
                continue;
            }
            if first[root] == UNKNOWN {
                first[root] = s
            }
            let key = first[root];
            groups.entry(key).or_insert_with(Vec::new).push(s);
        }
    }
    Ok(groups)
}
