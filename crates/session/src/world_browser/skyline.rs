//! Bounded, rendering-only vertical runs. Never extrapolate a roof to the ground.
use super::{CANCELLED, Coord, Result, Volume, marker};

const MAX_RUNS: usize = 8192;

pub(super) fn profile(
    volume: &Volume,
    [cx, cz]: Coord,
    cancelled: &impl Fn() -> bool,
) -> Result<Option<Vec<i32>>> {
    let mut output = Vec::<i32>::new();
    let mut previous = [None::<usize>; 256];
    let hidden: Vec<_> = volume.states.iter().map(|s| marker(s.id())).collect();
    for &[px, py, pz] in &volume.pages {
        if px != cx || pz != cz {
            continue;
        }
        if cancelled() {
            return Err(CANCELLED);
        }
        let Some(slots) = volume.grid.slots([px, py, pz]) else {
            continue;
        };
        // SparseGrid pages are X-fast, then Z, then Y. A whole page
        // therefore needs only one hash lookup and no per-block allocation.
        for (ly, plane) in slots.as_chunks::<256>().0.iter().enumerate() {
            let y = py * 16 + ly as i32;
            for (slot, last) in previous.iter_mut().enumerate() {
                let Some(id) = plane[slot] else {
                    continue;
                };
                if id == 0 || hidden[id as usize] {
                    continue;
                }
                let material = i32::from(id);
                if let Some(i) = *last
                    && output[i + 2].checked_add(1) == Some(y)
                    && output[i + 3] == material
                {
                    output[i + 2] = y;
                } else {
                    // Keep the complete top raster on overflow, never a truncated column.
                    if output.len() == 4 * MAX_RUNS {
                        return Ok(None);
                    }
                    *last = Some(output.len());
                    output.extend([slot as i32, y, y, material]);
                }
            }
        }
    }
    Ok(Some(output))
}

#[cfg(test)]
mod tests {
    use super::*;
    use owf_world::block::BlockState;

    #[test]
    fn bridge_gap_and_materials_survive_negative_page_edges() {
        let mut v = Volume::new("demo");
        let rock = v
            .register(BlockState::new("minecraft:stone").unwrap())
            .unwrap();
        let water = v
            .register(BlockState::new("minecraft:water").unwrap())
            .unwrap();
        let marker = v
            .register(BlockState::new("minecraft:barrier").unwrap())
            .unwrap();
        for (y, id) in [(-2, rock), (-1, water), (0, water), (1, marker), (7, rock)] {
            v.put([-1, y, -1], id).unwrap();
        }
        v.put([0, 7, -1], rock).unwrap();
        let runs = profile(&v, [-1, -1], &|| false).unwrap().unwrap();
        assert_eq!(
            runs,
            [
                255,
                -2,
                -2,
                rock as i32,
                255,
                -1,
                0,
                water as i32,
                255,
                7,
                7,
                rock as i32
            ]
        );
        assert_eq!(profile(&v, [-1, -1], &|| true), Err(CANCELLED));
    }

    #[test]
    fn over_budget_omits_the_whole_proxy() {
        let mut v = Volume::new("demo");
        let rock = v
            .register(BlockState::new("minecraft:stone").unwrap())
            .unwrap();
        for i in 0..=MAX_RUNS as i32 {
            v.put([i % 16, (i / 256) * 2, i / 16 % 16], rock).unwrap();
        }
        assert_eq!(profile(&v, [0, 0], &|| false), Ok(None));
    }
}
