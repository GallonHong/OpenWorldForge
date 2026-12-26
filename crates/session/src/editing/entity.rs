//! Sparse block-entity payloads, safety validation, summaries, pairing, and cross-platform conversion.
//!
//! All entity payloads preserve exact wire NBT types via bounded LE (Bedrock) or BE (Java) NBT
//! byte buffers. Security blocks (`CommandBlock`, `StructureBlock`, `LootTable`, dangerous
//! `clickEvent`, etc.) are hard-rejected and can never be bypassed with `allow_partial`.

pub(crate) mod migration;
use super::{Deserialize, Serialize};
use owf_formats::structure::{
    NbtRoot, NbtValue, StructureLimits, read_be_root, read_le_root, write_be_root, write_le_root,
};
use owf_world::block::BlockState;
use owf_world::tools::{Mirror, RotationY};

pub const MAX_ENTITY_BYTES: usize = 64 * 1024;
pub const MAX_ENTITY_DEPTH: usize = 16;
pub const MAX_TOTAL_ENTITY_BYTES: usize = 8 * 1024 * 1024;
const MAX_SIGN_LINE_CHARS: usize = 128;

pub fn entity_limits() -> StructureLimits {
    StructureLimits {
        max_input_bytes: MAX_ENTITY_BYTES,
        max_decompressed_bytes: MAX_ENTITY_BYTES,
        max_nbt_depth: MAX_ENTITY_DEPTH,
        max_nbt_tags: 4096,
        max_string_bytes: 16 * 1024,
        max_total_alloc_bytes: 256 * 1024,
        ..Default::default()
    }
}

/// Lossless serialized block-entity payload persisted inside `OWE1` projects and `Patch` steps.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "platform", content = "nbt", rename_all = "lowercase")]
pub enum EntityPayload {
    /// Little-endian NBT root (empty name) holding Bedrock `block_entity_data` fields.
    Bedrock(Vec<u8>),
    /// Big-endian NBT root (empty name) holding normalized Java `{ Id, Pos, Data }`.
    Java(Vec<u8>),
}

impl EntityPayload {
    pub fn byte_len(&self) -> usize {
        match self {
            Self::Bedrock(b) | Self::Java(b) => b.len(),
        }
    }

    pub fn from_bedrock_fields(fields: Vec<(String, NbtValue)>) -> Result<Self, &'static str> {
        let raw = write_le_root(&NbtRoot {
            name: String::new(),
            entries: fields,
        })
        .map_err(|_| "无法序列化基岩方块实体")?;
        if raw.len() > MAX_ENTITY_BYTES {
            return Err("单个方块实体超过 64 KiB 限制");
        }
        Ok(Self::Bedrock(raw))
    }

    pub fn from_java_root(root: &NbtRoot) -> Result<Self, &'static str> {
        let raw = write_be_root(root).map_err(|_| "无法序列化 Java 方块实体")?;
        if raw.len() > MAX_ENTITY_BYTES {
            return Err("单个方块实体超过 64 KiB 限制");
        }
        Ok(Self::Java(raw))
    }

    pub fn decode_bedrock(&self) -> Result<Vec<(String, NbtValue)>, &'static str> {
        let Self::Bedrock(raw) = self else {
            return Err("实体平台类型不是基岩版");
        };
        if raw.len() > MAX_ENTITY_BYTES {
            return Err("单个方块实体超过 64 KiB 限制");
        }
        read_le_root(raw, entity_limits())
            .map(|r| r.entries)
            .map_err(|_| "基岩方块实体 NBT 已损坏或超限")
    }

    pub fn decode_java(&self) -> Result<NbtRoot, &'static str> {
        let Self::Java(raw) = self else {
            return Err("实体平台类型不是 Java 版");
        };
        if raw.len() > MAX_ENTITY_BYTES {
            return Err("单个方块实体超过 64 KiB 限制");
        }
        read_be_root(raw, entity_limits()).map_err(|_| "Java 方块实体 NBT 已损坏或超限")
    }

    pub fn summary(&self) -> Option<EntitySummary> {
        match self {
            Self::Bedrock(_) => self.decode_bedrock().ok().map(|f| summarize_bedrock(&f)),
            Self::Java(_) => self.decode_java().ok().map(|r| summarize_java(&r)),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ItemSummary {
    pub slot: i32,
    pub id: String,
    pub count: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// Safe, plain-text read-only preview exposed to desktop UI.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct EntitySummary {
    pub id: String,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_name: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sign_lines: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub back_sign_lines: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub items: Vec<ItemSummary>,
}

/// Migration policy verdict for a single block entity or paired group.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum EntityVerdict {
    Allow,
    /// Hard safety block — NEVER skippable via `allow_partial`.
    SafetyBlocked(String),
    /// Unsupported / lossy / incomplete — may be skipped only when `allow_partial == true`.
    Unsupported(String),
}

// ---------- Compact RFC 4648 base64 (no external dependency) ----------

const B64_TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn b64_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_TABLE[((n >> 18) & 63) as usize] as char);
        out.push(B64_TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            B64_TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            B64_TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub fn b64_decode(input: &str) -> Result<Vec<u8>, &'static str> {
    let bytes = input.as_bytes();
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    if !bytes.len().is_multiple_of(4) {
        return Err("Base64 长度无效");
    }
    let val = |c: u8| -> Option<u32> {
        match c {
            b'A'..=b'Z' => Some((c - b'A') as u32),
            b'a'..=b'z' => Some((c - b'a' + 26) as u32),
            b'0'..=b'9' => Some((c - b'0' + 52) as u32),
            b'+' => Some(62),
            b'/' => Some(63),
            _ => None,
        }
    };
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes.as_chunks::<4>().0 {
        let a = val(chunk[0]).ok_or("Base64 字符无效")?;
        let b = val(chunk[1]).ok_or("Base64 字符无效")?;
        let pad2 = chunk[2] == b'=';
        let pad3 = chunk[3] == b'=';
        if pad2 && !pad3 {
            return Err("Base64 填充无效");
        }
        let c = if pad2 {
            0
        } else {
            val(chunk[2]).ok_or("Base64 字符无效")?
        };
        let d = if pad3 {
            0
        } else {
            val(chunk[3]).ok_or("Base64 字符无效")?
        };
        let n = (a << 18) | (b << 12) | (c << 6) | d;
        out.push(((n >> 16) & 0xff) as u8);
        if !pad2 {
            out.push(((n >> 8) & 0xff) as u8);
        }
        if !pad3 {
            out.push((n & 0xff) as u8);
        }
    }
    Ok(out)
}

