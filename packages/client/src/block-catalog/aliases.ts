// Built-in offline Chinese/English display aliases (no game textures or lang files bundled).
import type { CatalogBlockEntry, PropertyMap } from './types';

export interface BlockAliasInfo {
  readonly zh: string;
  readonly en: string;
  readonly category: CatalogBlockEntry['category'];
  readonly keywords?: readonly string[];
}

export const BLOCK_ALIASES: Readonly<Record<string, BlockAliasInfo>> = Object.freeze({
  spruce_planks: {
    zh: '云杉木板',
    en: 'Spruce Planks',
    category: 'wood',
    keywords: ['云杉', '木板', 'spruce', 'planks'],
  },
  deepslate_bricks: {
    zh: '深板岩砖',
    en: 'Deepslate Bricks',
    category: 'stone',
    keywords: ['深板岩', '砖', 'deepslate', 'bricks'],
  },
  blue_wool: {
    zh: '蓝色羊毛',
    en: 'Blue Wool',
    category: 'wool',
    keywords: ['蓝色', '羊毛', 'blue', 'wool'],
  },
  oak_stairs: {
    zh: '橡木楼梯',
    en: 'Oak Stairs',
    category: 'wood',
    keywords: ['橡木', '楼梯', 'oak', 'stairs'],
  },
  stone_bricks: {
    zh: '石砖',
    en: 'Stone Bricks',
    category: 'stone',
    keywords: ['石砖', 'stone', 'bricks'],
  },
  oak_planks: {
    zh: '橡木木板',
    en: 'Oak Planks',
    category: 'wood',
    keywords: ['橡木', '木板', 'oak', 'planks'],
  },
  glass_pane: {
    zh: '玻璃板',
    en: 'Glass Pane',
    category: 'decor',
    keywords: ['玻璃', '窗', 'glass', 'pane'],
  },
  grass_block: {
    zh: '草方块',
    en: 'Grass Block',
    category: 'nature',
    keywords: ['草', '草方块', 'grass'],
  },
  dirt: {
    zh: '泥土',
    en: 'Dirt',
    category: 'nature',
    keywords: ['泥土', 'dirt'],
  },
  stone: {
    zh: '石头',
    en: 'Stone',
    category: 'stone',
    keywords: ['石头', 'stone'],
  },
  chest: {
    zh: '箱子',
    en: 'Chest',
    category: 'decor',
    keywords: ['箱子', '容器', 'chest'],
  },
  lantern: {
    zh: '灯笼',
    en: 'Lantern',
    category: 'decor',
    keywords: ['灯', '灯笼', 'lantern'],
  },
});

export function inferCategory(bareId: string): CatalogBlockEntry['category'] {
  if (bareId.includes('wool')) return 'wool';
  if (bareId.includes('planks') || bareId.includes('log') || bareId.includes('wood')) return 'wood';
  if (bareId.includes('redstone') || bareId.includes('repeater') || bareId.includes('observer'))
    return 'redstone';
  if (bareId.includes('stone') || bareId.includes('brick') || bareId.includes('deepslate'))
    return 'stone';
  if (bareId.includes('leaves') || bareId.includes('grass') || bareId.includes('dirt'))
    return 'nature';
  if (bareId.includes('glass') || bareId.includes('lantern') || bareId.includes('chest'))
    return 'decor';
  return 'building';
}

export function humanizeEnName(bareId: string): string {
  return bareId
    .split('_')
    .map((part) => (part ? part[0]!.toUpperCase() + part.slice(1) : part))
    .join(' ');
}

// Display vocabulary only. Keys used to match a localized variant never become block identifiers.
const woods: Record<string, string> = {
  oak: '橡木',
  spruce: '云杉',
  birch: '白桦',
  jungle: '丛林',
  acacia: '金合欢',
  dark_oak: '深色橡木',
  mangrove: '红树',
  cherry: '樱花',
  bamboo: '竹',
  bamboo_mosaic: '竹马赛克',
  crimson: '绯红',
  warped: '诡异',
};
const colors: Record<string, string> = {
  white: '白色',
  orange: '橙色',
  magenta: '品红色',
  light_blue: '淡蓝色',
  yellow: '黄色',
  lime: '黄绿色',
  pink: '粉红色',
  gray: '灰色',
  light_gray: '淡灰色',
  silver: '淡灰色',
  cyan: '青色',
  purple: '紫色',
  blue: '蓝色',
  brown: '棕色',
  green: '绿色',
  red: '红色',
  black: '黑色',
};
const dyed: Record<string, string> = {
  wool: '羊毛',
  concrete: '混凝土',
  concrete_powder: '混凝土粉末',
  terracotta: '陶瓦',
  glazed_terracotta: '带釉陶瓦',
  stained_glass: '染色玻璃',
  stained_glass_pane: '染色玻璃板',
  carpet: '地毯',
};
const stones: Record<string, string> = {
  stone: '石头',
  normal_stone: '石头',
  smooth_stone: '平滑石头',
  cobblestone: '圆石',
  mossy_cobblestone: '苔石',
  granite: '花岗岩',
  andesite: '安山岩',
  diorite: '闪长岩',
  sandstone: '砂岩',
  red_sandstone: '红砂岩',
  cut_sandstone: '切制砂岩',
  cut_red_sandstone: '切制红砂岩',
  brick: '红砖',
  stone_brick: '石砖',
  stonebrick: '石砖',
  deepslate: '深板岩',
  deepslate_tile: '深板岩瓦',
  deepslate_brick: '深板岩砖',
  cobbled_deepslate: '深板岩圆石',
  blackstone: '黑石',
  blackstone_brick: '黑石砖',
  nether_brick: '下界砖',
  red_nether_brick: '红色下界砖',
  quartz: '石英',
  prismarine: '海晶石',
  prismarine_rough: '海晶石',
  prismarine_brick: '海晶石砖',
  dark_prismarine: '暗海晶石',
  prismarine_dark: '暗海晶石',
  purpur: '紫珀',
  mud_brick: '泥砖',
  end_stone_brick: '末地石砖',
  end_brick: '末地石砖',
  wood: '木质',
  cut_copper: '切制铜',
};
function stoneLabel(id: string): string | undefined {
  const base = id
    .replace(/s$/, '')
    .replace(/_smooth$/, '')
    .replace(/^(polished|mossy|smooth|cracked|chiseled)_/, '');
  const name = stones[id] ?? stones[base];
  if (!name || stones[id]) return name;
  if (id.startsWith('polished_') || id.endsWith('_smooth')) return '磨制' + name;
  if (id.startsWith('mossy_')) return '苔' + name;
  if (id.startsWith('smooth_')) return '平滑' + name;
  if (id.startsWith('cracked_')) return '裂纹' + name;
  if (id.startsWith('chiseled_')) return '錾制' + name;
  return name;
}

