//! Preparation of a local building. All coordinates here are relative to the
//! minimum occupied corner, never to the centre of a rotated footprint.
use super::*;
use owf_world::tools::{Mirror, RotationY, transform_block_state};
pub(super) fn add(a: Pos, b: Pos) -> Pos {
    std::array::from_fn(|i| a[i] + b[i])
}
pub(super) fn step(p: Point, dir: Point, n: i32) -> Point {
    plus(p, dir.map(|d| d * n))
}
pub(super) fn material(id: &str) -> BlockState {
    BlockState::new(format!("minecraft:{id}")).expect("internal material")
}
pub(super) struct Shape {
    pub blocks: BTreeMap<Pos, BlockState>,
    pub marks: Vec<Mark>,
    pub size: Pos,
    pub rotation: u16,
    pub asset: Option<(String, u64)>,
    pub level: &'static str,
    pub obstructed: BTreeMap<Pos, BlockState>,
}
impl Shape {
    pub fn primary(&self) -> &Mark {
        &self.marks[0]
    }
    pub fn lower(&self) -> usize {
        face(&self.primary().face).unwrap()
    }
    pub fn upper(&self) -> Option<&Mark> {
        self.marks
            .iter()
            .filter(|d| d.purpose == Purpose::Public && d.local[1] > self.primary().local[1])
            .max_by_key(|d| d.local[1])
    }
    pub fn rotate(&self, toward: usize) -> Result<Self, String> {
        let n = (toward + 4 - self.lower()) % 4;
        let rotation = [
            RotationY::Deg0,
            RotationY::Deg90,
            RotationY::Deg180,
            RotationY::Deg270,
        ][n];
        let spin = |p| rotation.apply(p).expect("validated local bounds");
        let max = spin(self.size.map(|k| k - 1));
        let size = max.map(|k| k.abs() + 1);
        let local = |p| {
            let q = spin(p);
            std::array::from_fn(|i| q[i] - max[i].min(0))
        };
        let mut blocks = BTreeMap::new();
        for (&p, b) in &self.blocks {
            let q = local(p);
            let (state, warnings) = transform_block_state(b, rotation, Mirror::None, q);
            if !warnings.is_empty() {
                return Err(format!("旋转后无法保留 {} 的状态", b.id()));
            }
            blocks.insert(q, state);
        }
        let mut marks = self.marks.clone();
        for m in &mut marks {
            m.local = local(m.local);
            m.face = FACES[(face(&m.face).unwrap() + n) % 4].into();
        }
        let mut obstructed = BTreeMap::new();
        for m in marks.iter().filter(|_| self.level != "L1") {
            let [dx, dz] = DIRS[face(&m.face).unwrap()];
            let w = i32::from(m.width);
            for i in -((w - 1) / 2)..=w / 2 {
                for k in 1..=i32::from(m.height) {
                    let q = add(m.local, [-dz * i, k, dx * i]);
                    if let Some(b) = blocks.remove(&q) {
                        obstructed.insert(q, b);
                    }
                }
            }
        }
        Ok(Self {
            blocks,
            marks,
            size,
            rotation: n as u16 * 90,
            asset: self.asset.clone(),
            level: self.level,
            obstructed,
        })
    }
}
fn door(id: &str, local: Pos, direction: usize, purpose: Purpose) -> Mark {
    Mark {
        id: id.into(),
        local,
        face: FACES[direction].into(),
        purpose,
        width: 1,
        height: 2,
        street_id: None,
    }
}
fn asset(a: &lots::Asset, marks: Option<&[Mark]>, role: Use) -> Result<Shape, String> {
    let palette = a
        .palette
        .iter()
        .map(|b| lots::parse(b))
        .collect::<Result<Vec<_>, _>>()?;
    let blocks = a
        .blocks
        .iter()
        .map(|&[x, y, z, i]| ([x as i32, y as i32, z as i32], palette[i].clone()))
        .collect::<BTreeMap<_, _>>();
    let mut marks = marks.map(|m| m.to_vec()).unwrap_or_else(|| {
        vec![door(
            "front",
            a.entrance.local,
            face(&a.entrance.face).unwrap(),
            match role {
                Use::House => Purpose::Resident,
                Use::Lookout | Use::Station => Purpose::Public,
                _ => Purpose::Customer,
            },
        )]
    });
    marks.sort_by_key(|d| {
        (
            d.purpose == Purpose::Freight,
            d.local[1],
            d.local != a.entrance.local,
            d.id.clone(),
        )
    });
    Ok(Shape {
        blocks,
        marks,
        size: a.size,
        rotation: 0,
        asset: Some((a.id.clone(), a.version)),
        level: "asset",
        obstructed: BTreeMap::new(),
    })
}
fn mass(role: Use) -> Shape {
    // L1 is a stepped mass with an *editor-only* door reservation. The
    // marked facade remains solid and cannot contribute walkable entrances.
    let mut blocks = BTreeMap::new();
    let size = match role {
        Use::House => [5, 8, 5],
        Use::Shop => [5, 5, 5],
        _ => [5, 6, 5],
    };
    for y in 0..size[1] {
        let inset = i32::from(y >= size[1] - 2);
        for x in inset..size[0] - inset {
            for z in inset..size[2] - inset {
                if x == inset
                    || x == size[0] - inset - 1
                    || z == inset
                    || z == size[2] - inset - 1
                    || y == 0
                    || y == size[1] - 3
                    || y == size[1] - 1
                {
                    blocks.insert(
                        [x, y, z],
                        material(if y == 0 || y == size[1] - 3 {
                            "light_gray_concrete"
                        } else {
                            "white_concrete"
                        }),
                    );
                }
            }
        }
    }
    let purpose = if role == Use::House {
        Purpose::Resident
    } else {
        Purpose::Customer
    };
    Shape {
        size,
        blocks,
        marks: vec![door("reserved", [2, 0, 0], 0, purpose)],
        level: "L1",
        asset: None,
        rotation: 0,
        obstructed: BTreeMap::new(),
    }
}
fn hall() -> Shape {
    // Two separate decks at the same X/Z. Space is deliberately left
    // above the winding flight, including the third block on each ascent.
    let mut blocks = BTreeMap::new();
    for x in 0..5 {
        for z in 0..5 {
            blocks.insert([x, 0, z], material("smooth_stone"));
            blocks.insert([x, 12, z], material("white_concrete"));
            if (x == 0 || x == 4) && (z == 0 || z == 4) {
                for y in 1..=11 {
                    blocks.insert([x, y, z], material("polished_andesite"));
                }
            }
            if z == 4 || x == 0 || x == 4 {
                blocks.insert([x, 8, z], material("white_concrete"));
            }
        }
    }
    for [u, y, v] in [
        [1, 1, 1],
        [1, 2, 2],
        [1, 3, 3],
        [2, 4, 3],
        [3, 5, 3],
        [3, 6, 2],
        [3, 7, 1],
        [2, 8, 1],
        [2, 8, 2],
        [2, 8, 3],
    ] {
        blocks.insert([u, y, v], material("smooth_quartz"));
        // The upper landing spans the return flight. A hanging pier
        // here would block headroom on the fourth ascending step.
        if y > 1 && [u, y, v] != [2, 8, 3] {
            blocks.insert([u, y - 1, v], material("smooth_quartz"));
        }
    }
    Shape {
        size: [5, 13, 5],
        blocks,
        marks: vec![
            door("lower", [2, 0, 0], 0, Purpose::Customer),
            door("upper", [2, 8, 4], 2, Purpose::Public),
        ],
        level: "L2",
        asset: None,
        rotation: 0,
        obstructed: BTreeMap::new(),
    }
}
pub(super) fn fallback(role: Use) -> Shape {
    match role {
        Use::Market | Use::Station | Use::School => hall(),
        _ => mass(role),
    }
}
pub(super) fn prepare(cfg: &City, spec: &Spec, r: &Request) -> Result<Shape, String> {
    let meta = spec.assets.iter().find(|a| match &r.asset_id {
        Some(id) => a.asset_id == *id && Some(a.version) == r.version,
        None => a.role == r.role && r.role != Use::Unknown,
    });
    let bound = cfg.assets.iter().find(|a| {
        r.asset_id.as_ref().map_or_else(
            || meta.is_some_and(|m| m.asset_id == a.id && m.version == a.version),
            |id| *id == a.id && Some(a.version) == r.version,
        )
    });
    if let Some(a) = bound {
        return asset(a, meta.map(|m| m.entrances.as_slice()), r.role);
    }
    let builtin = match r.role {
        Use::Tavern => Some(1),
        Use::Lookout => Some(2),
        _ => None,
    };
    if let Some(i) = builtin {
        return asset(&landmarks::templates()[i], None, r.role);
    }
    // Unannotated legacy assets have exactly one known threshold.
    if matches!(r.role, Use::Shop)
        && let Some(a) = cfg.assets.iter().find(|a| {
            !spec
                .assets
                .iter()
                .any(|m| m.asset_id == a.id && m.version == a.version)
        })
    {
        return asset(a, None, r.role);
    }
    Ok(fallback(r.role))
}