// ---------- Field helpers ----------

pub fn find_field<'a>(fields: &'a [(String, NbtValue)], key: &str) -> Option<&'a NbtValue> {
    fields.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

pub fn set_field(fields: &mut Vec<(String, NbtValue)>, key: &str, value: NbtValue) {
    if let Some((_, existing)) = fields.iter_mut().find(|(k, _)| k == key) {
        *existing = value;
    } else {
        fields.push((key.to_owned(), value));
    }
}

pub fn get_str<'a>(fields: &'a [(String, NbtValue)], key: &str) -> Option<&'a str> {
    match find_field(fields, key) {
        Some(NbtValue::String(s)) => Some(s.as_str()),
        _ => None,
    }
}

pub fn get_int(fields: &[(String, NbtValue)], key: &str) -> Option<i32> {
    match find_field(fields, key) {
        Some(NbtValue::Int(v)) => Some(*v),
        Some(NbtValue::Short(v)) => Some(i32::from(*v)),
        Some(NbtValue::Byte(v)) => Some(i32::from(*v)),
        _ => None,
    }
}

pub fn is_nonzero_num(v: &NbtValue) -> bool {
    match v {
        NbtValue::Byte(n) => *n != 0,
        NbtValue::Short(n) => *n != 0,
        NbtValue::Int(n) => *n != 0,
        NbtValue::Long(n) => *n != 0,
        _ => false,
    }
}

// ---------- Safety scanning (hard-reject dangerous payloads) ----------

fn is_dangerous_entity_id(id: &str) -> bool {
    let bare = id.strip_prefix("minecraft:").unwrap_or(id);
    matches!(
        bare,
        "CommandBlock"
            | "command_block"
            | "chain_command_block"
            | "repeating_command_block"
            | "StructureBlock"
            | "structure_block"
            | "Jigsaw"
            | "jigsaw"
            | "MobSpawner"
            | "mob_spawner"
            | "EndGateway"
            | "end_gateway"
    )
}

fn check_json_safety(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if !(trimmed.starts_with('{') || trimmed.starts_with('[')) {
        return None;
    }
    let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return None;
    };
    fn walk(v: &serde_json::Value, depth: usize) -> Option<String> {
        if depth > 12 {
            return Some(String::from("文本组件嵌套过深，存在安全风险"));
        }
        match v {
            serde_json::Value::Object(map) => {
                if let Some(click) = map
                    .get("clickEvent")
                    .or_else(|| map.get("click_event"))
                    .and_then(|c| c.as_object())
                {
                    let action = click.get("action").and_then(|a| a.as_str()).unwrap_or("");
                    if matches!(
                        action,
                        "run_command" | "open_file" | "suggest_command" | "open_url"
                    ) {
                        return Some(format!("检测到危险交互事件 clickEvent.{action}，禁止复制"));
                    }
                }
                for child in map.values() {
                    if let Some(msg) = walk(child, depth + 1) {
                        return Some(msg);
                    }
                }
                None
            }
            serde_json::Value::Array(arr) => {
                for item in arr {
                    if let Some(msg) = walk(item, depth + 1) {
                        return Some(msg);
                    }
                }
                None
            }
            _ => None,
        }
    }
    walk(&val, 0)
}

fn scan_nbt_safety(value: &NbtValue, depth: usize) -> Option<String> {
    if depth > MAX_ENTITY_DEPTH {
        return Some(String::from("方块实体 NBT 嵌套超过 16 层，已拒绝"));
    }
    match value {
        NbtValue::Compound(entries) => {
            for (k, v) in entries {
                if matches!(k.as_str(), "clickEvent" | "click_event")
                    && let NbtValue::Compound(event) = v
                    && let Some(action) = get_str(event, "action")
                    && matches!(
                        action,
                        "run_command" | "open_file" | "suggest_command" | "open_url"
                    )
                {
                    return Some(format!("检测到危险交互事件 {k}.{action}，禁止复制"));
                }
                if matches!(k.as_str(), "LootTable" | "LootTableSeed") {
                    return Some(format!("检测到未验证战利品生成标签 {k}，禁止自动复制"));
                }
                if k == "Command" {
                    return Some(String::from("检测到可执行命令字段 Command，禁止自动复制"));
                }
                if k == "id"
                    && let NbtValue::String(s) = v
                    && is_dangerous_entity_id(s)
                {
                    return Some(format!("禁止自动复制危险实体 {s}"));
                }
                if let Some(msg) = scan_nbt_safety(v, depth + 1) {
                    return Some(msg);
                }
            }
            None
        }
        NbtValue::List { items, .. } => {
            for item in items {
                if let Some(msg) = scan_nbt_safety(item, depth + 1) {
                    return Some(msg);
                }
            }
            None
        }
        NbtValue::String(s) => check_json_safety(s),
        _ => None,
    }
}

// ---------- Validation (same-platform) ----------

// Missing Items denotes an empty container; malformed Items must never be
// silently converted to one. Validate indices before either edition converts.
fn inventory<'a>(
    fields: &'a [(String, NbtValue)],
    slots: i32,
    key: &str,
) -> Result<&'a [NbtValue], String> {
    let Some(value) = find_field(fields, "Items") else {
        return Ok(&[]);
    };
    let NbtValue::List { elem_type, items } = value else {
        return Err("容器 Items 必须为列表".into());
    };
    if *elem_type != 10 && !(*elem_type == 0 && items.is_empty()) {
        return Err("容器 Items 必须是复合标签列表".into());
    }
    let mut occupied = 0u32;
    for item in items {
        let NbtValue::Compound(fields) = item else {
            return Err("容器物品条目格式无效".into());
        };
        let slot = get_int(fields, "Slot").ok_or("容器物品缺少 Slot 字段")?;
        if !(0..slots).contains(&slot) {
            return Err(format!("容器槽位 {slot} 超出范围"));
        }
        if occupied & (1 << slot) != 0 {
            return Err(format!("容器槽位 {slot} 重复"));
        }
        occupied |= 1 << slot;
        let name = get_str(fields, key).unwrap_or("");
        let count = get_int(fields, "Count").unwrap_or(0);
        if name.is_empty() || !(1..=127).contains(&count) {
            return Err(format!("槽位 {slot} 物品数据异常（{name} x{count}）"));
        }
    }
    Ok(items)
}

