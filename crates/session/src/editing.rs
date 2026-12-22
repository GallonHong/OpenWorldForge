//! Single-user working copy. Each mutation is validated and meshed before it replaces the live state.
use crate::voxels::{self, Preview};
use owf_formats::Volume;
use owf_world::{
    block::{BlockState, PropertyValue},
    grid::split,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicU64, Ordering},
};

type Result<T> = std::result::Result<T, &'static str>;
const MAGIC: &[u8; 4] = b"OWE1";
const MAX_STEPS: usize = 256;
const MAX_CELLS: usize = 65536;
const MAX_WORK: usize = 2_097_152;
static NEXT: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Serialize, Deserialize)]
#[serde(untagged)]
enum Value {
    Bool(bool),
    Int(i32),
    Text(String),
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Brush {
    id: String,
    #[serde(default)]
    properties: BTreeMap<String, Value>,
}
impl Brush {
    fn state(&self) -> Result<BlockState> {
        if self.id.len() > 256 || self.properties.len() > 64 {
            return Err("方块状态过大");
        }
        BlockState::with_properties(
            &self.id,
            self.properties.iter().map(|(k, v)| {
                (
                    k.clone(),
                    match v {
                        Value::Bool(b) => PropertyValue::Bool(*b),
                        Value::Int(i) => PropertyValue::Int(*i),
                        Value::Text(t) => PropertyValue::String(t.clone()),
                    },
                )
            }),
        )
        .map_err(|_| "请使用有效方块 ID，例如 minecraft:stone")
    }
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Stroke {
    min: [i32; 3],
    max: [i32; 3],
    brush: Brush,
    #[serde(default)]
    filter: Option<Brush>,
    #[serde(default)]
    empty_only: bool,
}
impl Stroke {
    fn size(&self) -> Result<usize> {
        let mut n = 1;
        for a in 0..3 {
            if self.min[a] > self.max[a] {
                return Err("选区坐标倒置");
            }
            let len = self.max[a].abs_diff(self.min[a]) as u64 + 1;
            n *= len;
            if n > MAX_CELLS as u64 {
                return Err("单次选区最多 65,536 格");
            }
        }
        Ok(n as usize)
    }
    fn apply(&self, world: &mut Volume) -> Result<usize> {
        self.size()?;
        let target = world.register(self.brush.state()?)?;
        let filter = self.filter.as_ref().map(Brush::state).transpose()?;
        let mut changed = 0;
        for x in self.min[0]..=self.max[0] {
            for y in self.min[1]..=self.max[1] {
                for z in self.min[2]..=self.max[2] {
                    let at = [x, y, z];
                    let existing = world.grid.get(at).copied();
                    let known = match world.source {
                        "demo" => {
                            (-64..64).contains(&x)
                                && (-64..64).contains(&z)
                                && (0..128).contains(&y)
                        }
                        "java" => world.known_pages.contains(&split(at).0),
                        _ => existing.is_some(),
                    };
                    if !known {
                        return Err("选区包含未载入的格子，整笔修改已拒绝");
                    }
                    let old = existing.unwrap_or(0);
                    if self.empty_only && old != 0 {
                        return Err("目标位置已有方块");
                    }
                    if filter
                        .as_ref()
                        .is_some_and(|s| *s != world.states[old as usize])
                        || old == target
                    {
                        continue;
                    }
                    if target == 0 {
                        world.grid.insert(at, 0);
                        world.counts[old as usize] -= 1;
                    } else {
                        world.put(at, target)?;
                    }
                    changed += 1;
                }
            }
        }
        Ok(changed)
    }
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct History {
    steps: Vec<Stroke>,
    cursor: usize,
    revision: u32,
}
impl History {
    fn validate(&self) -> Result<()> {
        if self.steps.len() > MAX_STEPS || self.cursor > self.steps.len() {
            return Err("工程历史无效或超过 256 步");
        }
        let mut work = 0;
        for s in &self.steps {
            work += s.size()?;
            if work > MAX_WORK {
                return Err("累计编辑量超过工程上限");
            }
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub struct Status {
    pub token: u64,
    pub revision: u32,
    pub undo: bool,
    pub redo: bool,
    pub pending: usize,
    pub dirty: bool,
}
#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Action {
    Preview { stroke: Stroke },
    Commit,
    Cancel,
    Undo,
    Redo,
    Slice { low: i32, high: i32 },
}
pub struct Editor {
    source: Vec<u8>,
    base: Volume,
    history: History,
    pending: Option<Stroke>,
    token: u64,
    low: i32,
    high: i32,
    saved: u32,
}
impl Editor {
    pub fn open(input: Vec<u8>, low: i32, high: i32) -> Result<(Self, Preview)> {
        let (source, history) = if input.starts_with(MAGIC) {
            let header = input.get(4..8).ok_or("工程头不完整")?;
            let size = u32::from_le_bytes(header.try_into().unwrap()) as usize;
            let (bytes, metadata) = input[8..]
                .split_at_checked(size)
                .ok_or("工程源数据不完整")?;
            if metadata.len() > 2_097_152 {
                return Err("工程记录过大");
            }
            let h: History = serde_json::from_slice(metadata).map_err(|_| "无法解析工程记录")?;
            h.validate()?;
            (bytes.to_vec(), h)
        } else {
            (input, History::default())
        };
        let base = if source == [0] {
            voxels::demo()?
        } else {
            owf_formats::decode(&source)?
        };
        let mut editor = Self {
            source,
            base,
            saved: history.revision,
            history,
            pending: None,
            token: 0,
            low,
            high,
        };
        let view = editor.run(0, Action::Slice { low, high })?;
        Ok((editor, view))
    }
    pub fn run(&mut self, token: u64, action: Action) -> Result<Preview> {
        if token != self.token {
            return Err("工作区已变化，请重新选择");
        }
        let mut next = self.history.clone();
        let (mut low, mut high) = (self.low, self.high);
        let mut pending = None;
        let mut commit = false;
        if self.pending.is_some() && !matches!(action, Action::Cancel | Action::Commit) {
            return Err("请先应用或取消当前预览");
        }
        match action {
            Action::Preview { stroke } => {
                stroke.size()?;
                if stroke.min[1] < low || stroke.max[1] > high {
                    return Err("选区超出可见高度");
                }
                pending = Some(stroke);
            }
            Action::Commit => {
                pending = Some(self.pending.clone().ok_or("没有可应用的预览")?);
                commit = true;
            }
            Action::Undo => {
                if next.cursor == 0 {
                    return Err("没有可撤销的操作");
                }
                next.cursor -= 1;
            }
            Action::Redo => {
                if next.cursor >= next.steps.len() {
                    return Err("没有可重做的操作");
                }
                next.cursor += 1;
            }
            Action::Slice { low: a, high: b } => {
                low = a;
                high = b;
            }
            Action::Cancel => {}
        }
        if let Some(stroke) = &pending {
            next.steps.truncate(next.cursor);
            next.steps.push(stroke.clone());
            next.cursor += 1;
            next.validate()?;
        }
        let mut world = self.base.clone();
        let mut changed = 0;
        for stroke in &next.steps[..next.cursor] {
            changed = stroke.apply(&mut world)?;
        }
        if pending.is_some() && changed == 0 {
            return Err("没有匹配的变化");
        }
        if commit {
            pending = None;
        }
        if pending.is_some() {
            next = self.history.clone();
        }
        if next.cursor != self.history.cursor {
            next.revision = next.revision.checked_add(1).ok_or("修订号已达上限")?;
        }
        let mut result = voxels::render(world, low, high)?;
        let token = NEXT.fetch_add(1, Ordering::Relaxed);
        result.edit = Some(Status {
            token,
            revision: next.revision,
            undo: next.cursor > 0,
            redo: next.cursor < next.steps.len(),
            pending: if pending.is_some() { changed } else { 0 },
            dirty: next.revision != self.saved,
        });
        self.history = next;
        self.pending = pending;
        self.token = token;
        self.low = low;
        self.high = high;
        Ok(result)
    }
    pub fn export(&self, token: u64) -> Result<Vec<u8>> {
        if token != self.token || self.pending.is_some() {
            return Err("请先应用或取消当前预览");
        }
        let metadata = serde_json::to_vec(&self.history).map_err(|_| "工程序列化失败")?;
        if metadata.len() > 2_097_152 {
            return Err("工程记录过大");
        }
        let mut output = MAGIC.to_vec();
        output.extend_from_slice(&(self.source.len() as u32).to_le_bytes());
        output.extend_from_slice(&self.source);
        output.extend(metadata);
        Ok(output)
    }
    pub fn mark_saved(&mut self) {
        self.saved = self.history.revision;
    }
}
