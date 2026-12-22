//! Archivox decodes Sponge in the client. Only this bounded, transient view crosses IPC.
//! The project persists the original blueprint bytes and Rust history, never a second mutable grid.
use super::*;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Header {
    #[serde(default)]
    format: Option<String>,
    size: [usize; 3],
    offset: [i32; 3],
    palette: Vec<Brush>,
    entities: Vec<usize>,
}
pub(super) fn unpack(input: Vec<u8>) -> Result<(Option<Volume>, Vec<u8>)> {
    if !input.starts_with(b"OWS1") {
        return Ok((None, input));
    }
    let len = u32::from_le_bytes(input.get(4..8).ok_or("蓝图头损坏")?.try_into().unwrap()) as usize;
    if len > 4 * 1024 * 1024 {
        return Err("蓝图元数据过大");
    }
    let (meta, rest) = input[8..].split_at_checked(len).ok_or("蓝图元数据不完整")?;
    let Header {
        format,
        size,
        offset,
        palette,
        entities,
    } = serde_json::from_slice(meta).map_err(|_| "无法解析蓝图调色板")?;
    if size.iter().any(|n| !(1..=512).contains(n)) || size.iter().product::<usize>() > 1_000_000 {
        return Err("蓝图每轴最多 512 格，总体积最多 1,000,000 格");
    }
    let volume = size.iter().product::<usize>();
    let (cells, original) = rest
        .split_at_checked(2 * volume)
        .ok_or("蓝图方块数据不完整")?;
    if palette.is_empty()
        || palette.len() > 8192
        || entities.len() > volume
        || original.len() > 18 * 1024 * 1024 + 8
    {
        return Err("蓝图数据超过限制");
    }
    let mut world = Volume::new(match format.as_deref().unwrap_or("schem") {
        "schem" => "schem",
        "nbt" => "nbt",
        "litematic" => "litematic",
        _ => return Err("蓝图格式无效"),
    });
    for axis in 0..3 {
        world.min[axis] = offset[axis];
        world.max[axis] = offset[axis]
            .checked_add(size[axis] as i32 - 1)
            .ok_or("蓝图偏移越界")?;
    }
    let mut ids = Vec::with_capacity(palette.len());
    for b in palette {
        if b.properties.values().any(|v| !matches!(v, Value::Text(_))) {
            return Err("Java 蓝图属性必须为文本");
        }
        let state = b.state()?;
        if ids.is_empty() && (!state.is_air() || !state.properties().is_empty()) {
            return Err("蓝图零号状态必须为空气");
        }
        let skip = state.id() == "minecraft:structure_void";
        let id = world.register(state)?;
        ids.push((id, skip));
    }
    let at = |i: usize| {
        [
            offset[0] + (i % size[0]) as i32,
            offset[1] + (i / size[0] / size[2]) as i32,
            offset[2] + (i / size[0] % size[2]) as i32,
        ]
    };
    for (i, cell) in cells.as_chunks::<2>().0.iter().enumerate() {
        let index = u16::from_le_bytes(*cell) as usize;
        if index == 65535 && world.source != "schem" {
            continue;
        }
        let &(id, skip) = ids.get(index).ok_or("蓝图引用了不存在的方块")?;
        if skip {
            continue;
        }
        if id == 0 {
            world.grid.insert(at(i), 0);
        } else {
            world.put(at(i), id)?;
        }
    }
    for i in entities {
        if i >= volume
            || world.grid.get(at(i)).is_none_or(|&v| v == 0)
            || !world.entity_cells.insert(at(i))
        {
            return Err("蓝图方块实体位置无效");
        }
    }
    Ok((Some(world), original.to_vec()))
}

#[derive(Serialize)]
pub struct SchematicDelta {
    palette: Vec<Brush>,
    writes: Vec<[i32; 4]>,
}
impl Editor {
    pub fn check_schematic(&self, token: u64) -> Result<&'static str> {
        if token != self.token
            || self.pending.is_some()
            || !matches!(self.base.source, "schem" | "nbt" | "litematic")
        {
            return Err("请先应用或取消预览，并确认当前 Java 蓝图未切换");
        }
        Ok(self.base.source)
    }
    pub fn schematic_delta(&self, token: u64) -> Result<SchematicDelta> {
        self.check_schematic(token)?;
        let mut palette = Vec::new();
        let mut ids = BTreeMap::new();
        let mut writes = Vec::new();
        for at in self.net_changes(MAX_CELLS)? {
            let id =
                tools::known(&self.current, at).ok_or("蓝图变化涉及受保护的方块实体或未知区域")?;
            let index = ids.entry(id).or_insert_with(|| {
                palette.push(tools::brush(&self.current.states[id as usize]));
                palette.len() as i32 - 1
            });
            writes.push([at[0], at[1], at[2], *index]);
        }
        Ok(SchematicDelta { palette, writes })
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn input(ids: &[u16], entities: &[usize]) -> Vec<u8> {
        let meta=serde_json::to_vec(&json!({
         "size":[3,1,1],"offset":[-17,2,4],"entities":entities,
         "palette":[{"id":"minecraft:air"},{"id":"minecraft:chest"},{"id":"minecraft:structure_void"}]
        })).unwrap();
        let mut data = b"OWS1".to_vec();
        data.extend_from_slice(&(meta.len() as u32).to_le_bytes());
        data.extend(meta);
        for id in ids {
            data.extend_from_slice(&id.to_le_bytes());
        }
        // Transport stub, the gzip codec itself is exercised by the desktop test.
        data.extend_from_slice(&[31, 139, 8, 0]);
        data
    }
    fn point(x: i32) -> Action {
        serde_json::from_value(json!({"action":"preview","stroke":{"min":[x,2,4],"max":[x,2,4],"brush":{"id":"minecraft:glass"}}})).unwrap()
    }
    #[test]
    fn reject_invalid_indices_duplicate_entities_and_truncated_frames() {
        for data in [
            input(&[1, 4, 0], &[]),
            input(&[1, 0, 0], &[0, 0]),
            input(&[1, 0, 0], &[1]),
            input(&[1, 0, 0], &[3]),
            input(&[1], &[]),
            b"OWS1".to_vec(),
        ] {
            assert!(Editor::open(data, 0, 5).is_err());
        }
    }
    #[test]
    fn opaque_entities_and_void_are_unwritable_and_deltas_use_absolute_coordinates() {
        let (mut e, _) = Editor::open(input(&[1, 0, 2], &[0]), 0, 5).unwrap();
        let old = e.token;
        for x in [-18, -17, -15, -14] {
            assert!(e.run(old, point(x)).is_err());
        }
        e.run(old, point(-16)).unwrap();
        assert!(e.schematic_delta(e.token).is_err());
        e.run(e.token, Action::Commit).unwrap();
        assert!(e.schematic_delta(old).is_err());
        assert_eq!(e.schematic_delta(e.token).unwrap().writes, [[-16, 2, 4, 0]]);
        e.run(e.token, Action::Undo).unwrap();
        assert!(e.schematic_delta(e.token).unwrap().writes.is_empty());
    }
}
