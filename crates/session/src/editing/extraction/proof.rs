//! Bounded, in-process receipts for immutable native selections. The desktop
//! deliberately closes Browser on entering the workbench. Keep no world file,
//! database, or excluded entity payload alive across that handoff.
use super::{BedrockCopy, Point, SnapshotExtras, entity};
use entity::migration::Mode;
use owf_formats::{
    Volume,
    structure::{BedrockPaletteEntry, NbtValue as N},
};
use owf_world::block::{BlockState, PropertyValue as P};
use std::{
    collections::{BTreeMap, VecDeque},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

const MAX_BYTES: usize = 24 * 1024 * 1024;
const NONE: u16 = u16::MAX;
struct Receipt {
    id: u64,
    min: Point,
    size: Point,
    mode: Mode,
    slots: Vec<u16>,
    states: BTreeMap<u16, (BlockState, i32)>,
    entities: BTreeMap<usize, Vec<u8>>,
    versions: BTreeMap<usize, i32>,
    partners: BTreeMap<usize, Point>,
    bytes: usize,
}
static NEXT: AtomicU64 = AtomicU64::new(1);
static CACHE: Mutex<VecDeque<Arc<Receipt>>> = Mutex::new(VecDeque::new());
const ERROR: &str = "原生状态凭证已过期，请从世界重新提取";
fn point(min: Point, [x, _, z]: Point, i: usize) -> Point {
    let i = i as i32;
    [min[0] + i % x, min[1] + i / x / z, min[2] + i / x % z]
}
pub(crate) fn issue(
    world: &Volume,
    mode: Mode,
    [min, size]: [Point; 2],
    cells: &[(usize, u16)],
    restricted: &[(usize, &str)],
    entities: &[(usize, String)],
    linked: &BTreeMap<usize, (Point, Point)>,
) -> Result<u64, String> {
    let mut slots = vec![NONE; size.into_iter().product::<i32>() as usize];
    let mut states = BTreeMap::new();
    let mut versions = BTreeMap::new();
    let mut partners = BTreeMap::new();
    let mut bytes = slots.len() * 2;
    for &(i, _) in cells {
        if restricted.binary_search_by_key(&i, |r| r.0).is_ok() {
            continue;
        }
        let at = point(min, size, i);
        let id = world.grid.get(at).copied().unwrap_or(0);
        if let Some(version) = world.bedrock_entities.get(&at).and_then(|e| e.version) {
            versions.insert(i, version);
            bytes += 80;
        }
        if let Some(&(_, peer)) = linked.get(&i) {
            partners.insert(i, peer);
            bytes += 80;
        }
        slots[i] = id;
        if let std::collections::btree_map::Entry::Vacant(e) = states.entry(id) {
            let state = &world.states[id as usize];
            bytes += 256
                + state.id().len()
                + state
                    .properties()
                    .iter()
                    .map(|(key, v)| {
                        128 + key.len()
                            + match v {
                                P::String(s) => s.len(),
                                _ => 0,
                            }
                    })
                    .sum::<usize>();
            if bytes > MAX_BYTES {
                return Err("原生快照状态超过内存预算".into());
            }
            e.insert((
                state.clone(),
                world.bedrock_versions.get(&id).copied().unwrap_or(0),
            ));
        }
    }
    let mut payloads = BTreeMap::new();
    for (i, s) in entities {
        let raw = entity::b64_decode(s)?;
        bytes += raw.len() + 96;
        if bytes > MAX_BYTES {
            return Err("原生快照实体超过内存预算".into());
        }
        payloads.insert(*i, raw);
    }
    if bytes > MAX_BYTES {
        return Err("原生快照超过内存预算".into());
    }
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    let mut cache = CACHE.lock().map_err(|_| ERROR)?;
    while cache.len() >= 8 || cache.iter().map(|r| r.bytes).sum::<usize>() + bytes > MAX_BYTES {
        cache.pop_front();
    }
    cache.push_back(Arc::new(Receipt {
        id,
        mode,
        min,
        size,
        states,
        slots,
        entities: payloads,
        versions,
        partners,
        bytes,
    }));
    Ok(id)
}

pub(super) fn verify(
    copy: &BedrockCopy,
    palette: &[BlockState],
    versions: &BTreeMap<usize, i32>,
    extras: &mut SnapshotExtras,
) -> Result<(), String> {
    let Some(id) = copy.native_proof else {
        return Ok(());
    };
    let r = CACHE
        .lock()
        .map_err(|_| ERROR)?
        .iter()
        .find(|v| v.id == id)
        .cloned()
        .ok_or(ERROR)?;
    if r.mode != copy.mode {
        return Err("副本模式与世界提取记录不一致".into());
    }
    let mut doors = BTreeMap::new();
    let mut included_pairs = BTreeMap::new();
    for &(i, k) in &copy.cells {
        let at = point(copy.min, copy.size, i);
        let mut delta = [0; 3];
        for a in 0..3 {
            delta[a] = at[a]
                .checked_sub(r.min[a])
                .filter(|v| (0..r.size[a]).contains(v))
                .ok_or("副本坐标超出已核对来源")?;
        }
        let [x, y, z] = delta;
        let j = (x + r.size[0] * (z + r.size[2] * y)) as usize;
        let (state, version) = r
            .states
            .get(&r.slots[j])
            .ok_or_else(|| format!("副本包含原选区孔洞或不可迁移方块 {at:?}"))?;
        if &palette[k] != state
            || copy.entities.get(&i) != r.entities.get(&j)
            || versions.get(&i) != r.versions.get(&j)
        {
            return Err(format!("副本的原生状态或实体已变化 {at:?}"));
        }
        if let Some(&peer) = r.partners.get(&j) {
            included_pairs.insert(at, peer);
        }
        if state.is_air() || entity::migration::shell(state.id()).is_some() {
            continue;
        }
        let name = state
            .id()
            .strip_prefix("minecraft:")
            .ok_or("仅支持已核对的原版方块")?;
        if crate::block_eligibility::unsafe_snapshot_block(name)
            || matches!(
                name,
                "piston"
                    | "sticky_piston"
                    | "moving_piston"
                    | "piston_head"
                    | "piston_arm_collision"
                    | "sticky_piston_arm_collision"
                    | "brewing_stand"
                    | "beacon"
                    | "skull"
                    | "lectern"
                    | "decorated_pot"
                    | "bee_nest"
                    | "beehive"
                    | "ender_chest"
                    | "campfire"
                    | "soul_campfire"
                    | "conduit"
            )
        {
            return Err(format!("特殊方块不能按裸状态复制 {} {at:?}", state.id()));
        }
        if name.ends_with("_door") || name == "wooden_door" {
            let Some(P::Bool(upper)) = state.property("upper_block_bit") else {
                return Err(format!("门缺少上下半状态 {at:?}"));
            };
            let mut peer = at;
            peer[1] = peer[1]
                .checked_add(if *upper { -1 } else { 1 })
                .ok_or("门配对坐标越界")?;
            doors.insert(at, (peer, name));
        }
        if *version <= 0 || extras.native.contains_key(state) {
            continue;
        }
        let fields = state
            .properties()
            .iter()
            .map(|(key, val)| {
                (
                    key.clone(),
                    match val {
                        P::Bool(b) => N::Byte(i8::from(*b)),
                        P::Int(n) => N::Int(*n),
                        P::String(s) => N::String(s.clone()),
                    },
                )
            })
            .collect();
        let entry = BedrockPaletteEntry::new(state.id(), fields, *version)
            .map_err(|_| "原生方块状态无效")?;
        extras.native.insert(state.clone(), entry);
    }
    for (&at, &peer) in &included_pairs {
        if included_pairs.get(&peer) != Some(&at) {
            return Err(format!("请完整选择床或双箱两半 {at:?} 与 {peer:?}"));
        }
    }
    for (&at, &(peer, name)) in &doors {
        if doors.get(&peer) != Some(&(at, name)) {
            return Err(format!("请同时选择门的上下半 {at:?} 与 {peer:?}"));
        }
    }
    Ok(())
}
