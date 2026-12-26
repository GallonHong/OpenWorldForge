//! Read-only measurements and revision-bound bridge edits. No inference from
//! a roof texture, source name or terrain outside of the loaded volume.
use super::*;
use owf_world::{
    bridges::{BridgeError, Cell, Socket, Span, continuous_walks},
    roads::{Slice, Strip},
    tools::{ToolError, Transform},
};
type Point = [i32; 3];

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    Transition,
    FollowNorth,
    FollowSouth,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Anchor {
    at: Point,
    outward: Point,
    width: u16,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Join {
    water_y: i32,
    mode: Mode,
    pub(super) south: BTreeMap<String, String>,
    /// Explicitly pinned road sockets must agree with the sampled approach.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    anchors: Option<Vec<Anchor>>,
}
impl Join {
    pub(super) fn southern(&self, [x, _, z]: Point, center: Point, half: u16) -> bool {
        match self.mode {
            Mode::FollowNorth => false,
            Mode::FollowSouth => true,
            Mode::Transition => {
                // Ordered, stable dithering confined to a nine-row band.
                let r = i64::from(half.min(4));
                let t = (i64::from(z) - i64::from(center[2]) + r).clamp(0, 2 * r);
                let threshold = (i64::from(x) * 5 + i64::from(z) * 3).rem_euclid(2 * r);
                threshold < t
            }
        }
    }
}
#[derive(Serialize)]
pub struct Report {
    sockets: [Anchor; 2],
    sections: [[u16; 3]; 2],
    lengths: [u16; 2],
    landings: [Point; 2],
    water_count: usize,
    clearance: i32,
    gaps: Vec<Point>,
    lamps: usize,
    repairs: Vec<(Point, String)>,
    token: u64,
}
pub(super) struct Issue {
    pub(super) at: Option<Point>,
    pub(super) message: &'static str,
}
impl Issue {
    fn at(p: Point, message: &'static str) -> Self {
        Self {
            at: Some(p),
            message,
        }
    }
    fn text(self) -> String {
        match self.at {
            Some([x, y, z]) => format!("{}（{x}, {y}, {z}）", self.message),
            None => self.message.into(),
        }
    }
}
impl From<BridgeError> for Issue {
    fn from(e: BridgeError) -> Self {
        match e {
            BridgeError::Protected(p) => Self::at(p, "接驳涉及锁定塔座、构件或保护区"),
            BridgeError::NoMatch(p) => Self::at(p, "没有匹配的道路接点，请检查法线、宽度和高度"),
            BridgeError::Ambiguous(p) => Self::at(p, "存在多个等价接点，请只保留一个候选"),
            BridgeError::Obstructed(p) => Self::at(p, "桥下或两侧步道受阻，请检查断面"),
            BridgeError::ExpectedWater(p) => Self::at(p, "指定水位缺水，请调整桥位或水位"),
            BridgeError::InsufficientClearance(p) => Self::at(p, "桥下净空不足七格，请提高桥面"),
            BridgeError::Tools(ToolError::UnknownBlock { at }) => {
                Self::at(at, "通航区包含未知格或实体，请载入完整区域")
            }
            _ => Self {
                at: None,
                message: "桥面范围、坐标或扫描预算无效",
            },
        }
    }
}
impl Editor {
    pub fn bridge_probe(
        &self,
        token: u64,
        op: &road::Request,
        line: Option<[Point; 2]>,
    ) -> std::result::Result<Report, String> {
        if token != self.token || self.pending.is_some() {
            return Err("工程已变化，请取消旧预览并复查".into());
        }
        let rows = op.geometry(&self.current)?;
        let mut proof = self.inspect_span(op, &rows).map_err(Issue::text)?;
        if let Some(line) = line {
            proof.repairs = self
                .gaps(line)?
                .into_iter()
                .map(|(p, s)| (p, s.id().to_owned()))
                .collect();
        }
        Ok(proof)
    }
    pub(super) fn inspect_span(
        &self,
        op: &road::Request,
        rows: &[Slice],
    ) -> std::result::Result<Report, Issue> {
        let fail = |p, m| Issue::at(p, m);
        let join = op
            .join
            .as_ref()
            .ok_or_else(|| fail(op.center, "请选择两端道路和水位"))?;
        let ends = [rows.first().unwrap(), rows.last().unwrap()];
        let necks = [
            rows.iter().find(|r| r.station == 0).unwrap(),
            rows.iter().rfind(|r| r.station == 0).unwrap(),
        ];
        let span = Span {
            center: op.center,
            transform: Transform::identity(),
            width: necks[0].section.width() as u16,
            half_length: op.half_span,
            water_y: join.water_y,
            min_air: 7,
        };
        let sockets = span.sockets()?;
        let inferred: Vec<_> = necks
            .iter()
            .enumerate()
            .map(|(i, row)| Socket {
                at: row.center,
                outward: [0, 0, if i == 0 { 1 } else { -1 }],
                width: row.section.width() as u16,
            })
            .collect();
        let candidates = if let Some(list) = &join.anchors {
            if list.len() > 64 {
                return Err(fail(op.center, "接点候选超过上限"));
            }
            list.iter()
                .map(|a| Socket {
                    at: a.at,
                    outward: a.outward,
                    width: a.width,
                })
                .collect()
        } else {
            inferred
        };
        let mut lengths = [0; 2];
        for i in 0..2 {
            let end = ends[i].center;
            lengths[i] = ends[i].station.unsigned_abs() as u16;
            if lengths[i] == 0 || end[1].abs_diff(op.center[1]) > 3 {
                return Err(fail(
                    end,
                    if i == 0 {
                        "北引道缺失或高差超过三格"
                    } else {
                        "南引道缺失或高差超过三格"
                    },
                ));
            }
            sockets[i].match_road(&candidates)?;
            if !tools::read(&self.current, end).is_some_and(|v| road::paving(v.id())) {
                return Err(fail(
                    end,
                    if i == 0 {
                        "北引道落脚面未知或不适合铺装"
                    } else {
                        "南引道落脚面未知或不适合铺装"
                    },
                ));
            }
        }
        let protected = self
            .history
            .protected
            .and_then(|[a, b]| Box3i::new(a, b).ok());
        let locked = linked::reserved(&self.history).map_err(|m| fail(op.center, m))?;
        let reserved = |p| protected.is_some_and(|b| b.contains(p)) || locked.contains(&p);
        let deck = span.inspect(
            Budget::new(MAX_WORK, MAX_CELLS),
            |p| {
                if reserved(p) {
                    return Some(Cell::Protected);
                }
                let s = tools::read(&self.current, p)?;
                Some(if s.is_air() {
                    Cell::Air
                } else if matches!(s.id(), "minecraft:water" | "minecraft:flowing_water") {
                    Cell::Water
                } else {
                    Cell::Solid
                })
            },
            || false,
        )?;
        let mut gaps = Vec::new();
        let mut lamps = BTreeSet::new();
        let mut open = BTreeSet::new();
        for row in rows {
            let [x, y, z] = row.center;
            for c in 0..row.section.width() {
                let p = [x + (c as i32 - (row.section.width() / 2) as i32), y, z];
                if reserved(p) {
                    return Err(BridgeError::Protected(p).into());
                }
                let state =
                    tools::read(&self.current, p).ok_or_else(|| fail(p, "引道经过未知格或实体"))?;
                if state.is_air() {
                    if row.station == 0 {
                        gaps.push(p)
                    }
                    if !op.build {
                        return Err(fail(p, "路面缺口，确认标高后可开启在已知空气中新建路面"));
                    }
                } else if !road::paving(state.id()) {
                    return Err(fail(p, "路面遇到不可替换的建筑构件"));
                }
                let mut clear = true;
                for h in 1..=2 {
                    let q = [
                        p[0],
                        y.checked_add(h).ok_or_else(|| fail(p, "头顶坐标溢出"))?,
                        z,
                    ];
                    let v = tools::read(&self.current, q)
                        .ok_or_else(|| fail(q, "桥面上方空间未知，请加载完整高度"))?;
                    if road::lamp(v.id()) {
                        lamps.insert(q);
                    }
                    if !v.is_air() {
                        clear = false;
                    }
                }
                if clear {
                    open.insert(p);
                } else if row.section.strip(c) == Some(Strip::Road) {
                    return Err(fail(p, "车行道被占用，不能自动拆除障碍"));
                }
            }
        }
        continuous_walks(rows, |p| open.contains(&p))?;
        Ok(Report {
            sockets: sockets.map(|s| Anchor {
                at: s.at,
                outward: s.outward,
                width: s.width,
            }),
            sections: necks.map(|r| [r.section.left, r.section.carriageway, r.section.right]),
            lengths,
            landings: ends.map(|r| r.center),
            water_count: deck.len(),
            clearance: op.center[1] - join.water_y - 1,
            gaps,
            lamps: lamps.len(),
            repairs: vec![],
            token: self.token,
        })
    }

    /// Only bridge a single air cell between two identical cable blocks.
    /// A selected box, a solid obstruction or unknown data is never interpreted as a cable.
    fn gaps(&self, [a, b]: [Point; 2]) -> Result<Vec<(Point, BlockState)>> {
        if (0..3).filter(|&i| a[i] != b[i]).count() != 1 {
            return Err("请框选一条水平悬索或垂直吊杆");
        }
        let mut points = owf_world::tools::line(a, b, Budget::new(512, 512))
            .map_err(|_| "索段最多 512 格")?
            .iter()
            .collect::<Vec<_>>();
        points.sort();
        let locked = linked::reserved(&self.history)?;
        let touched: BTreeSet<_> = self.effects[..self.history.cursor]
            .iter()
            .flat_map(|e| e.cells.iter().copied())
            .collect();
        let mut missing = vec![];
        for w in points.windows(3) {
            let [l, p, r] = [w[0], w[1], w[2]];
            if p[1] < self.low || p[1] > self.high {
                return Err("索段超出可见高度");
            }
            let read = |at| tools::read(&self.current, at).ok_or("索段含未知格或方块实体");
            let state = read(l)?;
            if read(p)?.is_air()
                && matches!(state.id(), "minecraft:chain" | "minecraft:iron_bars")
                && read(r)? == state
            {
                if locked.contains(&p)
                    || self
                        .history
                        .protected
                        .is_some_and(|[a, b]| Box3i::new(a, b).is_ok_and(|v| v.contains(p)))
                {
                    return Err("索段经过保护区或锁定构件");
                }
                if touched.contains(&p) {
                    return Err("索段空缺来自人工编辑，已保留");
                }
                missing.push((p, state));
            }
        }
        Ok(missing)
    }
    pub(super) fn cable_repairs(&self, line: [Point; 2]) -> Result<Patch> {
        let repairs = self.gaps(line)?;
        if repairs.is_empty() {
            return Err("未检测到孤立断点");
        }
        if self.current.source == "bedrock" {
            return Err("基岩索段需要原始方向记录，当前只读");
        }
        Patch::from_bridge(
            repairs.into_iter().map(|(p, s)| (p, s, None)).collect(),
            vec![],
        )
    }
}
