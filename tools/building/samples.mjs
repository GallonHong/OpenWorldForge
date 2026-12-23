// Three offline replayable P1-15 building samples:
// 1. shop-window-01 (EXACT match with .agents/contracts/P1-15.md)
// 2. two-story-shop-01 (negative coords crossing X=-16 page boundary, locked ground Y=64)
// 3. corner-shop-01 (dual frontage corner shop with overlap repair convergence)

export const SHOP_WINDOW_CONTRACT_CANDIDATE = Object.freeze({
  schema: 1,
  requestId: 'shop-window-01',
  baseRevision: 0,
  selection: Object.freeze({ min: Object.freeze([-17, 64, 0]), max: Object.freeze([-15, 66, 2]) }),
  operations: Object.freeze([
    Object.freeze({
      min: Object.freeze([-16, 65, 1]),
      max: Object.freeze([-16, 65, 1]),
      block: Object.freeze({ id: 'minecraft:glass' }),
    }),
  ]),
});

export const BUILDING_SAMPLES = Object.freeze({
  'shop-window-01': Object.freeze({
    id: 'shop-window-01',
    title: '单窗改建（契约共用样本）',
    description: '将选区中心一格石头替换为玻璃，底层 Y=64 保持锁定保护',
    baseRevision: 0,
    selection: { min: [-17, 64, 0], max: [-15, 66, 2] },
    protectedZones: [{ min: [-17, 64, 0], max: [-15, 64, 2] }],
    intent: 'replace_cell',
    target: [-16, 65, 1],
    block: { id: 'minecraft:glass' },
    expected: {
      changed: 1,
      previewRevision: 0,
      commitRevision: 1,
      undoRevision: 2,
    },
  }),
  'two-story-shop-01': Object.freeze({
    id: 'two-story-shop-01',
    title: '双层商铺二层局部返工（跨 X=-16 页边界）',
    description: '负坐标 X=-17..-13 跨页双层商铺，保留底层 Y=64 与门洞，仅重做二层临街立面与窗户',
    baseRevision: 0,
    selection: { min: [-17, 64, 0], max: [-13, 67, 4] },
    protectedZones: [{ min: [-17, 64, 0], max: [-13, 64, 4] }],
    intent: 'two_story_shop',
    materials: {
      wall: { id: 'minecraft:stone_bricks' },
      window: { id: 'minecraft:glass' },
    },
    autoRepairOverlaps: true,
    expected: {
      crossesNegativePageBoundary: true,
      groundFloorUntouched: true,
    },
  }),
  'corner-shop-01': Object.freeze({
    id: 'corner-shop-01',
    title: '拐角双临街铺（重叠冲突受限返工）',
    description: '保留转角石柱与底层 Y=64，演示南/西双立面与窗户重叠后经受限重试收敛',
    baseRevision: 0,
    selection: { min: [-18, 64, -2], max: [-14, 66, 2] },
    protectedZones: [{ min: [-18, 64, -2], max: [-14, 64, 2] }],
    intent: 'corner_shop',
    materials: {
      wall: { id: 'minecraft:oak_planks' },
      pillar: { id: 'minecraft:stone_bricks' },
      window: { id: 'minecraft:glass' },
    },
    autoRepairOverlaps: true,
    expected: {
      crossesNegativePageBoundary: true,
      retriesConverge: true,
    },
  }),
});
