//! Validate the model's requested subset against a scope owned by the host.
//! The resulting patch uses the same history and commit checks as manual tools.
use super::*;

type Point = [i32; 3];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bounds {
    min: Point,
    max: Point,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Material {
    id: String,
    #[serde(default)]
    properties: BTreeMap<String, Value>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Operation {
    min: Point,
    max: Point,
    block: Material,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    schema: u8,
    pub request_id: String,
    pub base_revision: u32,
    selection: Bounds,
    operations: Vec<Operation>,
}

pub struct Prepared(pub(super) Patch);

#[derive(Serialize, Debug)]
pub struct Rejection {
    pub code: &'static str,
    pub message: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<Point>,
}

fn reject(code: &'static str, message: &'static str, at: Option<Point>) -> Rejection {
    Rejection { code, message, at }
}

fn contained(parent: Box3i, min: Point, max: Point) -> std::result::Result<Box3i, Rejection> {
    let area = Box3i::new(min, max).map_err(|_| reject("BOUNDS", "范围倒置", Some(min)))?;
    for at in [min, max] {
        if !parent.contains(at) {
            return Err(reject("OUT_OF_SCOPE", "超出允许范围", Some(at)));
        }
    }
    Ok(area)
}

impl Editor {
    pub fn preview_building(
        &mut self,
        token: u64,
        allowed: Box3i,
        locked: &[Box3i],
        request: Request,
    ) -> std::result::Result<Preview, Rejection> {
        if token != self.token {
            return Err(reject("STALE_CONTEXT", "会话已变化", None));
        }
        if request.base_revision != self.history.revision {
            return Err(reject("STALE_REVISION", "工程修订已变化", None));
        }
        if self.pending.is_some() {
            return Err(reject("BUSY", "已有待确认预览", None));
        }
        if self.current.source == "bedrock" {
            return Err(reject("UNSUPPORTED", "需要先进行基岩方块状态映射", None));
        }
        if request.schema != 1
            || !(1..=128).contains(&request.request_id.chars().count())
            || !(1..=256).contains(&request.operations.len())
        {
            return Err(reject("INVALID_REQUEST", "请求头或操作数无效", None));
        }
        let region = contained(allowed, request.selection.min, request.selection.max)?;
        let mut planned = Vec::new();
        let mut remaining = MAX_CELLS;
        let mut bytes = 16 * 1024 * 1024usize;
        for op in request.operations {
            let area = contained(region, op.min, op.max)?;
            let n = area
                .check_scan_budget(remaining)
                .map_err(|_| reject("BUDGET", "累计超过 65536 格", Some(op.min)))?;
            remaining -= n;
            let brush = Brush {
                id: op.block.id,
                properties: op.block.properties,
            };
            let invalid = |message| reject("INVALID_BLOCK", message, Some(op.min));
            if brush.properties.iter().any(|(key, val)| {
                key.is_empty()
                    || key.chars().count() > 128
                    || matches!(val,Value::Text(s) if s.chars().count()>256)
            }) {
                return Err(invalid("方块属性无效"));
            }
            let state = brush.state().map_err(invalid)?;
            let cost = tools::cost(&brush).map_err(invalid)?;
            bytes = bytes
                .checked_sub(cost.saturating_mul(n))
                .ok_or_else(|| reject("BUDGET", "方块属性累计超过限制", Some(op.min)))?;
            planned.push((area, state));
        }
        // Check overlaps even for operations that individually leave the original state unchanged.
        let mut cells = BTreeMap::new();
        let guard = self
            .history
            .protected
            .and_then(|[min, max]| Box3i::new(min, max).ok());
        for (area, state) in &planned {
            for at in area.iter_canonical() {
                if locked.iter().any(|b| b.contains(at)) || guard.is_some_and(|b| b.contains(at)) {
                    return Err(reject("PROTECTED", "命中保护区", Some(at)));
                }
                if !(self.low..=self.high).contains(&at[1])
                    || tools::known(&self.current, at).is_none()
                {
                    return Err(reject(
                        "UNAVAILABLE",
                        "超出可见范围、未载入或包含方块实体",
                        Some(at),
                    ));
                }
                if cells.insert(at, state).is_some_and(|old| old != state) {
                    return Err(reject("CONFLICT", "同一格存在不同写入", Some(at)));
                }
            }
        }
        let mut writes = Vec::new();
        for (at, state) in cells {
            let old = tools::known(&self.current, at)
                .ok_or_else(|| reject("UNAVAILABLE", "格子未加载", Some(at)))?;
            if self.current.states[old as usize] != *state {
                writes.push((at, state.clone(), None));
            }
        }
        if writes.is_empty() {
            return Err(reject("NO_CHANGE", "没有变化", None));
        }
        let patch =
            Patch::from_bridge(writes, vec![]).map_err(|e| reject("INVALID_PATCH", e, None))?;
        self.run(token, Action::Building(Box::new(Prepared(patch))))
            .map_err(|e| reject("SESSION", e, None))
    }
}
