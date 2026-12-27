//! Synthetic data only. Exercise the same segment protocol as the desktop.
use super::*;
use std::{cell::Cell, io::Read};

#[test]
fn interrupted_after_wal_append_discards_both_spools_and_cannot_resume() {
    let dir = Temp::new();
    let files = sample_bedrock();
    let mut e = bedrock_editor(&files);
    paint(&mut e, [-1, -12, 3], [-1, -12, 3]);
    let mut job = staged(&e, 1, &dir.0, &files);
    let work = fs::read_dir(&dir.0)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let target = work.join("after.db");
    let cancelled = Cell::new(false);
    let error = job
        .prepare(&|| {
            if target.exists() {
                cancelled.set(true);
            }
            cancelled.get()
        })
        .unwrap_err();
    assert!(cancelled.get() && error.contains("取消"), "{error}");
    assert!(work.join("before.db").is_file());
    assert!(job.prepare(&|| false).is_err());
    assert!(job.publish(&e).is_err());
    assert_eq!(fs::read_dir(&dir.0).unwrap().count(), 0);
    let mut retry = staged(&e, 1, &dir.0, &files);
    retry.prepare(&|| false).unwrap();
    let copy = retry.publish(&e).unwrap();
    assert_eq!(copy.changed, 1);
    assert_eq!(archive(&copy.path).len(), files.len());
}

const BLOCK: usize = 32768;
const BLOCKS: usize = 704;
const SIZE: usize = BLOCK * BLOCKS;

fn wal_block(id: usize, i: usize) -> Vec<u8> {
    let seq = (id * BLOCKS + i) as u64;
    let payload = leveldb::batch(
        seq,
        &[(
            b"unrecognized-key".to_vec(),
            Some(seq.to_le_bytes().to_vec()),
        )],
    );
    let mut block = leveldb::physical(1, &payload);
    block.resize(BLOCK, 0);
    block
}

#[test]
#[ignore = "66 MiB synthetic active WALs with streaming SHA-256 and full archive reread"]
fn staged_66_mib_database_preserves_every_active_wal_prefix() {
    let dir = Temp::new();
    let files = sample_bedrock();
    let mut e = bedrock_editor(&files);
    paint(&mut e, [-1, -12, 3], [-1, -12, 3]);
    let mut job = WorldExport::begin(
        &e,
        ExportRequest {
            token: e.token(),
            source_id: "a".repeat(64),
            revision: 1,
            files: files.len() + 3,
            bytes: files.values().map(Vec::len).sum::<usize>() as u64 + (3 * SIZE) as u64,
        },
        &dir.0,
    )
    .unwrap();
    for (name, data) in &files {
        job.append(member(name, data), data).unwrap();
    }
    for id in 5..=7 {
        let name = format!("db/{id:06}.log");
        for start in (0..BLOCKS).step_by(128) {
            let bytes = (start..(start + 128).min(BLOCKS))
                .flat_map(|i| wal_block(id, i))
                .collect::<Vec<_>>();
            let mut m = member(&name, &bytes);
            m.size = SIZE as u64;
            m.offset = (start * BLOCK) as u64;
            job.append(m, &bytes).unwrap();
        }
    }
    job.prepare(&|| false).unwrap();
    let copy = job.publish(&e).unwrap();
    assert_eq!(copy.changed, 1);
    let mut z = zip::ZipArchive::new(fs::File::open(&copy.path).unwrap()).unwrap();
    assert_eq!(z.len(), files.len() + 3);
    let mut block = vec![0; BLOCK];
    for id in 5..=7 {
        let mut row = z.by_name(&format!("db/{id:06}.log")).unwrap();
        for i in 0..BLOCKS {
            row.read_exact(&mut block).unwrap();
            assert_eq!(block, wal_block(id, i));
        }
        let mut suffix = Vec::new();
        row.read_to_end(&mut suffix).unwrap();
        assert_eq!(suffix.is_empty(), id != 7);
        if id == 7 {
            let seq = u64::from_le_bytes(suffix[7..15].try_into().unwrap());
            assert_eq!(seq, (8 * BLOCKS) as u64);
        }
    }
    for (name, original) in files {
        let mut bytes = Vec::new();
        z.by_name(&name).unwrap().read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, original);
    }
}
