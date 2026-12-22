//! Offline CLI helper for differential state-transform testing against Archivox.
//!
//! Reads TSV lines `<state>\t<rotation_deg>\t<mirror>` on stdin and prints
//! `<transformed_state>\t<warning_count>\t<warning_props_csv>` on stdout.

use std::io::{self, BufRead, Write};

use owf_world::block::{BlockState, PropertyValue};
use owf_world::tools::{Mirror, RotationY, transform_block_state};

fn parse_state(raw: &str) -> Result<BlockState, String> {
    let Some((id, rest)) = raw.split_once('[') else {
        return BlockState::new(raw).map_err(|e| e.to_string());
    };
    let inner = rest
        .strip_suffix(']')
        .ok_or_else(|| format!("unterminated '[' in '{raw}'"))?;
    let mut state = BlockState::new(id).map_err(|e| e.to_string())?;
    if !inner.is_empty() {
        for pair in inner.split(',') {
            let (k, v) = pair
                .split_once('=')
                .ok_or_else(|| format!("invalid property '{pair}'"))?;
            state
                .set_property(k, PropertyValue::String(v.to_owned()))
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(state)
}

fn format_state(state: &BlockState) -> String {
    if state.properties().is_empty() {
        return state.id().to_owned();
    }
    let props: Vec<String> = state
        .properties()
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect();
    format!("{}[{}]", state.id(), props.join(","))
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    for line in stdin.lock().lines() {
        let line = line.expect("stdin read");
        if line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() != 3 {
            panic!("expected 3 TSV fields, got '{line}'");
        }
        let state = parse_state(parts[0]).expect("valid state");
        let rotation = match parts[1] {
            "0" => RotationY::Deg0,
            "90" => RotationY::Deg90,
            "180" => RotationY::Deg180,
            "270" => RotationY::Deg270,
            other => panic!("invalid rotation '{other}'"),
        };
        let mirror = match parts[2] {
            "none" => Mirror::None,
            "x" => Mirror::X,
            "z" => Mirror::Z,
            other => panic!("invalid mirror '{other}'"),
        };
        let (next, warnings) = transform_block_state(&state, rotation, mirror, [0, 0, 0]);
        let props: Vec<&str> = warnings
            .iter()
            .filter_map(|w| w.property.as_deref())
            .collect();
        writeln!(
            out,
            "{}\t{}\t{}",
            format_state(&next),
            warnings.len(),
            props.join(",")
        )
        .expect("stdout write");
    }
    out.flush().expect("flush");
}
