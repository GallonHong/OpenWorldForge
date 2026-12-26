//! Original, hand-authored 5 × 5 local blueprints. Each row runs west to
//! east; the street faces the last row (+Z). Store only complete stateless
//! Java blocks so the same template can face any of the four street sides.
use super::lots::{self, Asset, Door};

type Layer = [&'static [u8; 5]; 5];

fn block(mark: u8) -> &'static str {
    match mark {
        b'H' => "dark_oak_planks",
        b'S' => "spruce_planks",
        b'O' => "oak_planks",
        b'B' => "birch_planks",
        b'K' => "polished_blackstone_bricks",
        b'A' => "stone_bricks",
        b'M' => "smooth_sandstone",
        b'C' => "cyan_wool",
        b'W' => "white_wool",
        b'F' => "prismarine_bricks",
        b'R' => "red_terracotta",
        b'I' => "packed_ice",
        b'T' => "bricks",
        b'G' => "yellow_stained_glass",
        b'L' => "glowstone",
        b'Y' => "yellow_terracotta",
        b'D' => "dark_prismarine",
        b'P' => "waxed_cut_copper",
        _ => unreachable!("unknown landmark symbol"),
    }
}

fn asset(id: &str, name: &str, layers: &[Layer]) -> Asset {
    let mut palette = Vec::new();
    let mut blocks = Vec::new();
    let mut indices = [None; 256];
    for (y, layer) in layers.iter().enumerate() {
        for (z, row) in layer.iter().enumerate() {
            for (x, &symbol) in row.iter().enumerate() {
                if symbol == b'.' {
                    continue;
                }
                let index = *indices[symbol as usize].get_or_insert_with(|| {
                    palette.push(format!("minecraft:{}", block(symbol)));
                    palette.len() - 1
                });
                blocks.push([x, y, z, index]);
            }
        }
    }
    Asset {
        id: id.into(),
        name: name.into(),
        version: 1,
        digest: format!("{id}-v1"),
        size: [5, layers.len() as i32, 5],
        entrance: Door {
            local: [2, 0, 4],
            face: "+Z".into(),
        },
        palette,
        blocks,
    }
}

