//! Synthetic, in-memory LevelDB manifest and log fixtures.
use std::collections::BTreeMap;

pub type Files = BTreeMap<String, Vec<u8>>;
pub type Record = (Vec<u8>, Option<Vec<u8>>);

pub fn var(mut n: usize) -> Vec<u8> {
    let mut out = vec![];
    while n >= 128 {
        out.push(n as u8 | 128);
        n >>= 7
    }
    out.push(n as u8);
    out
}
fn prefixed(value: &[u8]) -> Vec<u8> {
    let mut out = var(value.len());
    out.extend(value);
    out
}
// Bitwise fixture generator independent of the reader's lookup table.
pub fn crc(bytes: &[u8]) -> [u8; 4] {
    let mut c = !0u32;
    for b in bytes {
        c ^= u32::from(*b);
        for _ in 0..8 {
            c = if c & 1 != 0 {
                (c >> 1) ^ 0x82f63b78
            } else {
                c >> 1
            }
        }
    }
    (!c).rotate_right(15).wrapping_add(0xa282ead8).to_le_bytes()
}
pub fn physical(kind: u8, data: &[u8]) -> Vec<u8> {
    let mut payload = vec![kind];
    payload.extend(data);
    let mut out = crc(&payload).to_vec();
    out.extend((data.len() as u16).to_le_bytes());
    out.extend(payload);
    out
}
pub fn batch(seq: u64, records: &[Record]) -> Vec<u8> {
    let mut out = seq.to_le_bytes().to_vec();
    out.extend((records.len() as u32).to_le_bytes());
    for (k, value) in records {
        out.push(u8::from(value.is_some()));
        out.extend(prefixed(k));
        if let Some(v) = value {
            out.extend(prefixed(v))
        }
    }
    out
}
pub fn files(records: &[Record]) -> Files {
    BTreeMap::from([
        ("CURRENT".into(), b"MANIFEST-000001\n".to_vec()),
        (
            "MANIFEST-000001".into(),
            physical(1, &[2, 4, 9, 0, 3, 6, 4, 12]),
        ),
        ("000004.log".into(), physical(1, &batch(10, records))),
    ])
}
