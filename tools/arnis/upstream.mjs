// Pinned upstream metadata and Tower Bridge reference specification.
// Pure data module (Node 24 stdlib only, no network calls).

export const ARNIS_UPSTREAM = Object.freeze({
  repo: 'https://github.com/louis-e/arnis',
  commit: '00ca325cf42482c992eb1d1af2af701b695987d3',
  version: '3.6.0',
  license: 'Apache-2.0',
  noticeRequired: true,
  auditedFiles: [
    'Cargo.toml',
    'LICENSE',
    'NOTICE',
    'src/args.rs',
    'src/output_args.rs',
    'src/osm_parser.rs',
    'src/projection/mod.rs',
    'src/data_processing.rs',
    'src/retrieve_data.rs',
    'src/data_plan.rs',
    'src/landmarks.rs',
    'src/models_3d/three_dmr/placement.rs',
    'src/models_3d/voxelize.rs',
    'src/element_processing/bridge_towers.rs',
    'src/world_editor/bedrock.rs',
  ],
  notes: [
    'CLI --bbox 顺序为 min_lat,min_lng,max_lat,max_lng，不同于 GeoJSON [lon, lat]。',
    '使用 --offline（或 ARNIS_OFFLINE）阻止联网；离线样本建议配合 --mode geo-only 与 --no-3d。',
    'src/landmarks.rs 与 src/models_3d/three_dmr/placement.rs 未内置伦敦塔桥手工体素模型；3DMR 122 需外部获取。',
    'Bedrock .mcworld 子区块线性序为 x*256 + z*16 + y；OWF 页内序为 x + 16*z + 256*y。',
  ],
});

export const TOWER_BRIDGE_MODEL_REF = Object.freeze({
  repo: 'https://github.com/ysimonx/3dmr-landmarks',
  commit: '3ac553079f0c3dfa5572566e074b687f7ef81c4e',
  path: 'world/tbr_modele.py',
  role: 'orientation_elevation_material_reference_only',
  note: '仅作朝向、高程与材质对照；历史配色、室内与开桥另行规划，不复制脚本或模型资产。',
});

export const TOWER_BRIDGE_SPEC = Object.freeze({
  id: 'tower-bridge',
  name: '伦敦塔桥（Tower Bridge）',
  osmWayId: 378541210,
  pierWayIds: Object.freeze({
    south: 367652791,
    north: 367652787,
  }),
  wikidata: 'Q83125',
  threeDmrId: 122,
  center: Object.freeze({
    lat: 51.5055426,
    lon: -0.0753419,
  }),
  smallBbox: Object.freeze({
    minLat: 51.50435,
    minLng: -0.07725,
    maxLat: 51.50675,
    maxLng: -0.07345,
    label: '1 格/米小样本（约 267×263 m）',
  }),
  eval445Bbox: Object.freeze({
    minLat: 51.50352,
    minLng: -0.07855,
    maxLat: 51.50756,
    maxLng: -0.07213,
    label: 'Windows 实测 445×450 m 范围（覆盖双桥头）',
  }),
  eval768Bbox: Object.freeze({
    minLat: 51.50209,
    minLng: -0.08088,
    maxLat: 51.509,
    maxLng: -0.0698,
    label: '768×768 m 评估范围',
  }),
  referenceGeometry: Object.freeze({
    axisDegrees: 22.65,
    piersM: Object.freeze({ bottom: -4.0, top: 9.0 }),
    towersM: Object.freeze({ base: 8.8, cornice: 47.0, spireTip: 65.0 }),
    deckM: Object.freeze({ bottom: 8.6, top: 9.6 }),
    highWalkwaysM: Object.freeze({ bottom: 42.0, top: 46.0 }),
    suspensionM: Object.freeze({ towerAnchor: 44.0, shoreTowerTop: 22.0, sagBottom: 14.0 }),
    materials: Object.freeze({
      masonry: 'Cornish granite / Portland stone（对应浅灰石材/圆石系对照）',
      steel: 'Blue and white painted steel（1977 涂装对照）',
    }),
  }),
  components: Object.freeze([
    'twin_piers',
    'abutment_towers',
    'roadway_deck',
    'high_walkways',
    'under_bridge_clearance',
  ]),
});

/**
 * Evaluate Tower Bridge landmark fidelity honestly.
 * Never claim landmark restoration when 3DMR 122 is missing or skipped.
 */
export function assessTowerBridge({
  use3d,
  hasModel122,
  placementLog = '',
  verifiedComponents = {},
} = {}) {
  // Pinned Arnis can select its own drawing instead of the OSM-linked 3DMR model.
  const entry = /^\s*Placed Tower Bridge \(([1-9]\d*) blocks\) from its building entry:/m.exec(
    placementLog,
  );
  const dmr = /^\s*3DMR 122 — "Tower Bridge" by .+ \(license .+\)\s*$/m.test(placementLog);
  const source =
    use3d === false
      ? null
      : entry
        ? 'arnis_building_entry'
        : dmr || hasModel122 === true
          ? '3dmr_122'
          : null;
  const modelStatus =
    use3d === false
      ? 'skipped_no_3d_flag'
      : source !== null
        ? 'present'
        : hasModel122 === false
          ? 'skipped_missing_3dmr_122'
          : 'unverified';
  const landmarkRestored =
    modelStatus === 'present' &&
    TOWER_BRIDGE_SPEC.components.every((key) => verifiedComponents[key] === 'verified');
  const items = TOWER_BRIDGE_SPEC.components.map((key) => {
    const provided = verifiedComponents[key];
    return {
      component: key,
      status:
        provided ??
        (modelStatus.startsWith('skipped_')
          ? 'not_restored_generic_osm_only'
          : 'pending_verification'),
    };
  });
  return {
    spec: TOWER_BRIDGE_SPEC,
    modelRef: TOWER_BRIDGE_MODEL_REF,
    modelId: TOWER_BRIDGE_SPEC.threeDmrId,
    placementSource: source,
    entryBlocks: source === 'arnis_building_entry' ? Number(entry[1]) : null,
    modelStatus,
    landmarkRestored,
    warning: landmarkRestored
      ? null
      : modelStatus === 'present'
        ? '已有专用模型证据，桥体分项仍需存档回读。'
        : modelStatus === 'unverified'
          ? '暂无专用模型的放置证据。'
          : '未确认专用模型，不能据此确认塔桥已还原。',
    components: items,
  };
}
