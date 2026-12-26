//! Shared constants for the world grid. Coordinates refer to blocks, not pixels.
pub mod block;
pub mod boundaries;
pub mod bridges;
pub mod district;
pub mod district_evaluation;
pub mod grid;
pub mod instances;
pub mod landscape;
pub mod materials;
pub mod palette;
pub mod recognition;
pub mod regions;
pub mod roads;
pub mod selection_set;
pub mod site_analysis;
pub mod site_solver;
pub mod terrain;
pub mod tools;

pub const PAGE_EDGE: i32 = 16;

/// The page and non-negative local offset for a coordinate on any world axis.
pub fn page_offset(value: i32) -> (i32, i32) {
    (value.div_euclid(PAGE_EDGE), value.rem_euclid(PAGE_EDGE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn page_boundaries_include_negative_coordinates() {
        for (value, expected) in [
            (-17, (-2, 15)),
            (-16, (-1, 0)),
            (-1, (-1, 15)),
            (0, (0, 0)),
            (15, (0, 15)),
            (16, (1, 0)),
        ] {
            assert_eq!(page_offset(value), expected);
        }
    }
}