fn validate_inventory(fields: &[(String, NbtValue)], slots: i32, key: &str) -> EntityVerdict {
    match inventory(fields, slots, key) {
        Ok(_) => EntityVerdict::Allow,
        Err(reason) => EntityVerdict::Unsupported(reason),
    }
}

pub fn validate_bedrock_entity(fields: &[(String, NbtValue)]) -> EntityVerdict {
    let id = get_str(fields, "id").unwrap_or("");
    if id.is_empty() {
        return EntityVerdict::Unsupported(String::from("基岩方块实体缺少有效 id"));
    }
    if is_dangerous_entity_id(id) {
        return EntityVerdict::SafetyBlocked(format!("危险方块实体 {id} 禁止自动复制"));
    }
    if let Some(msg) = scan_nbt_safety(&NbtValue::Compound(fields.to_vec()), 0) {
        return EntityVerdict::SafetyBlocked(msg);
    }
    match id {
        "Chest" | "TrappedChest" | "Barrel" | "ShulkerBox" => {
            validate_inventory(fields, 27, "Name")
        }
        "Hopper" => validate_inventory(fields, 5, "Name"),
        "Dispenser" | "Dropper" => validate_inventory(fields, 9, "Name"),
        "Furnace" | "BlastFurnace" | "Smoker" => {
            let busy = ["BurnTime", "CookTime", "BurnDuration"]
                .iter()
                .any(|k| find_field(fields, k).is_some_and(is_nonzero_num));
            let has_recipes = find_field(fields, "StoredXPInt").is_some_and(is_nonzero_num);
            if busy || has_recipes {
                EntityVerdict::Unsupported(format!(
                    "熔炉类实体 {id} 含活跃燃烧/烹饪进度或经验，暂不自动迁移"
                ))
            } else {
                EntityVerdict::Allow
            }
        }
        "Sign" | "HangingSign" => EntityVerdict::Allow,
        other => EntityVerdict::Unsupported(format!("未支持的基岩方块实体类型 {other}")),
    }
}

pub fn validate_java_entity(shell_id: &str, root: &NbtRoot) -> EntityVerdict {
    let Some(id) = get_str(&root.entries, "Id") else {
        return EntityVerdict::Unsupported(String::from("Java 方块实体缺少有效 Id"));
    };
    let full_id = if id.contains(':') {
        id.to_owned()
    } else {
        format!("minecraft:{id}")
    };
    if is_dangerous_entity_id(&full_id) {
        return EntityVerdict::SafetyBlocked(format!("危险方块实体 {full_id} 禁止自动复制"));
    }
    let Some(NbtValue::Compound(data)) = find_field(&root.entries, "Data") else {
        return EntityVerdict::Unsupported(String::from("Java 方块实体缺少 Data 复合标签"));
    };
    if let Some(msg) = scan_nbt_safety(&NbtValue::Compound(data.clone()), 0) {
        return EntityVerdict::SafetyBlocked(msg);
    }
    if let Some(expected) = expected_java_entity_id(shell_id)
        && expected != full_id
    {
        return EntityVerdict::Unsupported(format!(
            "外壳方块 {shell_id} 与实体 {full_id} 不匹配（预期 {expected}）"
        ));
    }
    match full_id.as_str() {
        "minecraft:chest"
        | "minecraft:trapped_chest"
        | "minecraft:barrel"
        | "minecraft:shulker_box" => validate_inventory(data, 27, "id"),
        "minecraft:hopper" => validate_inventory(data, 5, "id"),
        "minecraft:dispenser" | "minecraft:dropper" => validate_inventory(data, 9, "id"),
        "minecraft:furnace" | "minecraft:blast_furnace" | "minecraft:smoker" => {
            let busy = ["BurnTime", "CookTime", "CookTimeTotal"]
                .iter()
                .any(|k| find_field(data, k).is_some_and(is_nonzero_num));
            let has_recipes = matches!(
                find_field(data, "RecipesUsed"),
                Some(NbtValue::Compound(r)) if !r.is_empty()
            );
            if busy || has_recipes {
                EntityVerdict::Unsupported(format!(
                    "熔炉类实体 {full_id} 含活跃燃烧/烹饪进度或配方记录，暂不自动迁移"
                ))
            } else {
                EntityVerdict::Allow
            }
        }
        "minecraft:sign" | "minecraft:hanging_sign" => EntityVerdict::Allow,
        other => EntityVerdict::Unsupported(format!("未支持的 Java 方块实体类型 {other}")),
    }
}

/// Shell-to-entity matching subset derived from Java 1.20.1 `vanillaBlockEntities.json` (Archivox).
pub fn expected_java_entity_id(shell_id: &str) -> Option<&'static str> {
    let bare = shell_id.strip_prefix("minecraft:")?;
    match bare {
        "chest" => Some("minecraft:chest"),
        "trapped_chest" => Some("minecraft:trapped_chest"),
        "barrel" => Some("minecraft:barrel"),
        "hopper" => Some("minecraft:hopper"),
        "dispenser" => Some("minecraft:dispenser"),
        "dropper" => Some("minecraft:dropper"),
        "furnace" => Some("minecraft:furnace"),
        "blast_furnace" => Some("minecraft:blast_furnace"),
        "smoker" => Some("minecraft:smoker"),
        s if s == "shulker_box" || s.ends_with("_shulker_box") => Some("minecraft:shulker_box"),
        s if s.ends_with("_hanging_sign") => Some("minecraft:hanging_sign"),
        s if s.ends_with("_sign") => Some("minecraft:sign"),
        "command_block" | "chain_command_block" | "repeating_command_block" => {
            Some("minecraft:command_block")
        }
        "structure_block" => Some("minecraft:structure_block"),
        "jigsaw" => Some("minecraft:jigsaw"),
        "spawner" => Some("minecraft:mob_spawner"),
        _ => None,
    }
}

// ---------- Summaries (safe plain text only) ----------

