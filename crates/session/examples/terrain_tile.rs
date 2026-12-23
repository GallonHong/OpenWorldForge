//! Offline P1-14 fixture generator and validation through the real editor.
use owf_session::editing::{Action, Editor};
use owf_world::{
    block::BlockState,
    terrain::{HeightTile, river_valley},
    tools::{Budget, WeightedEntry, WeightedPalette},
};
use serde_json::json;
use std::io::{self, Read};

fn verify(place: bool) -> Result<(), Box<dyn std::error::Error>> {
    let mut frame = Vec::new();
    io::stdin().take(24 * 1024 * 1024).read_to_end(&mut frame)?;
    if !frame.starts_with(b"OWS1") {
        return Err("expected a wrapped Java blueprint".into());
    }
    let (_, view) = Editor::open(frame.clone(), i32::MIN, i32::MAX)?;
    let mut changed = 0;
    if place {
        let (mut demo, initial) = Editor::open(vec![0], i32::MIN, i32::MAX)?;
        let token = initial.edit.ok_or("missing session")?.token;
        let asset = demo.import_asset(token, "river.schem".into(), frame)?;
        let request = serde_json::from_value(json!({"action":"tool","tool":{
            "mode":"place","asset_id":asset.id,"asset_version":asset.version,
            "target":[-20,78,-16],"anchor":[0,0,0],"orientation":{},"empty":true
        }}))?;
        let preview = demo.run(token, request)?.edit.ok_or("missing placement")?;
        changed = preview.pending;
        if changed == 0 {
            return Err("empty placement".into());
        }
        let committed = demo
            .run(preview.token, Action::Commit)?
            .edit
            .ok_or("commit failed")?;
        demo.run(committed.token, Action::Undo)?;
    }
    let data = serde_json::to_value(view)?;
    println!(
        "{}",
        json!({"pages":data["pages"].as_array().ok_or("no pages")?.len(),"placedAndUndone":changed})
    );
    Ok(())
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let arg = args.next().ok_or("pass a u64 seed or verify")?;
    let small = args.next().as_deref() == Some("small");
    if arg == "verify" {
        return verify(small);
    }
    let seed = arg.parse::<u64>()?;
    let (origin, size) = if small {
        ([-20, -16], [40, 32])
    } else {
        ([-73, -57], [144, 112])
    };
    let [width, depth] = size;
    let mut ground = vec![0; width * depth];
    let mut water = vec![None; width * depth];
    let mut steps = vec![0; width * depth];
    let mut pines = Vec::new();
    let foliage = WeightedPalette::new(vec![
        WeightedEntry {
            state: BlockState::air(),
            weight: 35,
        },
        WeightedEntry {
            state: BlockState::new("minecraft:spruce_log")?,
            weight: 1,
        },
    ])?;
    // Stitch multiple independently sampled tiles using clipped page ownership.
    for dz in (0..depth).step_by(32) {
        for dx in (0..width).step_by(32) {
            let start = [origin[0] + dx as i32, origin[1] + dz as i32];
            let tile = HeightTile::sample(
                start,
                [(width - dx).min(32), (depth - dz).min(32)],
                Budget::new(34 * 34, 32 * 32),
                |at| Ok(Some(river_valley(seed, at))),
                || false,
            )?;
            for ([x, z], cell) in tile.page_order() {
                let i = (x - origin[0]) as usize + width * (z - origin[1]) as usize;
                let col = cell.surface.ok_or("missing procedural ground")?;
                let y = col.ground();
                ground[i] = y;
                water[i] = col.water();
                steps[i] = cell.max_step.ok_or("missing apron")?;
                if (64..79).contains(&y) && steps[i] <= 1 && !foliage.pick([x, y, z], seed).is_air()
                {
                    pines.push(i);
                }
            }
        }
    }
    serde_json::to_writer(
        io::stdout(),
        &json!({"tile":{"schema":1,"origin":origin,"size":size,"ground":ground,"water":water},"steps":steps,"pines":pines}),
    )?;
    Ok(())
}
