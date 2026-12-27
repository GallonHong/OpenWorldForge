//! Walkable surfaces are floor blocks, not projected X/Z columns. The same
//! graph can model a market opening, closing, or disappearing altogether.
use std::cmp::Reverse;
use std::collections::{BTreeMap, BinaryHeap};
pub type Point = [i32; 3];
pub const CUSTOMER: u8 = 1;
pub const RESIDENT: u8 = 2;
pub const FREIGHT: u8 = 4;
pub const PUBLIC: u8 = 8;
pub const ALL: u8 = CUSTOMER | RESIDENT | FREIGHT | PUBLIC;
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Policy {
    #[default]
    Open,
    Closed(u32),
    Removed(u32),
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Voxel {
    Unknown,
    Air,
    Floor,
    Blocked,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Tag {
    /// Zero denotes a permanent street/terrace, independent of any building.
    pub owner: u32,
    pub interior: bool,
    pub allowed: u8,
    pub support: Option<Point>,
}
impl Default for Tag {
    fn default() -> Self {
        Self {
            owner: 0,
            interior: false,
            allowed: ALL,
            support: None,
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Error {
    pub at: Point,
    pub reason: &'static str,
}
#[derive(Clone, Copy, Debug)]
pub struct Traveller {
    pub purpose: u8,
    pub width: u8,
    pub height: u8,
    pub policy: Policy,
}
impl Default for Traveller {
    fn default() -> Self {
        Self {
            purpose: PUBLIC,
            width: 1,
            height: 2,
            policy: Policy::Open,
        }
    }
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Path {
    pub cells: Vec<Point>,
    pub climb: u32,
    pub stairs: u32,
    pub cost: u32,
}
#[derive(Clone, Copy, Debug)]
struct Floor {
    tag: Tag,
    head: u8,
}
#[derive(Default)]
pub struct Network {
    nodes: BTreeMap<Point, Floor>,
    blocked: BTreeMap<Point, Error>,
}
const DIRS: [[i32; 2]; 4] = [[0, -1], [-1, 0], [1, 0], [0, 1]];
fn add([x, y, z]: Point, [dx, dz]: [i32; 2], dy: i32) -> Option<Point> {
    Some([x.checked_add(dx)?, y.checked_add(dy)?, z.checked_add(dz)?])
}
fn failure(at: Point, reason: &'static str) -> Error {
    Error { at, reason }
}
/// Enumerate the two edges of a one-step crossing, including the shoulders.
/// Even-width lanes use the same local side as annotated building doors.
pub fn crossing(
    a: Point,
    b: Point,
    width: u8,
    mut check: impl FnMut(Point, i32) -> Result<(), Error>,
) -> Result<(), Error> {
    if !(1..=8).contains(&width) {
        return Err(failure(a, "通道宽度无效"));
    }
    if u64::from(a[0].abs_diff(b[0])) + u64::from(a[2].abs_diff(b[2])) != 1
        || a[1].abs_diff(b[1]) > 1
    {
        return Err(failure(b, "路面不相邻或单步高差超过一格"));
    }
    let (dx, dz) = (b[0] - a[0], b[2] - a[2]);
    let w = i32::from(width);
    for lane in -((w - 1) / 2)..=w / 2 {
        for (p, dy) in [(a, b[1] - a[1]), (b, a[1] - b[1])] {
            let q = add(p, [-dz * lane, dx * lane], 0).ok_or_else(|| failure(p, "通道边界越界"))?;
            check(q, dy)?;
        }
    }
    Ok(())
}
impl Network {
    pub fn inspect(
        &mut self,
        at: Point,
        tag: Tag,
        mut voxel: impl FnMut(Point) -> Voxel,
    ) -> Result<(), Error> {
        self.nodes.remove(&at);
        self.blocked.remove(&at);
        let mut check = || {
            if tag.allowed == 0 || tag.allowed & !ALL != 0 || tag.owner == 0 && tag.interior {
                return Err(failure(at, "通道身份或权限未知"));
            }
            match voxel(at) {
                Voxel::Floor => {}
                Voxel::Unknown => return Err(failure(at, "未读到路面")),
                _ => return Err(failure(at, "缺少落脚面")),
            }
            if let Some(p) = tag.support
                && voxel(p) != Voxel::Floor
            {
                return Err(failure(p, "缺少支撑"));
            }
            let mut head = 0;
            for n in 1..=9 {
                let q = add(at, [0, 0], n).ok_or_else(|| failure(at, "通行坐标超界"))?;
                match voxel(q) {
                    Voxel::Air => head += 1,
                    Voxel::Unknown if n <= 2 => return Err(failure(q, "没有完整净空数据")),
                    _ if n <= 2 => return Err(failure(q, "通道被阻挡")),
                    _ => break,
                }
            }
            Ok(Floor { tag, head })
        };
        match check() {
            Ok(floor) => {
                self.nodes.insert(at, floor);
                Ok(())
            }
            Err(error) => {
                self.blocked.insert(at, error);
                Err(error)
            }
        }
    }
    pub fn accessible(&self, at: Point, user: Traveller) -> Result<(), Error> {
        let n = self.nodes.get(&at).ok_or_else(|| {
            self.blocked
                .get(&at)
                .copied()
                .unwrap_or_else(|| failure(at, "没有已验证的落脚面"))
        })?;
        if !(1..=8).contains(&user.width)
            || !(2..=8).contains(&user.height)
            || !matches!(user.purpose, CUSTOMER | RESIDENT | FREIGHT | PUBLIC)
        {
            return Err(failure(at, "通行规格无效"));
        }
        if n.head < user.height {
            return Err(failure(at, "通道高度不足"));
        }
        if n.tag.allowed & user.purpose == 0 {
            return Err(failure(at, "此用途没有通行权"));
        }
        match user.policy {
            Policy::Removed(id) if id != 0 && n.tag.owner == id => {
                Err(failure(at, "该处依赖已拆除的建筑"))
            }
            Policy::Closed(id) if id != 0 && n.tag.owner == id && n.tag.interior => {
                Err(failure(at, "内部通道已关闭"))
            }
            _ => Ok(()),
        }
    }
    pub fn allowed_step(&self, a: Point, b: Point, user: Traveller) -> Result<(), Error> {
        self.allowed_step_where(a, b, user, |_| true)
    }
    /// Conditions on a route apply to its entire swept cross-section.
    /// An unrestricted centre line does not make a wide delivery lane safe.
    pub fn allowed_step_where(
        &self,
        a: Point,
        b: Point,
        user: Traveller,
        admit: impl Fn(Point) -> bool,
    ) -> Result<(), Error> {
        crossing(a, b, user.width, |q, dy| {
            if !admit(q) {
                return Err(failure(q, "通道侧边进入避让区"));
            }
            self.accessible(q, user)?;
            if dy > 0 && self.nodes[&q].head <= user.height {
                return Err(failure(q, "台阶上方净空不足"));
            }
            Ok(())
        })
    }
    pub fn path(
        &self,
        a: Point,
        b: Point,
        user: Traveller,
        budget: &mut usize,
        stop: impl Fn() -> bool,
    ) -> Result<Path, Error> {
        self.path_where(a, b, user, budget, stop, |_| true)
    }
    /// A role-specific exclusion such as a pedestrian plaza. Both endpoints
    /// are checked too. Never treat an excluded endpoint as a viable trip.
    pub fn path_where(
        &self,
        a: Point,
        b: Point,
        user: Traveller,
        budget: &mut usize,
        stop: impl Fn() -> bool,
        admit: impl Fn(Point) -> bool,
    ) -> Result<Path, Error> {
        for p in [a, b] {
            self.accessible(p, user)?;
            if !admit(p) {
                return Err(failure(p, "路线端点位于避让区"));
            }
        }
        let mut best = BTreeMap::from([(a, (0u32, a))]);
        let mut queue = BinaryHeap::from([Reverse((0u32, a))]);
        let mut nearest = (distance(a, b), a);
        while let Some(Reverse((cost, p))) = queue.pop() {
            if best[&p].0 != cost {
                continue;
            }
            if *budget == 0 || stop() {
                return Err(failure(
                    p,
                    if *budget == 0 {
                        "通行搜索达到上限"
                    } else {
                        "已取消通行检查"
                    },
                ));
            }
            *budget -= 1;
            nearest = nearest.min((distance(p, b), p));
            if p == b {
                let mut route = vec![p];
                let mut q = p;
                while q != a {
                    q = best[&q].1;
                    route.push(q);
                }
                route.reverse();
                let mut stairs = 0;
                let mut climb = 0;
                for step in route.windows(2) {
                    if step[0][1] != step[1][1] {
                        stairs += 1;
                    }
                    if step[0][1] < step[1][1] {
                        climb += 1;
                    }
                }
                return Ok(Path {
                    cells: route,
                    climb,
                    stairs,
                    cost,
                });
            }
            for dir in DIRS {
                for dy in [0, 1, -1] {
                    let Some(q) = add(p, dir, dy) else { continue };
                    if !self.nodes.contains_key(&q)
                        || !admit(q)
                        || self.allowed_step_where(p, q, user, &admit).is_err()
                    {
                        continue;
                    }
                    let next = cost
                        + 10
                        + if dy == 1 {
                            8
                        } else if dy < 0 {
                            3
                        } else {
                            0
                        };
                    if best.get(&q).is_none_or(|value| next < value.0) {
                        best.insert(q, (next, p));
                        queue.push(Reverse((next, q)));
                    }
                }
            }
        }
        let at = nearest.1;
        for d in DIRS {
            for dy in [0, 1, -1] {
                if let Some(q) = add(at, d, dy)
                    && let Some(reason) = self.blocked.get(&q)
                {
                    return Err(*reason);
                }
            }
        }
        Err(failure(at, "两端没有连续通路"))
    }
}
fn distance(a: Point, b: Point) -> u64 {
    (0..3).map(|i| u64::from(a[i].abs_diff(b[i]))).sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;
    const A: Point = [0, 64, 0];
    const B: Point = [10, 74, 0];
    fn stairs(drop: Option<Point>, ceiling: Option<Point>) -> Network {
        let mut points = BTreeMap::new();
        for i in 0..=10 {
            points.insert(
                [i, 64 + i, 0],
                if (1..10).contains(&i) {
                    Tag {
                        owner: 1,
                        interior: true,
                        allowed: PUBLIC | CUSTOMER,
                        ..Tag::default()
                    }
                } else {
                    Tag::default()
                },
            );
            points.insert([i, 64 + i, 3], Tag::default());
        }
        for z in [1, 2] {
            points.insert([0, 64, z], Tag::default());
            points.insert([10, 74, z], Tag::default());
        }
        let floor: BTreeSet<_> = points
            .keys()
            .copied()
            .filter(|p| Some(*p) != drop)
            .collect();
        let mut network = Network::default();
        for (p, tag) in points {
            let _ = network.inspect(p, tag, |at| {
                if Some(at) == ceiling {
                    Voxel::Blocked
                } else if floor.contains(&at) {
                    Voxel::Floor
                } else {
                    Voxel::Air
                }
            });
        }
        network
    }
    #[test]
    fn open_closed_removed_recheck_the_same_endpoints() {
        for (policy, len) in [
            (Policy::Open, 11),
            (Policy::Closed(1), 17),
            (Policy::Removed(1), 17),
        ] {
            let path = stairs(None, None)
                .path(
                    A,
                    B,
                    Traveller {
                        policy,
                        ..Traveller::default()
                    },
                    &mut 1000,
                    || false,
                )
                .unwrap();
            assert_eq!((path.cells.len(), path.climb), (len, 10));
            assert_eq!((path.cells[0], *path.cells.last().unwrap()), (A, B));
        }
        for (drop, ceiling) in [(Some([5, 69, 0]), None), (None, Some([9, 74, 0]))] {
            assert_eq!(
                stairs(drop, ceiling)
                    .path(A, B, Traveller::default(), &mut 1000, || false)
                    .unwrap()
                    .cells
                    .len(),
                17
            );
        }
        let out = stairs(Some([3, 67, 3]), None);
        assert!(
            out.path(
                A,
                B,
                Traveller {
                    policy: Policy::Removed(1),
                    ..Traveller::default()
                },
                &mut 1000,
                || false
            )
            .is_err()
        );
    }
    #[test]
    fn a_two_lane_freight_path_must_also_keep_its_shoulder_out_of_the_square() {
        let mut net = Network::default();
        for x in 0..=2 {
            for z in 0..=1 {
                let at = [x, 64, z];
                net.inspect(at, Tag::default(), |q| {
                    if q == at { Voxel::Floor } else { Voxel::Air }
                })
                .unwrap();
            }
        }
        let user = Traveller {
            purpose: FREIGHT,
            width: 2,
            ..Traveller::default()
        };
        let end = [2, 64, 0];
        let plaza = [1, 64, 1];
        assert!(net.path(A, end, user, &mut 100, || false).is_ok());
        let avoid = |p| p != plaza;
        assert_eq!(
            net.allowed_step_where(A, [1, 64, 0], user, avoid)
                .unwrap_err()
                .at,
            plaza
        );
        assert!(
            net.path_where(A, end, user, &mut 100, || false, avoid)
                .is_err()
        );
        assert!(
            net.path_where(A, end, Traveller::default(), &mut 100, || false, avoid)
                .is_ok()
        );
    }
    #[test]
    fn floors_at_same_xz_have_no_implicit_transfer_and_freight_needs_width() {
        let mut net = Network::default();
        for p in [[0, 64, 0], [0, 74, 0], [1, 64, 0]] {
            net.inspect(p, Tag::default(), |q| {
                if p == q { Voxel::Floor } else { Voxel::Air }
            })
            .unwrap();
        }
        assert!(
            net.path(A, [0, 74, 0], Traveller::default(), &mut 100, || false)
                .is_err()
        );
        assert!(
            net.path(
                A,
                [1, 64, 0],
                Traveller {
                    purpose: FREIGHT,
                    width: 2,
                    ..Traveller::default()
                },
                &mut 100,
                || false
            )
            .is_err()
        );
        assert!(
            net.path(A, [1, 64, 0], Traveller::default(), &mut 0, || false)
                .is_err()
        );
        let e = net
            .inspect(
                [4, 2, 3],
                Tag {
                    support: Some([4, 1, 3]),
                    ..Tag::default()
                },
                |q| if q[1] == 2 { Voxel::Floor } else { Voxel::Air },
            )
            .unwrap_err();
        assert_eq!(e.at, [4, 1, 3]);
    }
}