fn plain_text_from_java_json(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) else {
        return raw.to_owned();
    };
    fn extract(v: &serde_json::Value, out: &mut String, depth: usize) {
        if depth > 8 {
            return;
        }
        match v {
            serde_json::Value::String(s) => out.push_str(s),
            serde_json::Value::Object(map) => {
                if let Some(t) = map.get("text").and_then(|t| t.as_str()) {
                    out.push_str(t);
                }
                if let Some(extra) = map.get("extra").and_then(|e| e.as_array()) {
                    for e in extra {
                        extract(e, out, depth + 1);
                    }
                }
            }
            serde_json::Value::Array(arr) => {
                for item in arr {
                    extract(item, out, depth + 1);
                }
            }
            _ => {}
        }
    }
    let mut s = String::new();
    extract(&val, &mut s, 0);
    s
}

fn summarize_bedrock(fields: &[(String, NbtValue)]) -> EntitySummary {
    let id = get_str(fields, "id").unwrap_or("Unknown").to_owned();
    let custom_name = get_str(fields, "CustomName").map(str::to_owned);
    let mut sign_lines = Vec::new();
    let mut back_sign_lines = Vec::new();
    let mut items = Vec::new();
    let kind = match id.as_str() {
        "Sign" | "HangingSign" => {
            if let Some(NbtValue::Compound(ft)) = find_field(fields, "FrontText")
                && let Some(text) = get_str(ft, "Text")
            {
                sign_lines = text.split('\n').map(str::to_owned).collect();
            } else if let Some(text) = get_str(fields, "Text") {
                sign_lines = text.split('\n').map(str::to_owned).collect();
            }
            if let Some(NbtValue::Compound(bt)) = find_field(fields, "BackText")
                && let Some(text) = get_str(bt, "Text")
                && !text.is_empty()
            {
                back_sign_lines = text.split('\n').map(str::to_owned).collect();
            }
            "sign"
        }
        "Chest" | "TrappedChest" | "Barrel" | "ShulkerBox" | "Hopper" | "Dispenser" | "Dropper"
        | "Furnace" | "BlastFurnace" | "Smoker" => {
            if let Some(NbtValue::List {
                items: nbt_items, ..
            }) = find_field(fields, "Items")
            {
                for entry in nbt_items {
                    if let NbtValue::Compound(f) = entry {
                        let slot = get_int(f, "Slot").unwrap_or(-1);
                        let name_id = get_str(f, "Name").unwrap_or("?").to_owned();
                        let count = get_int(f, "Count").unwrap_or(0);
                        let display_name = find_field(f, "tag")
                            .and_then(|t| t.field("display"))
                            .and_then(|d| d.field("Name"))
                            .and_then(|n| match n {
                                NbtValue::String(s) => Some(s.clone()),
                                _ => None,
                            });
                        items.push(ItemSummary {
                            slot,
                            id: name_id,
                            count,
                            name: display_name,
                        });
                    }
                }
            }
            "container"
        }
        _ => "other",
    };
    EntitySummary {
        id,
        kind: kind.to_owned(),
        custom_name,
        sign_lines,
        back_sign_lines,
        items,
    }
}

fn summarize_java(root: &NbtRoot) -> EntitySummary {
    let id = get_str(&root.entries, "Id").unwrap_or("unknown").to_owned();
    let data = match find_field(&root.entries, "Data") {
        Some(NbtValue::Compound(d)) => d.as_slice(),
        _ => &[],
    };
    let custom_name = get_str(data, "CustomName").map(plain_text_from_java_json);
    let mut sign_lines = Vec::new();
    let mut back_sign_lines = Vec::new();
    let mut items = Vec::new();
    let kind = match id.as_str() {
        "minecraft:sign" | "minecraft:hanging_sign" | "sign" | "hanging_sign" => {
            if let Some(NbtValue::Compound(ft)) = find_field(data, "front_text")
                && let Some(NbtValue::List { items: msgs, .. }) = find_field(ft, "messages")
            {
                for m in msgs {
                    if let NbtValue::String(s) = m {
                        sign_lines.push(plain_text_from_java_json(s));
                    }
                }
            } else {
                for key in ["Text1", "Text2", "Text3", "Text4"] {
                    if let Some(s) = get_str(data, key) {
                        sign_lines.push(plain_text_from_java_json(s));
                    }
                }
            }
            if let Some(NbtValue::Compound(bt)) = find_field(data, "back_text")
                && let Some(NbtValue::List { items: msgs, .. }) = find_field(bt, "messages")
            {
                let lines: Vec<String> = msgs
                    .iter()
                    .filter_map(|m| match m {
                        NbtValue::String(s) => Some(plain_text_from_java_json(s)),
                        _ => None,
                    })
                    .collect();
                if lines.iter().any(|l| !l.is_empty()) {
                    back_sign_lines = lines;
                }
            }
            "sign"
        }
        "minecraft:chest"
        | "minecraft:trapped_chest"
        | "minecraft:barrel"
        | "minecraft:shulker_box"
        | "minecraft:hopper"
        | "minecraft:dispenser"
        | "minecraft:dropper"
        | "minecraft:furnace"
        | "minecraft:blast_furnace"
        | "minecraft:smoker" => {
            if let Some(NbtValue::List {
                items: nbt_items, ..
            }) = find_field(data, "Items")
            {
                for entry in nbt_items {
                    if let NbtValue::Compound(f) = entry {
                        let slot = get_int(f, "Slot").unwrap_or(-1);
                        let item_id = get_str(f, "id").unwrap_or("?").to_owned();
                        let count = get_int(f, "Count").unwrap_or(0);
                        let display_name = find_field(f, "tag")
                            .and_then(|t| t.field("display"))
                            .and_then(|d| d.field("Name"))
                            .and_then(|n| match n {
                                NbtValue::String(s) => Some(plain_text_from_java_json(s)),
                                _ => None,
                            });
                        items.push(ItemSummary {
                            slot,
                            id: item_id,
                            count,
                            name: display_name,
                        });
                    }
                }
            }
            "container"
        }
        _ => "other",
    };
    EntitySummary {
        id,
        kind: kind.to_owned(),
        custom_name,
        sign_lines,
        back_sign_lines,
        items,
    }
}

// ---------- Coordinate & Double-Chest Pairing Helpers ----------

pub fn rewrite_bedrock_entity_pos(fields: &mut Vec<(String, NbtValue)>, target: [i32; 3]) {
    set_field(fields, "x", NbtValue::Int(target[0]));
    set_field(fields, "y", NbtValue::Int(target[1]));
    set_field(fields, "z", NbtValue::Int(target[2]));
}

