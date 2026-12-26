//! Read-only desktop bootstrap contract. No project is opened on startup.
use serde::Serialize;
pub mod block_eligibility;
pub mod build_strokes;
pub mod district;
pub mod editing;
mod landscape_mesh;
pub mod project_origin;
pub mod recognition;
pub mod voxels;
pub mod world_browser;
pub mod world_plan;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Bootstrap {
    protocol_version: u32,
    engine_version: &'static str,
    page_edge: i32,
}

pub fn bootstrap() -> Bootstrap {
    Bootstrap {
        protocol_version: 1,
        engine_version: env!("CARGO_PKG_VERSION"),
        page_edge: owf_world::PAGE_EDGE,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn desktop_response_matches_shared_fixture() {
        let fixture: serde_json::Value =
            serde_json::from_str(include_str!("../../../contracts/bootstrap.example.json"))
                .unwrap();
        assert_eq!(serde_json::to_value(super::bootstrap()).unwrap(), fixture);
    }
}
