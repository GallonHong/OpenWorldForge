import type { FaceIndex } from '../types';

type Vec3 = readonly [number, number, number];

interface FaceBasis {
  readonly normal: Vec3;
  readonly right: Vec3;
  readonly down: Vec3;
}

/**
 * Canonical basis for each face in right-handed Y-up space (+X east, +Y up, +Z south).
 * Order matches FaceIndex: 0=west, 1=east, 2=down, 3=up, 4=north, 5=south.
 */
const FACE_BASES: readonly FaceBasis[] = [
  { normal: [-1, 0, 0], right: [0, 0, 1], down: [0, -1, 0] }, // west
  { normal: [1, 0, 0], right: [0, 0, -1], down: [0, -1, 0] }, // east
  { normal: [0, -1, 0], right: [1, 0, 0], down: [0, 0, -1] }, // down
  { normal: [0, 1, 0], right: [1, 0, 0], down: [0, 0, 1] }, // up
  { normal: [0, 0, -1], right: [-1, 0, 0], down: [0, -1, 0] }, // north
  { normal: [0, 0, 1], right: [1, 0, 0], down: [0, -1, 0] }, // south
];

function vecEq(a: Vec3, b: Vec3): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function negVec(v: Vec3): Vec3 {
  return [-v[0], -v[1], -v[2]];
}

function normalizeTurns(degrees: number): (0 | 1 | 2 | 3) | undefined {
  if (!Number.isFinite(degrees) || degrees % 90 !== 0) {
    return undefined;
  }
  const mod = ((Math.trunc(degrees / 90) % 4) + 4) % 4;
  return mod as 0 | 1 | 2 | 3;
}

/** Minecraft blockstate X rotation by +90 deg (up -> south, north -> up). */
function rotX90(v: Vec3): Vec3 {
  return [v[0], -v[2], v[1]];
}

/** Minecraft blockstate Y rotation by +90 deg (north -> east, east -> south). */
function rotY90(v: Vec3): Vec3 {
  return [-v[2], v[1], v[0]];
}

function applyAxisTurns(v: Vec3, turns: 0 | 1 | 2 | 3, step: (input: Vec3) => Vec3): Vec3 {
  let out = v;
  for (let i = 0; i < turns; i += 1) {
    out = step(out);
  }
  return out;
}

function faceFromNormal(normal: Vec3): FaceIndex {
  for (let i = 0; i < FACE_BASES.length; i += 1) {
    const basis = FACE_BASES[i];
    if (basis && vecEq(basis.normal, normal)) {
      return i as FaceIndex;
    }
  }
  return 0;
}

export interface RotatedFaceMapping {
  readonly targetFace: FaceIndex;
  readonly turns: 0 | 1 | 2 | 3;
}

/**
 * Maps a model face and its texture rotation through blockstate `x` then `y`
 * right-angle rotations, honoring `uvlock`.
 * Returns `undefined` if any angle is not a finite multiple of 90 degrees.
 */
export function applyBlockRotation(
  srcFace: FaceIndex,
  rotX: number,
  rotY: number,
  uvlock: boolean,
  uvRotation: number,
): RotatedFaceMapping | undefined {
  const xTurns = normalizeTurns(rotX);
  const yTurns = normalizeTurns(rotY);
  const uvTurns = normalizeTurns(uvRotation);
  if (xTurns === undefined || yTurns === undefined || uvTurns === undefined) {
    return undefined;
  }

  const src = FACE_BASES[srcFace];
  if (!src) {
    return undefined;
  }

  const rotNormal = applyAxisTurns(applyAxisTurns(src.normal, xTurns, rotX90), yTurns, rotY90);
  const targetFace = faceFromNormal(rotNormal);

  let modelTurns: 0 | 1 | 2 | 3 = 0;
  if (!uvlock) {
    const target = FACE_BASES[targetFace];
    if (target) {
      const rotRight = applyAxisTurns(applyAxisTurns(src.right, xTurns, rotX90), yTurns, rotY90);
      if (vecEq(rotRight, target.right)) {
        modelTurns = 0;
      } else if (vecEq(rotRight, target.down)) {
        modelTurns = 1;
      } else if (vecEq(rotRight, negVec(target.right))) {
        modelTurns = 2;
      } else if (vecEq(rotRight, negVec(target.down))) {
        modelTurns = 3;
      }
    }
  }

  const turns = ((modelTurns + uvTurns) % 4) as 0 | 1 | 2 | 3;
  return { targetFace, turns };
}