pub fn rewrite_java_entity_pos(root: &mut NbtRoot, target: [i32; 3]) {
    set_field(
        &mut root.entries,
        "Pos",
        NbtValue::IntArray(target.to_vec()),
    );
}

pub(super) fn relative_partner(
    world: [i32; 3],
    origin: [i32; 3],
) -> Result<[i32; 3], &'static str> {
    let mut local = [0; 3];
    for i in 0..3 {
        local[i] = world[i]
            .checked_sub(origin[i])
            .ok_or("双箱配对坐标超出整数范围")?;
    }
    Ok(local)
}

pub fn bedrock_is_double_chest(fields: &[(String, NbtValue)]) -> Option<[i32; 3]> {
    let id = get_str(fields, "id")?;
    if !matches!(id, "Chest" | "TrappedChest") {
        return None;
    }
    let px = get_int(fields, "pairx")?;
    let pz = get_int(fields, "pairz")?;
    let y = get_int(fields, "y").unwrap_or(0);
    Some([px, y, pz])
}

/// Computes the expected world coordinate of the paired half of a Java double chest.
pub fn java_double_chest_partner(state: &BlockState, at: [i32; 3]) -> Option<[i32; 3]> {
    if !matches!(state.id(), "minecraft:chest" | "minecraft:trapped_chest") {
        return None;
    }
    let chest_type = match state.property("type") {
        Some(owf_world::block::PropertyValue::String(s)) => s.as_str(),
        _ => return None,
    };
    let facing = match state.property("facing") {
        Some(owf_world::block::PropertyValue::String(s)) => s.as_str(),
        _ => return None,
    };
    let (dx, dz) = match (facing, chest_type) {
        // Looking at the front of the chest, `left` connects to the chest's right-hand side in world coords.
        ("north", "left") | ("south", "right") => (1, 0),
        ("north", "right") | ("south", "left") => (-1, 0),
        ("east", "left") | ("west", "right") => (0, 1),
        ("east", "right") | ("west", "left") => (0, -1),
        _ => return None,
    };
    Some([at[0].checked_add(dx)?, at[1], at[2].checked_add(dz)?])
}

/// Transforms a Bedrock `pairx`/`pairz` coordinate given a source-to-target relative transform.
pub fn transform_bedrock_pair(
    fields: &mut Vec<(String, NbtValue)>,
    new_partner_world: [i32; 3],
    rotation: RotationY,
    mirror: Mirror,
) {
    set_field(fields, "pairx", NbtValue::Int(new_partner_world[0]));
    set_field(fields, "pairz", NbtValue::Int(new_partner_world[2]));
    // Keep pairlead consistent across mirrors: flipping X or Z swaps left/right so invert pairlead if mirrored.
    if matches!(mirror, Mirror::X | Mirror::Z)
        && let Some(lead) = get_int(fields, "pairlead")
    {
        set_field(fields, "pairlead", NbtValue::Byte(i8::from(lead == 0)));
    }
    let _ = rotation;
}

// ---------- Cross-Platform First Batch (Java 1.20.1 <-> Bedrock 1.20.0) ----------

/// Versioned, explicitly audited first-batch vanilla item mapping table `(java_id, bedrock_id)`.
/// Never blindly reuses block-ID mapping tables.
const ITEM_BRIDGE_TABLE: &[(&str, &str)] = &[
    // Building blocks
    ("minecraft:stone", "minecraft:stone"),
    ("minecraft:cobblestone", "minecraft:cobblestone"),
    ("minecraft:dirt", "minecraft:dirt"),
    ("minecraft:oak_planks", "minecraft:oak_planks"),
    ("minecraft:spruce_planks", "minecraft:spruce_planks"),
    ("minecraft:birch_planks", "minecraft:birch_planks"),
    ("minecraft:stone_bricks", "minecraft:stone_bricks"),
    ("minecraft:glass", "minecraft:glass"),
    ("minecraft:oak_log", "minecraft:oak_log"),
    ("minecraft:sand", "minecraft:sand"),
    ("minecraft:gravel", "minecraft:gravel"),
    ("minecraft:torch", "minecraft:torch"),
    ("minecraft:crafting_table", "minecraft:crafting_table"),
    ("minecraft:chest", "minecraft:chest"),
    ("minecraft:barrel", "minecraft:barrel"),
    ("minecraft:gold_block", "minecraft:gold_block"),
    ("minecraft:iron_block", "minecraft:iron_block"),
    ("minecraft:diamond_block", "minecraft:diamond_block"),
    // Common plain items
    ("minecraft:stick", "minecraft:stick"),
    ("minecraft:coal", "minecraft:coal"),
    ("minecraft:charcoal", "minecraft:charcoal"),
    ("minecraft:iron_ingot", "minecraft:iron_ingot"),
    ("minecraft:gold_ingot", "minecraft:gold_ingot"),
    ("minecraft:diamond", "minecraft:diamond"),
    ("minecraft:emerald", "minecraft:emerald"),
    ("minecraft:redstone", "minecraft:redstone"),
    ("minecraft:apple", "minecraft:apple"),
    ("minecraft:bread", "minecraft:bread"),
    ("minecraft:paper", "minecraft:paper"),
    ("minecraft:book", "minecraft:book"),
    ("minecraft:feather", "minecraft:feather"),
    ("minecraft:string", "minecraft:string"),
    ("minecraft:wheat", "minecraft:wheat"),
    ("minecraft:brick", "minecraft:brick"),
];

pub fn map_java_item_to_bedrock(java_id: &str) -> Option<&'static str> {
    ITEM_BRIDGE_TABLE
        .iter()
        .find(|(j, _)| *j == java_id)
        .map(|(_, b)| *b)
}

pub fn map_bedrock_item_to_java(bedrock_id: &str) -> Option<&'static str> {
    ITEM_BRIDGE_TABLE
        .iter()
        .find(|(_, b)| *b == bedrock_id)
        .map(|(j, _)| *j)
}