pub(super) fn templates() -> Vec<lots::Asset> {
    // Blue and white striped awning with a scalloped edge. Salmon and
    // turquoise stock sit on ice between the wooden boxes at the front.
    let fish = asset(
        "owf-fish-market",
        "潮汐鱼市",
        &[
            [b"SSSSS", b"SOOOS", b"SOOOS", b"SOOOS", b"SSOSS"],
            [b"HOOOH", b"S...O", b"O...S", b"HI.IH", b"B...O"],
            [b"HFIRH", b"B....", b"....B", b"HR.FH", b"....."],
            [b"HSSSH", b".....", b".....", b"HSSSH", b"C.C.C"],
            [b"CWCWC", b"C...C", b"C...C", b"CWCWC", b"CWCWC"],
            [b".....", b"CWCWC", b"CWCWC", b"CWCWC", b"....."],
        ],
    );
    // Recessed entry, amber glazing, a projecting illuminated signboard and
    // a hearth running through the right pitch of the red brick roof.
    let tavern = asset(
        "owf-tavern",
        "炉火酒馆",
        &[
            [b"AAAAA", b"AOOOA", b"AOOOA", b"AOOOA", b"AASAA"],
            [b"HSSSH", b"S..TS", b"S...S", b"HS.SH", b"....."],
            [b"HGGLH", b"G..TG", b"G...G", b"HG.GH", b"....."],
            [b"HHHHH", b"H..TH", b"H...H", b"HHHHH", b".YLY."],
            [b"TMMMT", b"TH.TT", b"TH.HT", b"TMGMT", b"THHHT"],
            [b".TTT.", b".THT.", b".THT.", b".TMT.", b".THT."],
            [b"..T..", b"..TT.", b"..T..", b"..T..", b"..T.."],
            [b".....", b"...K.", b".....", b".....", b"....."],
        ],
    );
    // Open views between the four piers, a waist-high balustrade, warm
    // underside lamp, nested green roof and a copper summit marker.
    let lookout = asset(
        "owf-lookout",
        "望潮山亭",
        &[
            [b"AAAAA", b"AOOOA", b"AOSOA", b"AOOOA", b"AAOAA"],
            [b"HSSSH", b"S...S", b"S...S", b"S...S", b"HS.SH"],
            [b"H...H", b".....", b".....", b".....", b"H...H"],
            [b"H...H", b".....", b".....", b".....", b"H...H"],
            [b"HBBBH", b"B...B", b"B.L.B", b"B...B", b"HBBBH"],
            [b"DDDDD", b"DBBBD", b"DBBBD", b"DBBBD", b"DDDDD"],
            [b".....", b".DDD.", b".DPD.", b".DDD.", b"....."],
            [b".....", b".....", b"..P..", b".....", b"....."],
        ],
    );
    vec![fish, tavern, lookout]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::block_eligibility::{self, Material};
    use owf_world::tools::{Mirror, RotationY, transform_block_state};
    use std::collections::BTreeSet;

    #[test]
    fn original_designs_are_distinct_and_pass_real_shop_preparation() {
        let assets = templates();
        assert_eq!(
            assets.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            ["owf-fish-market", "owf-tavern", "owf-lookout"]
        );
        let shops = lots::prepare(&assets).unwrap();
        assert_eq!(shops.len(), 3);
        for (a, signature) in assets.iter().zip([
            "minecraft:packed_ice",
            "minecraft:yellow_stained_glass",
            "minecraft:waxed_cut_copper",
        ]) {
            assert!(a.palette.iter().any(|id| id == signature));
            assert_eq!(a.size[0], 5);
            assert_eq!(a.size[2], 5);
            assert!((4..=9).contains(&a.size[1]));
            assert_eq!(a.entrance.local, [2, 0, 4]);
            assert_eq!(a.entrance.face, "+Z");
            assert_eq!(
                a.blocks.iter().map(|b| b[1]).max(),
                Some(a.size[1] as usize - 1)
            );
            let mut connected = BTreeSet::from([[2, 0, 4]]);
            let mut rest: BTreeSet<_> = a
                .blocks
                .iter()
                .map(|&[x, y, z, _]| [x as i32, y as i32, z as i32])
                .collect();
            while let Some(at) = connected.pop_first() {
                if rest.remove(&at) {
                    for axis in 0..3 {
                        for d in [-1, 1] {
                            let mut neighbour = at;
                            neighbour[axis] += d;
                            if rest.contains(&neighbour) {
                                connected.insert(neighbour);
                            }
                        }
                    }
                }
            }
            assert!(rest.is_empty(), "detached details in {}: {:?}", a.id, rest);
        }
    }

    #[test]
    fn all_twelve_facings_preserve_valid_states_full_floors_and_entrance_clearance() {
        use RotationY::*;
        for a in templates() {
            for rotation in [Deg0, Deg90, Deg180, Deg270] {
                let mut solid = BTreeSet::new();
                for &[x, y, z, _] in &a.blocks {
                    let p = rotation
                        .apply([x as i32 - 2, y as i32, z as i32 - 2])
                        .unwrap();
                    assert!(solid.insert(p));
                }
                for x in -2..=2 {
                    for z in -2..=2 {
                        assert!(solid.contains(&[x, 0, z]));
                    }
                }
                for z in -1..=2 {
                    for y in [1, 2] {
                        assert!(
                            !solid.contains(&rotation.apply([0, y, z]).unwrap()),
                            "{} passage",
                            a.id
                        );
                    }
                }
                for id in &a.palette {
                    let state = block_eligibility::default_material("java", id)
                        .unwrap()
                        .state()
                        .unwrap();
                    assert!(
                        state.properties().is_empty(),
                        "unexpected stateful block {id}"
                    );
                    let (rotated, warnings) =
                        transform_block_state(&state, rotation, Mirror::None, [0; 3]);
                    assert!(warnings.is_empty());
                    assert_eq!(rotated, state);
                    let verdict =
                        block_eligibility::evaluate(&Material::from_state("java", &rotated));
                    assert!(
                        verdict.place && verdict.export,
                        "{}: {:?}",
                        id,
                        verdict.reason
                    );
                }
            }
        }
    }
}