const woodParts: Record<string, string> = {
  planks: '木板',
  log: '原木',
  wood: '木',
  leaves: '树叶',
  stem: '菌柄',
  hyphae: '菌核',
  fence: '栅栏',
  fence_gate: '栅栏门',
  door: '门',
  trapdoor: '活板门',
  button: '按钮',
  pressure_plate: '压力板',
  sign: '告示牌',
  hanging_sign: '悬挂式告示牌',
  sapling: '树苗',
  stairs: '楼梯',
  slab: '台阶',
  double_slab: '双层台阶',
};
const basic: Record<string, string> = {
  planks: '木板',
  wooden_slab: '木台阶',
  double_wooden_slab: '双层木台阶',
  glass: '玻璃',
  tinted_glass: '遮光玻璃',
  stained_hardened_clay: '染色陶瓦',
  hardened_clay: '陶瓦',
  bricks: '红砖块',
  quartz_block: '石英块',
  bamboo_block: '竹块',
};
export function aliasFor(id: string): BlockAliasInfo | undefined {
  if (BLOCK_ALIASES[id]) return BLOCK_ALIASES[id];
  const make = (
    zh: string,
    category: BlockAliasInfo['category'],
    keywords?: string[],
  ): BlockAliasInfo => ({ zh, en: humanizeEnName(id), category, keywords });
  if (basic[id] || dyed[id]) return make(basic[id] ?? dyed[id]!, inferCategory(id));
  for (const [part, label] of Object.entries(dyed)) {
    if (!id.endsWith('_' + part)) continue;
    const color = colors[id.slice(0, -part.length - 1)];
    if (color)
      return make(color + label, part === 'wool' ? 'wool' : inferCategory(part), [
        color + label.replace('染色', ''),
      ]);
  }
  const stripped = id.startsWith('stripped_');
  const body = id.replace(/^stripped_/, '');
  for (const [wood, label] of Object.entries(woods)) {
    if (!body.startsWith(wood + '_')) continue;
    const part = woodParts[body.slice(wood.length + 1)];
    if (part) return make((stripped ? '去皮' : '') + label + part, 'wood', [label + '木' + part]);
  }
  const suffix = id.match(/_(double_slab|slab|stairs|wall)$/)?.[1];
  const material = stoneLabel(suffix ? id.slice(0, -suffix.length - 1) : id);
  if (material)
    return make(
      material +
        (suffix === 'stairs'
          ? '楼梯'
          : suffix === 'wall'
            ? '墙'
            : suffix === 'double_slab'
              ? '双层台阶'
              : suffix
                ? '台阶'
                : ''),
      'stone',
    );
  if (/^(double_)?stone_block_slab\d?$/.test(id))
    return make(id.startsWith('double') ? '双层石台阶' : '石台阶', 'stone');
}

export function nativeVariants(
  id: string,
  rows: readonly PropertyMap[],
): CatalogBlockEntry['variants'] {
  const key = Object.keys(rows[0]!).find(
    (k) =>
      ['wood_type', 'stone_type', 'stone_brick_type', 'color'].includes(k) ||
      k.startsWith('stone_slab_type'),
  );
  if (!key) return;
  const variants = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (id.includes('_slab') && row.top_slot_bit === true) continue;
    const value = String(row[key]);
    if (seen.has(value)) continue;
    seen.add(value);
    let term = value;
    if (key === 'wood_type')
      term +=
        '_' + (id === 'wooden_slab' ? 'slab' : id === 'double_wooden_slab' ? 'double_slab' : id);
    if (key === 'color')
      term =
        (value === 'silver' ? 'light_gray' : value) +
        '_' +
        (id === 'stained_hardened_clay' ? 'terracotta' : id);
    if (key === 'stone_brick_type')
      term = (value === 'default' ? '' : value + '_') + 'stone_bricks';
    if (key.startsWith('stone_slab_type'))
      term += id.startsWith('double') ? '_double_slab' : '_slab';
    const alias = aliasFor(term);
    if (!alias) continue;
    const terms = [
      term,
      'minecraft:' + term,
      alias.zh,
      alias.en.toLowerCase(),
      ...(alias.keywords ?? []),
    ];
    variants.push({ terms, label: alias.zh, row, key });
  }
  return variants;
}