fn check_pure_java_sign_line(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
        match val {
            serde_json::Value::String(s) => {
                if s.chars().count() > MAX_SIGN_LINE_CHARS {
                    return Err(String::from("告示牌单行超长，拒绝跨版截断"));
                }
                Ok(s)
            }
            serde_json::Value::Object(map) => {
                for key in map.keys() {
                    if key != "text" {
                        return Err(format!("告示牌包含跨版不支持的富文本字段 {key}"));
                    }
                }
                let text = map.get("text").and_then(|v| v.as_str()).unwrap_or("");
                if text.chars().count() > MAX_SIGN_LINE_CHARS {
                    return Err(String::from("告示牌单行超长，拒绝跨版截断"));
                }
                Ok(text.to_owned())
            }
            _ => Err(String::from("告示牌文本组件非纯文本，拒绝跨版降级")),
        }
    } else {
        if raw.chars().count() > MAX_SIGN_LINE_CHARS {
            return Err(String::from("告示牌单行超长，拒绝跨版截断"));
        }
        Ok(raw.to_owned())
    }
}

fn java_plain_json(text: &str) -> String {
    serde_json::json!({ "text": text }).to_string()
}

fn convert_sign_java_to_bedrock(
    java_id: &str,
    data: &[(String, NbtValue)],
    target_world: [i32; 3],
) -> Result<Vec<(String, NbtValue)>, String> {
    let b_id = if java_id.ends_with("hanging_sign") {
        "HangingSign"
    } else {
        "Sign"
    };
    let extract_side = |key: &str| -> Result<(String, bool, bool), String> {
        let Some(NbtValue::Compound(side)) = find_field(data, key) else {
            return Ok((String::new(), false, false));
        };
        if let Some(c) = get_str(side, "color")
            && c != "black"
        {
            return Err(format!(
                "告示牌 {key} 使用了染色 {c}，首批跨版仅支持默认纯文本"
            ));
        }
        let glow = get_int(side, "has_glowing_text").unwrap_or(0) != 0;
        let mut lines = Vec::new();
        if let Some(NbtValue::List { items, .. }) = find_field(side, "messages") {
            if items.len() > 4 {
                return Err(String::from("告示牌超过 4 行，拒绝跨版截断"));
            }
            for m in items {
                let NbtValue::String(s) = m else {
                    return Err(String::from("告示牌消息列表含非字符串标签"));
                };
                lines.push(check_pure_java_sign_line(s)?);
            }
        }
        Ok((lines.join("\n"), glow, false))
    };
    let (front_text, front_glow, _) = if find_field(data, "front_text").is_some() {
        extract_side("front_text")?
    } else {
        let mut lines = Vec::new();
        for k in ["Text1", "Text2", "Text3", "Text4"] {
            if let Some(s) = get_str(data, k) {
                lines.push(check_pure_java_sign_line(s)?);
            }
        }
        (
            lines.join("\n"),
            get_int(data, "GlowingText").unwrap_or(0) != 0,
            false,
        )
    };
    let (back_text, back_glow, _) = extract_side("back_text")?;
    let is_waxed = get_int(data, "is_waxed").unwrap_or(0) != 0;
    if front_glow || back_glow {
        return Err(String::from("告示牌含发光样式，首批跨版仅支持默认纯文本"));
    }
    Ok(vec![
        (String::from("id"), NbtValue::String(b_id.to_owned())),
        (String::from("x"), NbtValue::Int(target_world[0])),
        (String::from("y"), NbtValue::Int(target_world[1])),
        (String::from("z"), NbtValue::Int(target_world[2])),
        (String::from("isMovable"), NbtValue::Byte(1)),
        (String::from("IsWaxed"), NbtValue::Byte(i8::from(is_waxed))),
        (
            String::from("FrontText"),
            NbtValue::Compound(vec![
                (String::from("Text"), NbtValue::String(front_text)),
                (String::from("IgnoreLighting"), NbtValue::Byte(0)),
                (String::from("PersistFormatting"), NbtValue::Byte(1)),
                (String::from("SignTextColor"), NbtValue::Int(-16_777_216)),
            ]),
        ),
        (
            String::from("BackText"),
            NbtValue::Compound(vec![
                (String::from("Text"), NbtValue::String(back_text)),
                (String::from("IgnoreLighting"), NbtValue::Byte(0)),
                (String::from("PersistFormatting"), NbtValue::Byte(1)),
                (String::from("SignTextColor"), NbtValue::Int(-16_777_216)),
            ]),
        ),
    ])
}

fn convert_sign_bedrock_to_java(
    b_id: &str,
    fields: &[(String, NbtValue)],
    target_local: [i32; 3],
) -> Result<NbtRoot, String> {
    let java_id = if b_id == "HangingSign" {
        "minecraft:hanging_sign"
    } else {
        "minecraft:sign"
    };
    let read_side = |key: &str| -> Result<Vec<NbtValue>, String> {
        let text = if let Some(NbtValue::Compound(side)) = find_field(fields, key) {
            if get_int(side, "IgnoreLighting").unwrap_or(0) != 0 {
                return Err(format!("基岩告示牌 {key} 含发光样式，首批跨版仅支持纯文本"));
            }
            if let Some(color) = get_int(side, "SignTextColor")
                && color != -16_777_216
                && color != 0
            {
                return Err(format!(
                    "基岩告示牌 {key} 含非默认颜色，首批跨版仅支持纯文本"
                ));
            }
            get_str(side, "Text").unwrap_or("")
        } else if key == "FrontText" {
            get_str(fields, "Text").unwrap_or("")
        } else {
            ""
        };
        let raw_lines: Vec<&str> = if text.is_empty() {
            vec!["", "", "", ""]
        } else {
            text.split('\n').collect()
        };
        if raw_lines.len() > 4 {
            return Err(String::from("基岩告示牌超过 4 行，拒绝跨版截断"));
        }
        let mut msgs = Vec::with_capacity(4);
        for i in 0..4 {
            let line = raw_lines.get(i).copied().unwrap_or("");
            if line.chars().count() > MAX_SIGN_LINE_CHARS {
                return Err(String::from("基岩告示牌单行超长，拒绝跨版截断"));
            }
            msgs.push(NbtValue::String(java_plain_json(line)));
        }
        Ok(msgs)
    };
    let front_msgs = read_side("FrontText")?;
    let back_msgs = read_side("BackText")?;
    let is_waxed = get_int(fields, "IsWaxed").unwrap_or(0) != 0;
    Ok(NbtRoot {
        name: String::new(),
        entries: vec![
            (String::from("Id"), NbtValue::String(java_id.to_owned())),
            (
                String::from("Pos"),
                NbtValue::IntArray(target_local.to_vec()),
            ),
            (
                String::from("Data"),
                NbtValue::Compound(vec![
                    (String::from("is_waxed"), NbtValue::Byte(i8::from(is_waxed))),
                    (
                        String::from("front_text"),
                        NbtValue::Compound(vec![
                            (
                                String::from("color"),
                                NbtValue::String(String::from("black")),
                            ),
                            (String::from("has_glowing_text"), NbtValue::Byte(0)),
                            (
                                String::from("messages"),
                                NbtValue::List {
                                    elem_type: 8,
                                    items: front_msgs,
                                },
                            ),
                        ]),
                    ),
                    (
                        String::from("back_text"),
                        NbtValue::Compound(vec![
                            (
                                String::from("color"),
                                NbtValue::String(String::from("black")),
                            ),
                            (String::from("has_glowing_text"), NbtValue::Byte(0)),
                            (
                                String::from("messages"),
                                NbtValue::List {
                                    elem_type: 8,
                                    items: back_msgs,
                                },
                            ),
                        ]),
                    ),
                ]),
            ),
        ],
    })
}

