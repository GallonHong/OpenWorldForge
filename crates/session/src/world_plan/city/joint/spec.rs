use super::*;

#[derive(Clone, Copy, Serialize, Deserialize, Debug, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(in crate::world_plan::city) enum Use {
    Market,
    Tavern,
    House,
    Shop,
    School,
    Station,
    Lookout,
    Unknown,
}
#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(in crate::world_plan::city) enum Purpose {
    Customer,
    Freight,
    Public,
    Resident,
}
#[derive(Clone, Copy, Serialize, Deserialize, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum State {
    #[default]
    Open,
    Closed,
    Removed,
}
#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(in crate::world_plan::city) enum Strategy {
    Split,
    Realign,
    Terrace,
}
impl Strategy {
    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Split => "保留滨水主街，错层连接",
            Self::Realign => "主街靠近目的地",
            Self::Terrace => "高处设台地，另接步道",
        }
    }
    pub(super) fn id(self) -> &'static str {
        match self {
            Self::Split => "split",
            Self::Realign => "realign",
            Self::Terrace => "terrace",
        }
    }
}
#[derive(Clone, Copy, Serialize, Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum RelationKind {
    LowerPier,
    UpperStreet,
    FreightOutside,
    Outdoor,
    FacePlaza,
}

#[derive(Clone, Serialize, Deserialize, Debug, Eq, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    pub id: String,
    pub region_id: u32,
    #[serde(rename = "use")]
    pub role: Use,
    pub anchor: Option<Point>,
    pub facing: Option<String>,
    pub asset_id: Option<String>,
    pub version: Option<u64>,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub state: State,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Relation {
    pub id: String,
    pub object_id: String,
    pub kind: RelationKind,
    pub required: bool,
    pub entrance_id: Option<String>,
    pub side: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Mark {
    pub id: String,
    pub local: Pos,
    pub face: String,
    pub purpose: Purpose,
    pub width: u8,
    pub height: u8,
    pub street_id: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct AssetMeta {
    pub schema: u8,
    pub asset_id: String,
    pub version: u64,
    pub digest: String,
    #[serde(rename = "use")]
    pub role: Use,
    pub entrances: Vec<Mark>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Local {
    pub strategy: Strategy,
    pub digest: String,
    pub focus: String,
    pub program: Vec<Request>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Selected {
    pub strategy: Strategy,
    pub digest: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Approval {
    pub id: String,
    pub digest: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::world_plan::city) struct Spec {
    pub(super) version: u8,
    pub(super) program: Vec<Request>,
    #[serde(default)]
    pub(super) assets: Vec<AssetMeta>,
    #[serde(default)]
    pub(super) protected: Vec<[Pos; 2]>,
    #[serde(default)]
    pub(super) relations: Vec<Relation>,
    pub(super) selected: Option<Selected>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) local: Option<Local>,
    #[serde(default)]
    pub(super) approvals: Vec<Approval>,
}
pub(super) const FACES: [&str; 4] = ["-Z", "+X", "+Z", "-X"];
pub(super) fn face(s: &str) -> Option<usize> {
    FACES.iter().position(|&f| f == s)
}
fn name(v: &str) -> bool {
    !v.is_empty()
        && v.len() <= 64
        && v.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}
fn digest(v: &str) -> bool {
    v.len() == 64
        && v.bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
impl Spec {
    pub(super) fn validate(&self, cfg: &City) -> Result<(), String> {
        if self.version != 1
            || self.program.is_empty()
            || self.program.len() > 24
            || self.relations.len() > 64
            || self.assets.len() > 8
            || self.protected.len() > 64
            || self.approvals.len() > 24
        {
            return Err("联合规划参数过大或版本不受支持".into());
        }
        let mut ids = BTreeSet::new();
        for p in &self.program {
            if !name(&p.id)
                || !ids.insert(&p.id)
                || !cfg.zones.iter().any(|z| z.region_id == p.region_id)
                || p.anchor.is_some_and(|p| index(p).is_none())
                || p.locked && p.anchor.is_none()
                || p.facing.as_ref().is_some_and(|f| face(f).is_none())
                || p.asset_id.is_some() != p.version.is_some()
                || p.asset_id.as_ref().is_some_and(|id| {
                    !cfg.assets
                        .iter()
                        .any(|a| a.id == *id && Some(a.version) == p.version)
                })
            {
                return Err("建筑编号、目标区域、位置或素材版本无效".into());
            }
        }
        if let Some(local) = &self.local
            && (!digest(&local.digest)
                || !ids.contains(&local.focus)
                || local.program.len() != self.program.len()
                || self.program.iter().zip(&local.program).any(|(r, old)| {
                    if r.id != local.focus {
                        return r != old;
                    }
                    let mut expected = old.clone();
                    expected.state = r.state;
                    expected.anchor = r.anchor;
                    expected.facing = r.facing.clone();
                    r.locked || expected != *r
                }))
        {
            return Err("局部调整只能修改同一建筑的位置、朝向或开闭状态".into());
        }
        let mut seen = BTreeSet::new();
        for r in &self.relations {
            if !name(&r.id)
                || !seen.insert(&r.id)
                || !ids.contains(&r.object_id)
                || r.kind != RelationKind::FreightOutside
                    && (r.entrance_id.is_some() || r.side.is_some())
                || r.entrance_id.as_ref().is_some_and(|s| !name(s))
                || r.side.as_ref().is_some_and(|s| face(s).is_none())
            {
                return Err("通行要求缺少对象或编号重复".into());
            }
        }
        let mut confirmed = BTreeSet::new();
        if self.selected.as_ref().is_some_and(|s| !digest(&s.digest))
            || self
                .approvals
                .iter()
                .any(|a| !ids.contains(&a.id) || !confirmed.insert(&a.id) || !digest(&a.digest))
        {
            return Err("方案或确认记录已过期".into());
        }
        if self.protected.iter().any(|[a, b]| {
            index(xz(*a)).is_none()
                || index(xz(*b)).is_none()
                || a[1] < -2048
                || b[1] > 2048
                || (0..3).any(|i| a[i] > b[i])
        }) {
            return Err("保护范围越界或起终点颠倒".into());
        }
        let mut bound = BTreeSet::new();
        for meta in &self.assets {
            let asset = cfg
                .assets
                .iter()
                .find(|a| {
                    a.id == meta.asset_id && a.version == meta.version && a.digest == meta.digest
                })
                .ok_or("入口标注与素材版本不一致")?;
            if meta.schema != 1
                || !bound.insert((&meta.asset_id, meta.version))
                || meta.entrances.is_empty()
                || meta.entrances.len() > 8
                || asset.size.iter().any(|&n| !(1..=128).contains(&n))
            {
                return Err("素材的入口标注无效或重复".into());
            }
            let solids: BTreeSet<_> = asset
                .blocks
                .iter()
                .map(|a| [a[0] as i32, a[1] as i32, a[2] as i32])
                .collect();
            let mut door_ids = BTreeSet::new();
            let mut used = BTreeSet::new();
            for door in &meta.entrances {
                let toward = face(&door.face).ok_or("入口朝向无效")?;
                let outward = DIRS[toward];
                let axis = if outward[0] == 0 { 2 } else { 0 };
                if !name(&door.id)
                    || !door_ids.insert(&door.id)
                    || door.street_id.as_ref().is_some_and(|s| !name(s))
                    || !(1..=8).contains(&door.width)
                    || !(2..=8).contains(&door.height)
                    || (0..3).any(|i| door.local[i] < 0 || door.local[i] >= asset.size[i])
                    || door.local[1] + i32::from(door.height) >= asset.size[1]
                    || door.local[axis]
                        != if toward == 0 || toward == 3 {
                            0
                        } else {
                            asset.size[axis] - 1
                        }
                {
                    return Err("请核对入口编号、净空、尺寸和对外方向".into());
                }
                let w = i32::from(door.width);
                for i in -((w - 1) / 2)..=w / 2 {
                    let [x, y, z] = door.local;
                    let foot = [x - outward[1] * i, y, z + outward[0] * i];
                    if !solids.contains(&foot) || !used.insert(foot) {
                        return Err("入口脚下缺少实体格或入口重叠".into());
                    }
                }
            }
        }
        Ok(())
    }
}

#[derive(Clone, Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Metrics {
    pub reachable: u32,
    pub unreachable: u32,
    pub unknown: u32,
    pub frontages: u32,
    pub plaza_trips: u32,
    pub through_trips: u32,
    pub indoor_trips: u32,
    pub freight_trips: u32,
    pub freight_unserved: u32,
    pub detour: u64,
    pub steep_steps: u64,
    pub walk: u64,
    pub climb: u64,
    pub freight_crossings: u32,
    pub earthwork: u32,
    pub shortcuts: u32,
    pub protected_changes: u32,
    pub unrelated_changes: u32,
}
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct Alternative {
    pub id: String,
    pub strategy: Strategy,
    pub label: &'static str,
    pub valid: bool,
    pub reasons: Vec<String>,
    pub score: i64,
    pub metrics: Metrics,
}
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct Door {
    pub id: String,
    pub at: Pos,
    pub face: &'static str,
    pub purpose: Purpose,
    pub width: u8,
    pub height: u8,
    pub street_id: String,
    pub reserved: bool,
    pub path: Vec<Pos>,
}
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct Object {
    pub id: String,
    pub region_id: u32,
    #[serde(rename = "use")]
    pub role: Use,
    pub level: &'static str,
    pub lot_id: String,
    pub origin: Pos,
    pub bounds: [Pos; 2],
    pub rotation: u16,
    pub locked: bool,
    pub state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<u64>,
    pub doors: Vec<Door>,
    pub support: Vec<Pos>,
    pub approach: Vec<Pos>,
}
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) struct Route {
    pub id: String,
    pub from: String,
    pub to: String,
    pub kind: &'static str,
    #[serde(rename = "doorId", skip_serializing_if = "Option::is_none")]
    pub door_id: Option<String>,
    pub path: Vec<Pos>,
    pub climb: u32,
    pub demand: u32,
}
#[derive(Serialize, Debug, Clone)]
pub(super) struct RelationCheck {
    pub id: String,
    pub status: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub at: Option<Pos>,
}
#[derive(Serialize, Debug, Clone)]
pub(super) struct Affected {
    pub id: String,
    pub effect: &'static str,
    pub bounds: [Pos; 2],
}
#[derive(Serialize, Debug, Clone)]
pub(super) struct Change {
    pub at: Pos,
    pub before: String,
    pub after: String,
    pub owner: String,
}
#[derive(Serialize, Debug, Clone)]
pub(super) struct Requirement {
    pub id: String,
    pub digest: String,
    pub reason: String,
    pub cells: Vec<Pos>,
}
#[derive(Serialize, Default, Debug, Clone)]
pub(in crate::world_plan::city) struct Review {
    #[serde(skip)]
    pub(super) proof: Proof,
    pub(super) version: u8,
    pub(super) rules: &'static str,
    pub(super) digest: String,
    pub(super) selected: String,
    pub(super) alternatives: Vec<Alternative>,
    pub(super) objects: Vec<Object>,
    pub(super) routes: Vec<Route>,
    pub(super) relations: Vec<RelationCheck>,
    pub(super) affected: Vec<Affected>,
    pub(super) changes: Vec<Change>,
    pub(super) approvals: Vec<Requirement>,
}
