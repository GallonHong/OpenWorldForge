use super::*;

const DYES: [&str; 16] = [
    "white",
    "orange",
    "magenta",
    "light_blue",
    "yellow",
    "lime",
    "pink",
    "gray",
    "light_gray",
    "cyan",
    "purple",
    "blue",
    "brown",
    "green",
    "red",
    "black",
];

fn flower(item: &Tag) -> Option<String> {
    let value = item.field("Item").ok()?;
    let item_name = value.text().ok().and_then(|s| s.strip_prefix("minecraft:"));
    let n = item.field("Data").ok()?.number().ok()?;
    let id = match (item_name, value.number().ok()) {
        (Some("air"), _) | (_, Some(0)) => return Some("flower_pot".into()),
        (Some("sapling"), _) | (_, Some(6)) if (0..=5).contains(&n) => 6,
        (Some("red_flower"), _) | (_, Some(38)) if (0..=8).contains(&n) => 38,
        (Some("yellow_flower"), _) | (_, Some(37)) if n == 0 => 37,
        (Some("tallgrass"), _) | (_, Some(31)) if n == 2 => 31,
        (Some("deadbush"), _) | (_, Some(32)) if n == 0 => 32,
        (Some("brown_mushroom"), _) | (_, Some(39)) if n == 0 => 39,
        (Some("red_mushroom"), _) | (_, Some(40)) if n == 0 => 40,
        (Some("cactus"), _) | (_, Some(81)) if n == 0 => 81,
        _ => return None,
    };
    let plant = registry()
        .get(id * 16 + n as usize)?
        .as_ref()?
        .id()
        .strip_prefix("minecraft:")?;
    Some(format!("potted_{plant}"))
}

fn visual_state(state: &BlockState, item: &Tag) -> Option<BlockState> {
    let id = item.field("id").ok()?.text().ok()?;
    let number = |k| item.field(k).ok()?.number().ok();
    let name = state.id();
    if let Some(data) = name.strip_prefix("owf:legacy_144_")
        && matches!(id, "Skull" | "minecraft:skull")
    {
        let model = *[
            "skeleton_skull",
            "wither_skeleton_skull",
            "zombie_head",
            "player_head",
            "creeper_head",
            "dragon_head",
        ]
        .get(number("SkullType")? as usize)?;
        let face = data.parse::<usize>().ok()? & 7;
        let (model, k, v) = if face == 1 {
            let rotation = number("Rot")?;
            if !(0..16).contains(&rotation) {
                return None;
            }
            (model.to_owned(), "rotation", rotation.to_string())
        } else {
            let direction = *["north", "south", "west", "east"].get(face.checked_sub(2)?)?;
            let (family, kind) = model.rsplit_once('_')?;
            (
                format!("{family}_wall_{kind}"),
                "facing",
                direction.to_owned(),
            )
        };
        let mut shown = BlockState::new(format!("minecraft:{model}")).ok()?;
        set(&mut shown, k, &v).ok()?;
        return Some(shown);
    }
    let replacement = match id {
        "minecraft:flower_pot" | "FlowerPot" if name.starts_with("minecraft:potted_") => {
            flower(item).unwrap_or_else(|| "flower_pot".into())
        }
        "minecraft:bed" | "Bed" if name == "minecraft:red_bed" => {
            format!("{}_bed", DYES.get(number("color")? as usize)?)
        }
        "minecraft:banner" | "Banner"
            if name == "minecraft:white_banner" || name == "minecraft:white_wall_banner" =>
        {
            let base = number("Base")?;
            if !(0..16).contains(&base) {
                return None;
            }
            format!(
                "{}{}",
                DYES[(15 - base) as usize],
                name.strip_prefix("minecraft:white")?
            )
        }
        _ => return None,
    };
    let mut shown = BlockState::new(format!("minecraft:{replacement}")).ok()?;
    for (k, v) in state.properties() {
        shown.set_property(k, v.clone()).ok()?;
    }
    Some(shown)
}

pub(super) fn visual(world: &mut Volume, p: Pos, item: &Tag) -> Result<()> {
    if let Some(&slot) = world.grid.get(p)
        && let Some(next) = visual_state(&world.states[usize::from(slot)], item)
    {
        let id = world.register(next)?;
        world.put(p, id)?;
    }
    Ok(())
}