fn convert_chest_java_to_bedrock(
    data: &[(String, NbtValue)],
    target_world: [i32; 3],
) -> Result<Vec<(String, NbtValue)>, String> {
    let mut out_items = Vec::new();
    for item in inventory(data, 27, "id")? {
        let NbtValue::Compound(f) = item else {
            return Err(String::from("箱子物品条目非复合标签"));
        };
        let slot = get_int(f, "Slot").ok_or("箱子物品缺少 Slot")?;
        if !(0..=26).contains(&slot) {
            return Err(format!("箱子槽位 {slot} 超出单箱 0..=26 范围"));
        }
        let item_id = get_str(f, "id").ok_or("箱子物品缺少 id")?;
        let count = get_int(f, "Count").ok_or("箱子物品缺少 Count")?;
        if !(1..=64).contains(&count) {
            return Err(format!("槽位 {slot} ({item_id}) 数量 {count} 超出 1..=64"));
        }
        let Some(b_name) = map_java_item_to_bedrock(item_id) else {
            return Err(format!(
                "槽位 {slot} 的物品 {item_id} 不在首批跨版映射白名单内，整箱已拒绝"
            ));
        };
        let mut b_tag = None;
        for (k, v) in f {
            match k.as_str() {
                "Slot" | "id" | "Count" => {}
                "tag" => {
                    let NbtValue::Compound(tag_fields) = v else {
                        return Err(format!("槽位 {slot} 物品 tag 格式无效"));
                    };
                    let mut display_name = None;
                    for (tk, tv) in tag_fields {
                        if tk == "display"
                            && let NbtValue::Compound(df) = tv
                            && df.len() == 1
                            && let Some(name_s) = get_str(df, "Name")
                        {
                            let plain = check_pure_java_sign_line(name_s)
                                .map_err(|_| format!("槽位 {slot} 物品自定义名含不支持样式"))?;
                            display_name = Some(plain);
                        } else {
                            return Err(format!(
                                "槽位 {slot} ({item_id}) 含附魔/耐久/嵌套或未支持标签 {tk}，整箱已拒绝"
                            ));
                        }
                    }
                    if let Some(plain) = display_name {
                        b_tag = Some(NbtValue::Compound(vec![(
                            String::from("display"),
                            NbtValue::Compound(vec![(
                                String::from("Name"),
                                NbtValue::String(plain),
                            )]),
                        )]));
                    }
                }
                other => {
                    return Err(format!(
                        "槽位 {slot} ({item_id}) 含未支持的物品字段 {other}，整箱已拒绝"
                    ));
                }
            }
        }
        let mut entry = vec![
            (String::from("Slot"), NbtValue::Byte(slot as i8)),
            (String::from("Name"), NbtValue::String(b_name.to_owned())),
            (String::from("Count"), NbtValue::Byte(count as i8)),
            (String::from("Damage"), NbtValue::Short(0)),
        ];
        if let Some(t) = b_tag {
            entry.push((String::from("tag"), t));
        }
        out_items.push(NbtValue::Compound(entry));
    }
    let mut result = vec![
        (String::from("id"), NbtValue::String(String::from("Chest"))),
        (String::from("x"), NbtValue::Int(target_world[0])),
        (String::from("y"), NbtValue::Int(target_world[1])),
        (String::from("z"), NbtValue::Int(target_world[2])),
        (String::from("isMovable"), NbtValue::Byte(1)),
    ];
    if let Some(custom) = get_str(data, "CustomName") {
        let plain = check_pure_java_sign_line(custom)
            .map_err(|_| String::from("箱子自定义名称含不支持富文本样式"))?;
        result.push((String::from("CustomName"), NbtValue::String(plain)));
    }
    if !out_items.is_empty() {
        result.push((
            String::from("Items"),
            NbtValue::List {
                elem_type: 10,
                items: out_items,
            },
        ));
    }
    Ok(result)
}

