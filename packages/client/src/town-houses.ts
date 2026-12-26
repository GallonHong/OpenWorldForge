import type { CityAsset } from './city-plan';

// Hand-authored local cross sections. The last row of each layer faces
// the street (+Z). Dots are openings; all other marks are full Java blocks.
const blocks: Record<string, string> = {
  A: 'stone_bricks',
  P: 'polished_andesite',
  K: 'polished_blackstone_bricks',
  H: 'dark_oak_planks',
  S: 'spruce_planks',
  O: 'oak_planks',
  B: 'birch_planks',
  W: 'smooth_quartz',
  M: 'smooth_sandstone',
  G: 'yellow_stained_glass',
  L: 'glowstone',
  D: 'dark_prismarine',
  T: 'bricks',
  R: 'red_terracotta',
  F: 'deepslate_tiles',
};

type House = { id: string; name: string; door: number; layers: string[][] };
const designs: House[] = [
  {
    id: 'owf-town-teahouse',
    name: '青瓦茶铺',
    door: 2,
    // Recessed counter and lanterns under a deep sea-green street canopy.
    layers: [
      ['AAAAA', 'AOOOA', 'AOOOA', 'AOOOA', 'PPAPP'],
      ['HSSSH', 'O...S', 'O...S', 'HS.SH', 'O....'],
      ['HWGWH', 'G...G', 'G...G', 'HG.GH', '.....'],
      ['HHHHH', 'H...H', 'H...H', 'HHHHH', 'L.B.L'],
      ['DWWWD', 'DH.HD', 'DH.HD', 'DWGWD', 'DDDDD'],
      ['.DDD.', '.DHD.', '.DHD.', '.DWD.', '.DDD.'],
      ['..D..', '..D..', '..D..', '..D..', '..D..'],
    ],
  },
  {
    id: 'owf-town-dyer',
    name: '赤陶染坊',
    door: 3,
    // Wide two-storey facade. The dye samples flank an off-centre door.
    // The long ridge runs parallel to the street, unlike the tea shop's.
    layers: [
      ['AAAAAA', 'AOOOOA', 'AOOOOA', 'AOOOOA', 'PPPAAP'],
      ['HSSSSH', 'S....S', 'S....S', 'HSS.SH', 'R....M'],
      ['HGGHWH', 'G....G', 'G....G', 'HGG.GH', '......'],
      ['HHHHHH', 'H....H', 'H....H', 'HHHHHH', '.RM.L.'],
      ['HOOOOH', 'HOOOOH', 'HOOOOH', 'HOOOOH', 'TTTTTT'],
      ['HMGMGH', 'G....G', 'M....M', 'HGGHLH', '......'],
      ['TTTTTT', 'TSSSST', 'TMMMMT', 'THHHHT', 'TTTTTT'],
      ['......', 'TTTTTT', 'TRRRRT', 'TTTTTT', '......'],
    ],
  },
  {
    id: 'owf-town-lodge',
    name: '石垣山居',
    door: 2,
    // Stone plinth, projecting upper gallery, dark gable and flue.
    layers: [
      ['AAAAA', 'APPPA', 'APOPA', 'APOPA', 'APOPA', 'AAPAA'],
      ['AAPAA', 'A...P', 'P...A', 'A...P', 'AP.PA', 'A...A'],
      ['HGGHA', 'G...A', 'M...G', 'G...M', 'HG.GH', 'H...H'],
      ['HHHHA', 'H...A', 'H...H', 'H...H', 'HHHHH', 'H.L.H'],
      ['HOOOA', 'HOOOA', 'HOOOH', 'HOOOH', 'HOOOH', 'HHHHH'],
      ['HWGWA', 'G...A', 'W...W', 'G...G', 'HGLGH', 'S...S'],
      ['KWWAK', 'FH.AF', 'FH.HF', 'FH.HF', 'FWGWF', 'KHHHK'],
      ['.FFA.', '.FHA.', '.FHF.', '.FHF.', '.FWF.', '.FKF.'],
      ['..F..', '..FK.', '..F..', '..F..', '..F..', '..F..'],
    ],
  },
];

export function isTownHouse(asset: Pick<CityAsset, 'id' | 'version' | 'digest'>): boolean {
  return (
    asset.version === 1 &&
    asset.digest === asset.id + '-v1' &&
    designs.some((d) => d.id === asset.id)
  );
}

export function townHouses(): CityAsset[] {
  return designs.map(({ id, name, door, layers }) => {
    const width = layers[0]![0]!.length,
      depth = layers[0]!.length;
    const palette: string[] = [];
    const cells: CityAsset['blocks'] = [];
    layers.forEach((rows, y) => {
      if (rows.length !== depth) throw Error(name + ' 深度不一致');
      rows.forEach((row, z) => {
        if (row.length !== width) throw Error(name + ' 宽度不一致');
        for (let x = 0; x < width; x++) {
          const key = row[x]!;
          if (key === '.') continue;
          if (!blocks[key]) throw Error(name + ' 未知方块');
          const state = 'minecraft:' + blocks[key];
          let slot = palette.indexOf(state);
          if (slot < 0) slot = palette.push(state) - 1;
          cells.push([x, y, z, slot]);
        }
      });
    });
    return {
      id,
      name,
      version: 1,
      digest: id + '-v1',
      size: [width, layers.length, depth],
      entrance: { local: [door, 0, depth - 1], face: '+Z' },
      palette,
      blocks: cells,
    };
  });
}
