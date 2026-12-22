//! Page-local greedy meshing. Zero is the empty marker for this render pass only.
use owf_world::grid::{SparseGrid, join};

/// Local solid cell, oriented face (−X,+X,−Y,+Y,−Z,+Z), cyclic U/V extents and material.
pub type Quad = [u16; 7];

pub fn mesh_page(
    grid: &SparseGrid<u16>,
    page: [i32; 3],
    budget: usize,
) -> Result<Vec<Quad>, &'static str> {
    let base = join(page, 0).ok_or("页坐标越界")?;
    // Include a one-cell halo so page boundaries don't emit hidden faces.
    let mut cells = [0u16; 18 * 18 * 18];
    const STRIDE: [usize; 3] = [1, 18, 324];
    for (i, cell) in cells.iter_mut().enumerate() {
        let offset = [i % 18, i / 18 % 18, i / 324];
        let mut at = base;
        if (0..3).all(|axis| {
            if let Some(value) = base[axis].checked_add(offset[axis] as i32 - 1) {
                at[axis] = value;
                true
            } else {
                false
            }
        }) {
            *cell = grid.get(at).copied().unwrap_or(0);
        }
    }
    let mut quads = Vec::new();
    for face in 0..6 {
        let axis = face / 2;
        let u = (axis + 1) % 3;
        let v = (axis + 2) % 3;
        for slice in 0..16 {
            let mut mask = [0u16; 256];
            let start = 1 + 18 + 324 + slice * STRIDE[axis];
            for (i, entry) in mask.iter_mut().enumerate() {
                let center = start + (i % 16) * STRIDE[u] + (i / 16) * STRIDE[v];
                let neighbor = if face % 2 == 0 {
                    center - STRIDE[axis]
                } else {
                    center + STRIDE[axis]
                };
                if cells[neighbor] == 0 {
                    *entry = cells[center];
                }
            }
            for i in 0..256 {
                let state = mask[i];
                if state == 0 {
                    continue;
                }
                if quads.len() >= budget {
                    return Err("可见面过多，请选择更小的区域");
                }
                let mut width = 1;
                while i % 16 + width < 16 && mask[i + width] == state {
                    width += 1;
                }
                let mut height = 1;
                while i / 16 + height < 16
                    && mask[i + height * 16..][..width].iter().all(|&x| x == state)
                {
                    height += 1;
                }
                for row in 0..height {
                    mask[i + row * 16..][..width].fill(0);
                }
                let mut q = [0, 0, 0, face as u16, width as u16, height as u16, state];
                q[axis] = slice as u16;
                q[u] = (i % 16) as u16;
                q[v] = (i / 16) as u16;
                quads.push(q);
            }
        }
    }
    Ok(quads)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_edges_at_integer_limits_do_not_wrap() {
        let mut grid = SparseGrid::new();
        for n in [i32::MIN, i32::MAX] {
            grid.insert([n; 3], 1);
        }
        for n in [i32::MIN, i32::MAX] {
            let page = owf_world::grid::split([n; 3]).0;
            assert_eq!(mesh_page(&grid, page, 6).unwrap().len(), 6);
        }
    }

    #[test]
    fn solid_page_merges_and_respects_budget() {
        let mut grid = SparseGrid::new();
        for i in 0..4096 {
            grid.insert(join([0; 3], i).unwrap(), 1);
        }
        let quads = mesh_page(&grid, [0; 3], 6).unwrap();
        assert_eq!(quads.len(), 6);
        assert!(quads.iter().all(|q| q[4..6] == [16, 16]));
        assert!(mesh_page(&grid, [0; 3], 5).is_err());
    }

    #[test]
    fn no_seam_across_zero_or_merge_across_materials() {
        let mut grid = SparseGrid::new();
        for axis in 0..3 {
            let mut a = [0; 3];
            a[axis] = -1;
            grid.insert(a, 1);
            grid.insert([0; 3], 2);
            assert_eq!(mesh_page(&grid, a, 10).unwrap().len(), 5);
            assert_eq!(mesh_page(&grid, [0; 3], 10).unwrap().len(), 5);
            grid.remove(a);
        }
        grid.insert([1, 0, 0], 3);
        assert_eq!(mesh_page(&grid, [0; 3], 10).unwrap().len(), 10);
        grid.insert([1, 0, 0], 2);
        assert_eq!(mesh_page(&grid, [0; 3], 10).unwrap().len(), 6);
    }
}
