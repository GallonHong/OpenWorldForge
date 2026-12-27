import sample from '../../../contracts/world-joint-assets.example.json';
import type { CityAsset } from './city-plan';
import type { CityAssetMeta } from './city-asset-meta';
import type { ReplacementInput } from './city-replacement';

export const replacementCases = {
  single: '仅下门',
  double: '双门平接',
  split: '上街高两格',
  sealed: '上门封墙',
  mismatch: '街道错层',
  shared: '共用露台',
};
export type ReplacementCase = keyof typeof replacementCases;
// Explicit synthetic section. It does not read terrain, replace a live asset,
// add a door to a user's building or supply a planner approval.
export function replacementExample(kind: ReplacementCase = 'split'): ReplacementInput {
  const asset = structuredClone(sample.asset) as CityAsset;
  const meta = structuredClone(sample.meta) as CityAssetMeta;
  const top = kind === 'mismatch' ? 76 : kind === 'double' ? 72 : 74;
  if (kind === 'single') meta.entrances.splice(1);
  if (kind === 'sealed') {
    asset.id = meta.assetId = 'slope-market-sealed';
    asset.name = '鱼市上门封墙样板';
    asset.blocks.push([1, 9, 10, 0], [1, 10, 10, 0]);
    asset.digest = meta.digest = 'market-walled-v1';
  }
  return {
    asset,
    meta,
    instance: {
      id: 'market',
      level: 'L2',
      origin: [-1, 64, -5],
      rotation: 0,
      version: 1,
      bounds: [
        [-1, 64, -5],
        [1, 74, 5],
      ],
      blocks: asset.blocks
        .filter(([, y]) => y <= 8)
        .map(([x, y, z]) => [x - 1, y + 64, z - 5, 'minecraft:stone']),
    },
    connections: [
      { entranceId: 'lower', streetId: 'lower-street', at: [0, 64, -8], purpose: 'customer' },
      { entranceId: 'upper', streetId: 'upper-street', at: [0, top, 8], purpose: 'public' },
    ],
    outside: [
      { at: [0, 64, -6], clearance: 5 },
      { at: [0, 64, -7], clearance: 5 },
      { at: [0, 64, -8], clearance: 5 },
      { at: [0, 72, 6], clearance: 6 },
      { at: [0, 72, 7], clearance: 6 },
      { at: [0, top, 8], clearance: 5 },
    ],
    ...(kind === 'shared'
      ? {
          dependencies: [
            { id: 'terrace', version: 2, digest: 'terrace-v2', owners: ['market', 'tavern'] },
          ],
        }
      : {}),
  };
}
