//! Offline ID-by-ID capability report for the two pinned target profiles.
use owf_session::block_eligibility::{catalog, catalog_stats, evaluate};
use serde_json::json;
use std::io::{self, Write};

fn main() -> io::Result<()> {
    let reports = ["java", "bedrock"].map(|platform| {
        let rows = catalog(platform)
            .into_iter()
            .map(|material| {
                let verdict = evaluate(&material);
                json!({"material": material, "eligibility": verdict})
            })
            .collect::<Vec<_>>();
        json!({"platform":platform, "stats":catalog_stats(platform), "rows":rows})
    });
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    serde_json::to_writer(&mut stdout, &reports)?;
    stdout.write_all(b"\n")
}
