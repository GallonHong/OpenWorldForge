// Deterministic coordinate+state digest, structured snapshot diffing, and manifest sanitization.
// Distinguishes same-count swaps, state-only diffs, timestamp-only runs, and upstream input changes.
import { sha256Hex } from './validate.mjs';

export function canonicalizeBlockState(id, states = {}) {
  const entries = Object.entries(states ?? {})
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${String(v)}`);
  return entries.length > 0 ? `${id}[${entries.join(',')}]` : String(id);
}

function normalizeBlockEntry(b) {
  if (Array.isArray(b)) {
    return {
      x: b[0],
      y: b[1],
      z: b[2],
      layer: 0,
      id: String(b[3]),
      states: b[4] ?? {},
    };
  }
  return {
    x: b.x,
    y: b.y,
    z: b.z,
    layer: b.layer ?? 0,
    id: String(b.id),
    states: b.states ?? {},
  };
}

/**
 * Compute a canonical SHA-256 digest over all blocks sorted by (x, y, z, layer, id, states).
 */
export function computeCanonicalBlockDigest(blocks) {
  const rows = [];
  for (const raw of blocks) {
    const b = normalizeBlockEntry(raw);
    rows.push(`${b.x},${b.y},${b.z},${b.layer}|${canonicalizeBlockState(b.id, b.states)}`);
  }
  rows.sort();
  return sha256Hex(rows.join('\n'));
}

function buildBlockMap(blocks) {
  const map = new Map();
  const idCounts = new Map();
  for (const raw of blocks) {
    const b = normalizeBlockEntry(raw);
    const key = `${b.x},${b.y},${b.z},${b.layer}`;
    const stateStr = canonicalizeBlockState(b.id, b.states);
    map.set(key, { ...b, stateStr });
    idCounts.set(b.id, (idCounts.get(b.id) ?? 0) + 1);
  }
  return { map, idCounts };
}

function sameCounts(a, b) {
  if (a.size !== b.size) return false;
  for (const [k, v] of a.entries()) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

/**
 * Compare two block snapshots and classify the difference honestly.
 */
export function diffBlockSnapshots(beforeBlocks, afterBlocks, metaBefore = {}, metaAfter = {}) {
  const a = buildBlockMap(beforeBlocks);
  const b = buildBlockMap(afterBlocks);
  const allKeys = [...new Set([...a.map.keys(), ...b.map.keys()])].sort((k1, k2) => {
    const [x1, y1, z1, l1] = k1.split(',').map(Number);
    const [x2, y2, z2, l2] = k2.split(',').map(Number);
    return x1 - x2 || y1 - y2 || z1 - z2 || l1 - l2;
  });

  const added = [];
  const removed = [];
  const replaced = [];
  const stateDiffs = [];

  for (const key of allKeys) {
    const av = a.map.get(key);
    const bv = b.map.get(key);
    if (!av && bv) {
      added.push({ at: [bv.x, bv.y, bv.z], layer: bv.layer, after: bv.stateStr });
    } else if (av && !bv) {
      removed.push({ at: [av.x, av.y, av.z], layer: av.layer, before: av.stateStr });
    } else if (av.stateStr !== bv.stateStr) {
      if (av.id === bv.id) {
        stateDiffs.push({
          at: [av.x, av.y, av.z],
          layer: av.layer,
          id: av.id,
          before: av.stateStr,
          after: bv.stateStr,
        });
      } else {
        replaced.push({
          at: [av.x, av.y, av.z],
          layer: av.layer,
          before: av.stateStr,
          after: bv.stateStr,
        });
      }
    }
  }

  const upstreamInputChanged =
    (metaBefore.inputSha256 ?? null) !== (metaAfter.inputSha256 ?? null) ||
    (metaBefore.projection ?? null) !== (metaAfter.projection ?? null) ||
    (metaBefore.modelVersion ?? null) !== (metaAfter.modelVersion ?? null);
  const timestampChanged = (metaBefore.timestamp ?? null) !== (metaAfter.timestamp ?? null);
  const totalDiffs = added.length + removed.length + replaced.length + stateDiffs.length;
  const countsEqual = sameCounts(a.idCounts, b.idCounts);

  let classification = 'identical';
  if (upstreamInputChanged && totalDiffs > 0) {
    classification = 'upstream_input_diff';
  } else if (totalDiffs === 0 && timestampChanged) {
    classification = 'timestamp_only';
  } else if (totalDiffs > 0 && stateDiffs.length === totalDiffs) {
    classification = 'state_diff';
  } else if (totalDiffs > 0 && countsEqual && stateDiffs.length === 0) {
    classification = 'same_count_swap';
  } else if (upstreamInputChanged) {
    classification = 'upstream_input_diff';
  } else if (totalDiffs > 0) {
    classification = 'content_diff';
  }

  return {
    classification,
    identical: totalDiffs === 0 && !upstreamInputChanged,
    upstreamInputChanged,
    timestampChanged,
    countsEqual,
    beforeDigest: computeCanonicalBlockDigest(beforeBlocks),
    afterDigest: computeCanonicalBlockDigest(afterBlocks),
    totals: {
      added: added.length,
      removed: removed.length,
      replaced: replaced.length,
      stateDiffs: stateDiffs.length,
      totalDiffs,
    },
    samples: {
      added: added.slice(0, 32),
      removed: removed.slice(0, 32),
      replaced: replaced.slice(0, 32),
      stateDiffs: stateDiffs.slice(0, 32),
    },
  };
}

/**
 * Strip machine-local user directories and usernames from persisted manifest strings.
 */
export function sanitizePathString(value) {
  if (typeof value !== 'string') return value;
  return value
    .replace(/\/Users\/[^/\\\s"']+/g, '<HOME>')
    .replace(/\/home\/[^/\\\s"']+/g, '<HOME>')
    .replace(/[A-Za-z]:\\Users\\[^\\/\s"']+/g, '<HOME>')
    .replace(/\/var\/folders\/[^/\\\s"']+\/[^/\\\s"']+\/T/g, '<TMP>');
}

export function sanitizeManifest(input) {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') return sanitizePathString(input);
  if (Array.isArray(input)) return input.map((v) => sanitizeManifest(v));
  if (typeof input === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(input)) {
      if (k === 'finalArtifactPath' || k === 'finalOutputDir' || k === 'bin' || k === 'filePath') {
        out[k] = typeof v === 'string' ? sanitizePathString(v) : v;
      } else {
        out[k] = sanitizeManifest(v);
      }
    }
    return out;
  }
  return input;
}
