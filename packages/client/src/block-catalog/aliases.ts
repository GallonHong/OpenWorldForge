// Built-in offline Chinese/English display aliases (no game textures or lang files bundled).
import type { CatalogBlockEntry } from './types';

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
    keywords: ['橡木', '楼梯', '台阶', 'oak', 'stairs'],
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
  if (bareId.includes('stone') || bareId.includes('brick') || bareId.includes('deepslate'))
    return 'stone';
  if (bareId.includes('leaves') || bareId.includes('grass') || bareId.includes('dirt'))
    return 'nature';
  if (bareId.includes('redstone') || bareId.includes('repeater') || bareId.includes('observer'))
    return 'redstone';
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
