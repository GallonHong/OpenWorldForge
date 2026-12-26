use super::*;
// Store ownership at each accepted generation, independently of UI reports
// and caches. Integer indices bound the OWE1 history size even after reroutes.
#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub(in crate::editing) struct Event {
    graph_version: u8,
    pub(super) settings: Settings,
    graph_patch: Patch,
    states: Vec<Brush>,
    owners: Vec<String>,
    // XYZ, node, stable owner, original state, generated state
    claims: Vec<[i32; 7]>,
}
const INVALID: &str = "街区归属记录与实际修改不符";
impl Event {
    pub(super) fn new(settings: Settings, patch: Patch, ownership: &Ownership) -> Result<Self> {
        let (mut states, mut owners, mut claims) = (Vec::new(), Vec::new(), Vec::new());
        let mut indices = BTreeMap::new();
        let mut names = BTreeMap::new();
        let mut intern = |s: &BlockState| {
            *indices.entry(s.clone()).or_insert_with(|| {
                states.push(tools::brush(s));
                states.len() as i32 - 1
            })
        };
        for (&[x, y, z], o) in ownership {
            let name = *names.entry(&o.owner).or_insert_with(|| {
                owners.push(o.owner.clone());
                owners.len() as i32 - 1
            });
            claims.push([
                x,
                y,
                z,
                o.node as i32,
                name,
                intern(&o.base),
                intern(&o.generated),
            ]);
        }
        let result = Self {
            graph_version: 1,
            settings,
            graph_patch: patch,
            states,
            owners,
            claims,
        };
        result.size()?;
        Ok(result)
    }
    pub(in crate::editing) fn size(&self) -> Result<usize> {
        self.settings.validate()?;
        let count = self.graph_patch.size()?;
        if self.graph_version != 1
            || count > 8192
            || self.claims.len() > 8192
            || self.owners.len() > 8192
            || self.states.len() > 8192
            || !self.graph_patch.entity_writes.is_empty()
            || self.graph_patch.secondary_writes.is_some()
            || self.graph_patch.bedrock_palette.is_some()
            || self
                .owners
                .iter()
                .any(|s| s.trim().is_empty() || s.len() > 256)
        {
            return Err(INVALID);
        }
        let mut previous = None;
        for &[x, y, z, n, id, b, g] in &self.claims {
            let p = [x, y, z];
            if !in_corridor(p)
                || previous.is_some_and(|q| q >= p)
                || n as usize >= Node::ALL.len()
                || id as usize >= self.owners.len()
                || b as usize >= self.states.len()
                || g as usize >= self.states.len()
            {
                return Err(INVALID);
            }
            previous = Some(p);
        }
        for &[x, y, z, _] in &self.graph_patch.writes {
            if !in_corridor([x, y, z]) {
                return Err(INVALID);
            }
        }
        Ok(count)
    }
    pub(super) fn decode(&self) -> Result<Ownership> {
        self.size()?;
        let states = self
            .states
            .iter()
            .map(Brush::state)
            .collect::<Result<Vec<_>>>()?;
        Ok(self
            .claims
            .iter()
            .map(|&[x, y, z, n, id, b, g]| {
                (
                    [x, y, z],
                    graph::Owned {
                        node: Node::ALL[n as usize],
                        owner: self.owners[id as usize].clone(),
                        base: states[b as usize].clone(),
                        generated: states[g as usize].clone(),
                    },
                )
            })
            .collect())
    }
    pub(in crate::editing) fn apply(&self, world: &mut Volume) -> Result<Effect> {
        if !source(world) {
            return Err("街区修改没有匹配的河湾街区来源");
        }
        self.size()?;
        self.graph_patch.apply(world)
    }
    pub(in crate::editing) fn bounds(&self) -> [Point; 2] {
        let mut lo = MAX;
        let mut hi = MIN;
        for &[x, y, z, _] in &self.graph_patch.writes {
            for (i, v) in [x, y, z].into_iter().enumerate() {
                lo[i] = lo[i].min(v);
                hi[i] = hi[i].max(v)
            }
        }
        [lo, hi]
    }
}
