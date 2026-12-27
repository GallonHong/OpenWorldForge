//! Keep one project-wide identity and ordering. Only disjoint, untouched
//! regions can be omitted from the local height/vegetation computation.
use super::*;

type Rect = [i32; 4];
fn area_bounds(area: &Area) -> Result<Rect> {
    // Use the same edge convention, brush mask, coordinate checks and
    // registered tree crown as a single-region evaluation.
    scope_of(std::slice::from_ref(area), &[], &[])?.ok_or("区域缺少有效轮廓")
}
fn pin_bounds(doc: &TerrainDocument, [x, z]: Xz) -> Result<Rect> {
    if x.unsigned_abs() > 30_000_001 || z.unsigned_abs() > 30_000_001 {
        return Err("手种树超出世界坐标范围");
    }
    let radius = doc
        .saplings
        .iter()
        .find(|t| t.at == [x, z])
        .map(|s| s.tree.shape())
        .transpose()?
        .map_or(1, |tree| tree.radius.max(1));
    Ok([x - radius, z - radius, x + radius, z + radius])
}
fn intersects([l, t, r, b]: Rect, [x, z, u, v]: Rect) -> bool {
    // One-ring surface/slope samples can depend on an adjacent feature.
    l <= u + 1 && t <= v + 1 && r >= x - 1 && b >= z - 1
}
pub(super) fn valid(doc: &TerrainDocument) -> Result<()> {
    if scope(doc).is_ok() {
        return Ok(());
    }
    // A single object must always fit the local budget. Remote objects do
    // not allocate a raster over the unobserved gap between visits.
    for a in &doc.areas {
        area_bounds(a)?;
    }
    for &p in &doc.pins {
        pin_bounds(doc, p)?;
    }
    Ok(())
}
pub(super) fn relevant(doc: &TerrainDocument, regions: &[Rect]) -> Result<bool> {
    if regions.is_empty() {
        return Ok(false);
    }
    let touches = |bounds| regions.iter().any(|r| intersects(bounds, *r));
    for a in &doc.areas {
        if touches(area_bounds(a)?) {
            return Ok(true);
        }
    }
    for &p in &doc.pins {
        if touches(pin_bounds(doc, p)?) {
            return Ok(true);
        }
    }
    Ok(false)
}
fn check(bounds: Rect, world: Rect) -> std::result::Result<(), String> {
    let [l, t, r, b] = bounds;
    let [x, z, u, v] = world;
    if l < x || t < z || r > u || b > v {
        let a = if l < x {
            l
        } else if r > u {
            (u + 1).max(l)
        } else {
            l
        };
        let c = if t < z {
            t
        } else if b > v {
            (v + 1).max(t)
        } else {
            t
        };
        return Err(format!(
            "圈地或树冠 X {a} Z {c}（页 {} / {}）不完整，请返回原区域或补读相邻区块。整笔未应用",
            a.div_euclid(16),
            c.div_euclid(16)
        ));
    }
    Ok(())
}
pub(in crate::editing::terrain) fn changes(
    old: &TerrainDocument,
    new: &TerrainDocument,
    base: &Volume,
) -> std::result::Result<(), String> {
    if base.render_center.is_none() {
        return Ok(());
    }
    let world = world_xz_bounds(base).ok_or("尚未加载完整地形")?;
    // Check both ends of a move. Otherwise deleting an invisible layer or
    // dragging it into view would strand its voxels in the original window.
    for (a, b) in [(old, new), (new, old)] {
        for area in &a.areas {
            if !b.areas.iter().any(|v| v == area) {
                check(area_bounds(area)?, world)?;
            }
        }
        for &p in &a.pins {
            if !b.pins.contains(&p)
                || a.saplings.iter().find(|s| s.at == p) != b.saplings.iter().find(|s| s.at == p)
            {
                check(pin_bounds(a, p)?, world)?;
            }
        }
    }
    Ok(())
}
pub(super) fn build(
    doc: &TerrainDocument,
    ops: &[LayerOp],
    base: &Volume,
) -> std::result::Result<Field, String> {
    if base.render_center.is_none() {
        return Field::sample(doc, ops, base);
    }
    let world = world_xz_bounds(base).ok_or("尚未加载完整地形")?;
    let mut visible = TerrainDocument::default();
    let mut indices = vec![];
    for (index, area) in doc.areas.iter().enumerate() {
        let bounds = area_bounds(area)?;
        if intersects(bounds, world) {
            check(bounds, world)?;
            indices.push(index);
        }
    }
    for &p in &doc.pins {
        let bounds = pin_bounds(doc, p)?;
        if intersects(bounds, world) {
            check(bounds, world)?;
            visible.pins.push(p);
        }
    }
    if indices.len() == doc.areas.len() && visible.pins.len() == doc.pins.len() {
        return Field::sample(doc, ops, base);
    }
    visible
        .areas
        .extend(indices.iter().map(|&i| doc.areas[i].clone()));
    visible.saplings.extend(
        doc.saplings
            .iter()
            .filter(|s| visible.pins.contains(&s.at))
            .cloned(),
    );
    let mut field = Field::sample(&visible, ops, base)?;
    for index in field.sources.values_mut() {
        *index = *indices.get(*index).ok_or("林区归属不可用")?;
    }
    Ok(field)
}
