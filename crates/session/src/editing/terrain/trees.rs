//! A bounded local tree snapshot. No edits to the source asset or its catalogue.
use super::*;
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TreeAsset {
    pub asset_id: String,
    pub version: u32,
    pub digest: String,
    pub name: String,
    palette: Vec<String>,
    blocks: Vec<[i32; 4]>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sapling {
    pub at: [i32; 2],
    pub tree: TreeAsset,
}
#[derive(Clone)]
pub(super) struct Shape {
    pub cells: BTreeMap<[i32; 3], BlockState>,
    pub radius: i32,
}
impl TreeAsset {
    pub(super) fn shape(&self) -> Result<Shape> {
        validate_name(&self.name)?;
        if self.asset_id.is_empty()
            || self.asset_id.len() > 128
            || self.version == 0
            || self.digest.is_empty()
            || self.digest.len() > 128
            || !self
                .asset_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
            || !self
                .digest
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_:-".contains(&b))
            || !(1..=64).contains(&self.palette.len())
            || !(2..=512).contains(&self.blocks.len())
        {
            return Err("请选用最多 512 个方块的本地树木素材");
        }
        let palette = self
            .palette
            .iter()
            .map(|s| {
                let state = crate::world_plan::street_state(s)
                    .map_err(|_| "树木方块不在受支持的 Java 原生目录")?;
                let name = state.name();
                if !name.ends_with("_log") && !name.ends_with("_wood") && !name.ends_with("_leaves")
                {
                    return Err("树木素材只允许原木、木块与树叶");
                }
                Ok(state)
            })
            .collect::<Result<Vec<_>>>()?;
        let mut cells = BTreeMap::new();
        let mut radius = 1;
        for &[x, y, z, i] in &self.blocks {
            let block = palette.get(i as usize).ok_or("树木材质索引无效")?;
            if !(-7..=7).contains(&x)
                || !(-7..=7).contains(&z)
                || !(0..=23).contains(&y)
                || (y == 0 && (x != 0 || z != 0 || block.name().ends_with("_leaves")))
                || cells.insert([x, y, z], block.clone()).is_some()
            {
                return Err("树木须为单一树根、冠幅不超 15 格、高度不超 24 格");
            }
            radius = radius.max(x.abs()).max(z.abs());
        }
        if !cells.contains_key(&[0; 3]) || !cells.values().any(|b| b.name().ends_with("_leaves")) {
            return Err("需要有根和树冠的树木素材");
        }
        let mut open = vec![[0; 3]];
        let mut seen = BTreeSet::new();
        while let Some(p) = open.pop() {
            if !seen.insert(p) {
                continue;
            }
            for a in 0..3 {
                for step in [-1, 1] {
                    let mut q = p;
                    q[a] += step;
                    if cells.contains_key(&q) {
                        open.push(q);
                    }
                }
            }
        }
        if seen.len() != cells.len() {
            return Err("树冠有悬空方块，请先修复素材");
        }
        Ok(Shape { cells, radius })
    }
}
