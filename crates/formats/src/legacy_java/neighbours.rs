//! Direction and corner rules adapted from Archivox mcedit.ts, d3df54cf,
//! Apache-2.0. Resolve after the entire window, independent of input order.
use super::*;
const SIDES: [(&str, i32, i32); 4] = [
    ("north", 0, -1),
    ("east", 1, 0),
    ("south", 0, 1),
    ("west", -1, 0),
];

fn adjacent(world: &Volume, [x, y, z]: Pos, side: usize) -> Option<&BlockState> {
    let (_, dx, dz) = SIDES[side % 4];
    let p = [x.checked_add(dx)?, y, z.checked_add(dz)?];
    if !world.known_pages.contains(&split(p).0) {
        return None;
    }
    let b = &world.states[usize::from(world.grid.get(p).copied().unwrap_or(0))];
    if b.id().starts_with("owf:legacy_") || (b.is_air() && world.extraction_losses.get(p).is_some())
    {
        None
    } else {
        Some(b)
    }
}
fn stair(b: &BlockState) -> Option<(usize, &str)> {
    if !b.id().ends_with("_stairs") {
        return None;
    }
    let facing = property(b, "facing")?;
    Some((
        SIDES.iter().position(|s| s.0 == facing)?,
        property(b, "half")?,
    ))
}
fn corner(world: &Volume, p: Pos, b: &BlockState) -> Option<&'static str> {
    let (dir, half) = stair(b)?;
    for (offset, outer) in [(0, true), (2, false)] {
        let Some((turn, other_half)) = stair(adjacent(world, p, dir + offset)?) else {
            continue;
        };
        if dir % 2 == turn % 2 || half != other_half {
            continue;
        }
        let side = if outer { turn + 2 } else { turn };
        if stair(adjacent(world, p, side)?) == Some((dir, half)) {
            continue;
        }
        let left = (dir + 3) % 4 == turn;
        return Some(match (outer, left) {
            (true, true) => "outer_left",
            (true, false) => "outer_right",
            (false, true) => "inner_left",
            (false, false) => "inner_right",
        });
    }
    Some("straight")
}
fn door(world: &Volume, mut p: Pos, b: &mut BlockState) -> Result<bool> {
    let upper = property(b, "half") == Some("upper");
    p[1] += if upper { -1 } else { 1 };
    let Some(&slot) = world.grid.get(p) else {
        return Ok(false);
    };
    let other = &world.states[usize::from(slot)];
    if b.id() != other.id()
        || property(other, "half") != Some(if upper { "lower" } else { "upper" })
    {
        return Ok(false);
    }
    for key in if upper {
        ["facing", "open"]
    } else {
        ["hinge", "powered"]
    } {
        let Some(v) = property(other, key) else {
            return Ok(false);
        };
        set(b, key, v)?;
    }
    Ok(true)
}
fn connections(world: &Volume, p: Pos, b: &mut BlockState) -> Result<()> {
    // Sturdiness, redstone updates and wall-post shape depend on the game.
    // These are display hints only and remain blocked for strict extraction.
    let mut joins = [false; 4];
    let wall = b.id().ends_with("_wall");
    for (side, (name, _, _)) in SIDES.into_iter().enumerate() {
        let Some(other) = adjacent(world, p, side) else {
            continue;
        };
        let id = other.id();
        let same = if wall {
            id.ends_with("_wall")
        } else if b.id().ends_with("_fence") {
            id.ends_with("_fence")
                && (id == "minecraft:nether_brick_fence")
                    == (b.id() == "minecraft:nether_brick_fence")
        } else {
            id.ends_with("_pane")
                || id == "minecraft:iron_bars"
                || id.ends_with("_glass")
                || id == "minecraft:glass"
        };
        let solid = matches!(
            id,
            "minecraft:stone"
                | "minecraft:bricks"
                | "minecraft:cobblestone"
                | "minecraft:stone_bricks"
                | "minecraft:dirt"
        ) || ["_planks", "_concrete", "_log", "_wool"]
            .iter()
            .any(|suffix| id.ends_with(suffix));
        joins[side] = same || solid;
        if joins[side] {
            set(b, name, if wall { "low" } else { "true" })?;
        }
    }
    if wall {
        let straight = matches!(
            joins,
            [true, false, true, false] | [false, true, false, true]
        );
        set(b, "up", if straight { "false" } else { "true" })?;
    }
    Ok(())
}

pub(crate) fn resolve(world: &mut Volume, pending: Vec<Pos>) -> Result<()> {
    for p in pending {
        let Some(&id) = world.grid.get(p) else {
            continue;
        };
        let mut b = world.states[usize::from(id)].clone();
        let exact = if world.extraction_losses.get(p) == Some(&DYNAMIC) {
            // Tall plants store the species in their lower block. Metadata
            // of the upper block alone is not a species identifier.
            if let Some(&base) = world.grid.get([p[0], p[1] - 1, p[2]]) {
                let lower = &world.states[usize::from(base)];
                if matches!(
                    lower.id(),
                    "minecraft:sunflower"
                        | "minecraft:lilac"
                        | "minecraft:tall_grass"
                        | "minecraft:large_fern"
                        | "minecraft:rose_bush"
                        | "minecraft:peony"
                ) && property(lower, "half") == Some("lower")
                {
                    b = lower.clone();
                    set(&mut b, "half", "upper")?;
                }
            }
            false
        } else if b.id().ends_with("_door") {
            door(world, p, &mut b)?
        } else if b.id().ends_with("_stairs") {
            if let Some(value) = corner(world, p, &b) {
                set(&mut b, "shape", value)?;
                true
            } else {
                false
            }
        } else {
            connections(world, p, &mut b)?;
            false
        };
        if exact && world.extraction_losses.get(p) == Some(&CONNECT) {
            world.extraction_losses.remove(p);
        }
        if b != world.states[usize::from(id)] {
            let next = world.register(b)?;
            world.put(p, next)?;
        }
    }
    Ok(())
}
