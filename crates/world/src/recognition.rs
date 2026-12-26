//! Read-only building and furnishing proposals on a bounded, partially observed
//! extraction snapshot. Slots always refer to the original X-fastest snapshot.
use crate::boundaries::Point;
use crate::tools::{Connectivity, flood::for_each_neighbor};

#[derive(Debug, Clone)]
pub struct Scene {
    pub min: Point,
    pub size: Point,
    pub palette: Vec<String>,
    /// (slot, palette index). Zero is known air. Absent slots are unknown.
    pub cells: Vec<(usize, usize)>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SuggestedPins {
    pub positive: Vec<usize>,
    pub negative: Vec<usize>,
    pub shared: Vec<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub kind: String,
    /// Observed vertical stack depth. Absent when no grouping was inferred.
    pub floors: Option<usize>,
    pub name: String,
    /// Index in this result, independent of display order.
    pub parent: Option<usize>,
    pub cells: Vec<usize>,
    /// Nonempty means human review is required.
    pub reasons: Vec<String>,
    /// Unobserved geometry cannot be resolved by a manual approval.
    pub incomplete: bool,
    pub evidence: Vec<String>,
    /// Derived from a scan, never a human label or an approval.
    pub suggested: Option<SuggestedPins>,
}

type Proposals = Result<Vec<Candidate>, String>;

pub fn recognize(scene: &Scene, focus: Option<usize>) -> Proposals {
    recognize_cancellable(scene, focus, || false)
}

pub fn split(scene: &Scene, members: &[usize], seeds: &[usize]) -> Proposals {
    split_cancellable(scene, members, seeds, || false)
}

pub fn recognize_cancellable(
    scene: &Scene,
    focus: Option<usize>,
    mut cancel: impl FnMut() -> bool,
) -> Proposals {
    let mut budget = Work::new(&mut cancel)?;
    let grid = Grid::new(scene, &mut budget)?;
    if let Some(slot) = focus {
        if !grid.solid(slot) {
            return Err("请点选已加载的实心方块".into());
        }
        interiors::discover(&grid, slot, &mut budget)
    } else {
        buildings::discover(&grid, &mut budget)
    }
}

pub fn split_cancellable(
    scene: &Scene,
    members: &[usize],
    seeds: &[usize],
    mut cancel: impl FnMut() -> bool,
) -> Proposals {
    let mut budget = Work::new(&mut cancel)?;
    let grid = Grid::new(scene, &mut budget)?;
    partition::divide(&grid, members, seeds, &mut budget)
}

/// One target with hard inclusion, exclusion and explicit shared-membership
/// constraints. All indices are original X-fast slots; the caller retains the
/// other owner's reference for each shared slot. No source is modified.
pub fn guided_cut_cancellable(
    scene: &Scene,
    positive: &[usize],
    negative: &[usize],
    shared: &[usize],
    mut cancel: impl FnMut() -> bool,
) -> Result<Candidate, String> {
    if positive.is_empty()
        || positive
            .len()
            .saturating_add(negative.len())
            .saturating_add(shared.len())
            > 64
    {
        return Err("至少指定一个正点，正点、排除点和共享点合计最多 64 个".into());
    }
    let mut work = Work::new(&mut cancel)?;
    let g = Grid::new(scene, &mut work)?;
    let result = guided::cut(&g, positive, negative, shared, &mut work)?;
    if cancel() {
        return Err("已取消识别".into());
    }
    Ok(result)
}

/// Recheck observation after a manual change to a guided mask. This is a
/// hard completeness check only and never substitutes for ownership review.
pub fn guided_incomplete_cancellable(
    scene: &Scene,
    members: &[usize],
    mut cancel: impl FnMut() -> bool,
) -> Result<bool, String> {
    let mut work = Work::new(&mut cancel)?;
    let g = Grid::new(scene, &mut work)?;
    let incomplete = guided::incomplete(&g, members, &mut work)?;
    if cancel() {
        return Err("已取消识别".into());
    }
    Ok(incomplete)
}

mod buildings;
pub mod district;
mod guided;
mod interiors;
mod partition;

const UNKNOWN: usize = usize::MAX;
const MAX_CELLS: usize = 65_536;
const MAX_GROUPS: usize = 128;

struct Work<'a> {
    cancel: &'a mut dyn FnMut() -> bool,
    steps: usize,
    limit: usize,
}
impl<'a> Work<'a> {
    fn new(cancel: &'a mut dyn FnMut() -> bool) -> Result<Self, String> {
        let mut w = Self {
            cancel,
            steps: 0,
            limit: 8_388_608,
        };
        w.tick()?;
        Ok(w)
    }
    fn tick(&mut self) -> Result<(), String> {
        if self.steps.is_multiple_of(128) && (self.cancel)() {
            return Err("已取消识别".into());
        }
        self.steps += 1;
        if self.steps > self.limit {
            return Err("分析超过计算预算，请缩小范围".into());
        }
        Ok(())
    }
}

