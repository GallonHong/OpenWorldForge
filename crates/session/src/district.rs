//! Advisory only. No raw map bytes, transferable member masks or handles.
use owf_world::recognition::district::{self, Tile};
use serde::{Deserialize, Serialize};
type Point = [i32; 3];

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ObservationTile {
    min: Point,
    size: Point,
    palette: Vec<String>,
    values: Vec<i32>,
    #[serde(default)]
    restricted: Vec<usize>,
}

#[derive(Debug, Serialize)]
pub struct Outline {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub parent: Option<String>,
    pub count: usize,
    #[serde(rename = "box")]
    pub bounds: [Point; 2],
    pub incomplete: bool,
    pub restricted: usize,
    pub notes: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Inspection {
    pub items: Vec<Outline>,
    pub known: usize,
    pub holes: usize,
    pub blocked: usize,
    pub overlap: usize,
    pub tiles: usize,
}

pub fn inspect(
    bounds: [Point; 2],
    tiles: Vec<ObservationTile>,
    mut cancel: impl FnMut() -> bool,
) -> Result<Inspection, String> {
    let tiles = tiles
        .into_iter()
        .map(|t| Tile {
            min: t.min,
            size: t.size,
            palette: t.palette,
            values: t.values,
            restricted: t.restricted,
        })
        .collect();
    let data = district::analyze(bounds, tiles, &mut cancel)?;
    let [w, _, d] = data.size.map(|v| v as usize);
    let mut items = Vec::new();
    for (n, t) in data.candidates.into_iter().enumerate() {
        let mut lo = [i32::MAX; 3];
        let mut hi = [i32::MIN; 3];
        let mut restricted = 0;
        for (index, &i) in t.cells.iter().enumerate() {
            if index % 1024 == 0 && cancel() {
                return Err("街区分析已取消".into());
            }
            let offset = [i % w, i / w / d, i / w % d];
            for k in 0..3 {
                let p = data.min[k] + offset[k] as i32;
                lo[k] = lo[k].min(p);
                hi[k] = hi[k].max(p);
            }
            restricted += usize::from(data.restricted.contains(&i));
        }
        let mut notes = t.reasons;
        if restricted > 0 {
            notes.push(format!("{restricted} 个受限格需要在单栋范围内核对"))
        }
        if t.cells.len() > 65_536 {
            notes.push("成员数量超过单件预算，请分层核对".into());
        }
        items.push(Outline {
            id: format!("district_{n}"),
            parent: t.parent.map(|p| format!("district_{p}")),
            kind: t.kind,
            name: t.name,
            count: t.cells.len(),
            bounds: [lo, hi],
            notes,
            incomplete: t.incomplete,
            restricted,
        });
    }
    if cancel() {
        return Err("街区分析已取消".into());
    }
    Ok(Inspection {
        items,
        known: data.known,
        holes: data.holes,
        blocked: data.blocked,
        overlap: data.overlap,
        tiles: data.tiles,
    })
}