fn convert_chest_bedrock_to_java(
    fields: &[(String, NbtValue)],
    target_local: [i32; 3],
) -> Result<NbtRoot, String> {
    let mut out_items = Vec::new();
    for item in inventory(fields, 27, "Name")? {
        let NbtValue::Compound(f) = item else {
            return Err(String::from("基岩箱子物品条目非复合标签"));
        };
        let slot = get_int(f, "Slot").ok_or("基岩箱子物品缺少 Slot")?;
        if !(0..=26).contains(&slot) {
            return Err(format!("基岩箱子槽位 {slot} 超出单箱 0..=26 范围"));
        }
        let b_name = get_str(f, "Name").ok_or("基岩箱子物品缺少 Name")?;
        let count = get_int(f, "Count").ok_or("基岩箱子物品缺少 Count")?;
        if !(1..=64).contains(&count) {
            return Err(format!("槽位 {slot} ({b_name}) 数量 {count} 超出 1..=64"));
        }
        let damage = match find_field(f, "Damage") {
            None => 0,
            Some(_) => {
                get_int(f, "Damage").ok_or_else(|| format!("槽位 {slot} 的 Damage 类型无效"))?
            }
        };
        if damage != 0 {
            return Err(format!(
                "槽位 {slot} ({b_name}) 含非零 Damage={damage}，首批跨版整箱拒绝"
            ));
        }
        let Some(j_id) = map_bedrock_item_to_java(b_name) else {
            return Err(format!(
                "槽位 {slot} 的物品 {b_name} 不在首批跨版映射白名单内，整箱已拒绝"
            ));
        };
        let mut j_tag = None;
        for (k, v) in f {
            match k.as_str() {
                "Slot" | "Name" | "Count" | "Damage" | "WasPickedUp" | "Block" => {}
                "tag" => {
                    let NbtValue::Compound(tag_fields) = v else {
                        return Err(format!("槽位 {slot} 物品 tag 格式无效"));
                    };
                    let mut display_name = None;
                    for (tk, tv) in tag_fields {
                        if tk == "display"
                            && let NbtValue::Compound(df) = tv
                            && df.len() == 1
                            && let Some(name_s) = get_str(df, "Name")
                        {
                            display_name = Some(java_plain_json(name_s));
                        } else {
                            return Err(format!(
                                "槽位 {slot} ({b_name}) 含附魔/嵌套或未支持标签 {tk}，整箱已拒绝"
                            ));
                        }
                    }
                    if let Some(json_name) = display_name {
                        j_tag = Some(NbtValue::Compound(vec![(
                            String::from("display"),
                            NbtValue::Compound(vec![(
                                String::from("Name"),
                                NbtValue::String(json_name),
                            )]),
                        )]));
                    }
                }
                other => {
                    return Err(format!(
                        "槽位 {slot} ({b_name}) 含未支持字段 {other}，整箱已拒绝"
                    ));
                }
            }
        }
        let mut entry = vec![
            (String::from("Slot"), NbtValue::Byte(slot as i8)),
            (String::from("id"), NbtValue::String(j_id.to_owned())),
            (String::from("Count"), NbtValue::Byte(count as i8)),
        ];
        if let Some(t) = j_tag {
            entry.push((String::from("tag"), t));
        }
        out_items.push(NbtValue::Compound(entry));
    }
    let mut data = Vec::new();
    if let Some(custom) = get_str(fields, "CustomName") {
        data.push((
            String::from("CustomName"),
            NbtValue::String(java_plain_json(custom)),
        ));
    }
    if !out_items.is_empty() {
        data.push((
            String::from("Items"),
            NbtValue::List {
                elem_type: 10,
                items: out_items,
            },
        ));
    }
    Ok(NbtRoot {
        name: String::new(),
        entries: vec![
            (
                String::from("Id"),
                NbtValue::String(String::from("minecraft:chest")),
            ),
            (
                String::from("Pos"),
                NbtValue::IntArray(target_local.to_vec()),
            ),
            (String::from("Data"), NbtValue::Compound(data)),
        ],
    })
}

pub fn convert_java_to_bedrock(
    root: &NbtRoot,
    target_world: [i32; 3],
) -> Result<Vec<(String, NbtValue)>, String> {
    let id = get_str(&root.entries, "Id").ok_or("Java 实体缺少 Id")?;
    let Some(NbtValue::Compound(data)) = find_field(&root.entries, "Data") else {
        return Err(String::from("Java 实体缺少 Data"));
    };
    match id {
        "minecraft:sign" | "minecraft:hanging_sign" | "sign" | "hanging_sign" => {
            convert_sign_java_to_bedrock(id, data, target_world)
        }
        "minecraft:chest" | "chest" => convert_chest_java_to_bedrock(data, target_world),
        other => Err(format!("首批跨版暂不支持实体类型 {other}")),
    }
}

pub fn convert_bedrock_to_java(
    fields: &[(String, NbtValue)],
    target_local: [i32; 3],
) -> Result<NbtRoot, String> {
    let id = get_str(fields, "id").ok_or("基岩实体缺少 id")?;
    if bedrock_is_double_chest(fields).is_some() {
        return Err(String::from("首批跨版暂不支持基岩双箱转 Java"));
    }
    match id {
        "Sign" | "HangingSign" => convert_sign_bedrock_to_java(id, fields, target_local),
        "Chest" => convert_chest_bedrock_to_java(fields, target_local),
        other => Err(format!("首批跨版暂不支持基岩实体类型 {other}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn malformed_inventories_never_become_empty_or_duplicate_items() {
        for key in ["id", "Name"] {
            let stack = NbtValue::Compound(vec![
                ("Slot".into(), NbtValue::Byte(4)),
                (key.into(), NbtValue::String("minecraft:diamond".into())),
                ("Count".into(), NbtValue::Byte(6)),
            ]);
            for value in [
                NbtValue::Int(1),
                NbtValue::List {
                    elem_type: 10,
                    items: vec![stack.clone(), stack.clone()],
                },
            ] {
                let fields = vec![("Items".into(), value)];
                if key == "id" {
                    assert!(convert_chest_java_to_bedrock(&fields, [0; 3]).is_err());
                } else {
                    assert!(convert_chest_bedrock_to_java(&fields, [0; 3]).is_err());
                }
                assert!(matches!(
                    validate_inventory(&fields, 27, key),
                    EntityVerdict::Unsupported(_)
                ));
            }
            let fields = vec![(
                "Items".into(),
                NbtValue::List {
                    elem_type: 10,
                    items: vec![stack],
                },
            )];
            assert_eq!(validate_inventory(&fields, 5, key), EntityVerdict::Allow);
            assert!(matches!(
                validate_inventory(&fields, 3, key),
                EntityVerdict::Unsupported(_)
            ));
        }
    }

    #[test]
    fn interactive_text_is_blocked_in_json_and_nbt() {
        for key in ["clickEvent", "click_event"] {
            let click = NbtValue::Compound(vec![(
                "action".into(),
                NbtValue::String("run_command".into()),
            )]);
            for text in [
                NbtValue::String(serde_json::json!({(key):{"action":"run_command"}}).to_string()),
                NbtValue::Compound(vec![(key.into(), click)]),
            ] {
                let fields = vec![
                    ("id".into(), NbtValue::String("Sign".into())),
                    ("FrontText".into(), text),
                ];
                assert!(matches!(
                    validate_bedrock_entity(&fields),
                    EntityVerdict::SafetyBlocked(_)
                ));
            }
        }
    }
}