struct Grid<'a> {
    size: Point,
    plane: usize,
    names: Vec<&'a str>,
    states: &'a [String],
    slots: Vec<usize>,
    solids: Vec<usize>,
}
impl<'a> Grid<'a> {
    fn new(scene: &'a Scene, work: &mut Work) -> Result<Self, String> {
        if scene
            .size
            .iter()
            .enumerate()
            .any(|(k, n)| !(1..=512).contains(n) || scene.min[k].checked_add(*n - 1).is_none())
        {
            return Err("识别范围尺寸或坐标无效".into());
        }
        let [w, h, d] = scene.size;
        let plane = (w * d) as usize;
        let n = plane * h as usize;
        if n > 1_000_000
            || scene.cells.len() > MAX_CELLS
            || scene.palette.len() > 8192
            || scene.palette.iter().map(String::len).sum::<usize>() > 2_000_000
        {
            return Err("识别最多 65,536 个已知格、100 万格外框、8,192 种状态".into());
        }
        let names: Vec<_> = scene
            .palette
            .iter()
            .map(|s| {
                let id = s.split_once('[').map_or(s.as_str(), |(id, _)| id);
                id.strip_prefix("minecraft:").unwrap_or(id)
            })
            .collect();
        if names.first() != Some(&"air") || names.iter().any(|s| s.is_empty()) {
            return Err("调色板首项必须为显式空气".into());
        }
        let mut slots = vec![UNKNOWN; n];
        let mut solids = Vec::new();
        for &(slot, id) in &scene.cells {
            work.tick()?;
            if slot >= n || id >= names.len() || slots[slot] != UNKNOWN {
                return Err("重复格子、越界索引或未知状态".into());
            }
            slots[slot] = id;
            if id != 0 {
                solids.push(slot);
            }
        }
        if solids.is_empty() {
            return Err("没有可识别的实心方块".into());
        }
        solids.sort_unstable();
        Ok(Self {
            size: scene.size,
            plane,
            names,
            states: &scene.palette,
            slots,
            solids,
        })
    }
    fn point(&self, i: usize) -> Point {
        let x = self.size[0] as usize;
        [
            (i % x) as i32,
            (i / self.plane) as i32,
            ((i % self.plane) / x) as i32,
        ]
    }
    fn slot(&self, p: Point) -> Option<usize> {
        (0..3)
            .all(|k| (0..self.size[k]).contains(&p[k]))
            .then(|| (p[0] + self.size[0] * (p[2] + self.size[2] * p[1])) as usize)
    }
    fn solid(&self, i: usize) -> bool {
        self.slots.get(i).is_some_and(|&v| v != 0 && v != UNKNOWN)
    }
    fn at(&self, p: Point) -> bool {
        self.slot(p).is_some_and(|i| self.solid(i))
    }
    fn name(&self, i: usize) -> &str {
        self.names[self.slots[i]]
    }
    /// A change of material is a weak cue. Vertical movement has an
    /// additional cost in both corrective partitions and guided distances.
    fn travel_cost(&self, i: usize, j: usize) -> u32 {
        10 + u32::from(self.name(i) != self.name(j)) * 2
            + u32::from(i.abs_diff(j) == self.plane) * 3
    }
    fn neighbors(&self, i: usize, mut visit: impl FnMut(usize)) {
        // Local coordinates are in 0..512, so a +/-1 offset cannot overflow.
        for_each_neighbor(self.point(i), Connectivity::Face6, |p| {
            if let Some(j) = self.slot(p) {
                visit(j);
            }
            Ok(())
        })
        .expect("local coordinates");
    }
}

fn candidate(kind: &str, name: String, mut cells: Vec<usize>, evidence: String) -> Candidate {
    cells.sort_unstable();
    Candidate {
        kind: kind.into(),
        floors: None,
        name,
        parent: None,
        cells,
        reasons: vec![],
        incomplete: false,
        evidence: vec![evidence],
        suggested: None,
    }
}
