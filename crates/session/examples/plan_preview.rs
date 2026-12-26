//! Print the same detached planning preview as the desktop, for offline fixture comparisons.
//! cargo run --example plan_preview -p owf-session --locked < contracts/world-city.example.json
use owf_session::{editing::generation::Stop, world_plan};
use std::io::{self, Read};
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut bytes = Vec::new();
    io::stdin().take(16_777_217).read_to_end(&mut bytes)?;
    if bytes.len() > 16_777_216 {
        return Err("规划输入超过 16 MiB".into());
    }
    let doc = serde_json::from_slice(&bytes)?;
    let stop = Stop::default();
    match std::env::args().nth(1).as_deref() {
        None => serde_json::to_writer(io::stdout().lock(), &world_plan::map(doc, &stop)?)?,
        Some("--copy") => {
            serde_json::to_writer(io::stdout().lock(), &world_plan::blueprint(doc, &stop)?)?
        }
        _ => return Err("仅支持 --copy 或直接查看规划".into()),
    }
    Ok(())
}
