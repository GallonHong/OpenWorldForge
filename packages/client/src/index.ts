import { getCurrentWindow } from '@tauri-apps/api/window';
import { invoke, isTauri } from '@tauri-apps/api/core';
import fixture from '../../../contracts/bootstrap.example.json';
export * from './voxels';
export * from './world-plan';
export * from './selection-mask';
export * from './block-catalog';
export * from './materials';
export * from './terrain';
export { countMaterials, materialsCsv } from './archivox/material-counts';
export * from './assets';
export * from './library';
export * from './resources/pack';
export type * from './resources/types';
export { createResolver } from './resources/resolver';

export interface Bootstrap {
  protocolVersion: 1;
  engineVersion: string;
  pageEdge: 16;
}
export type Connection = { source: 'desktop' | 'fixture'; info: Bootstrap };

// Keep runtime checks compatible with the desktop CSP (no dynamic code generation).
export function parseBootstrap(value: unknown): Bootstrap {
  if (
    value &&
    typeof value === 'object' &&
    Object.keys(value).length === 3 &&
    'protocolVersion' in value &&
    value.protocolVersion === 1 &&
    'engineVersion' in value &&
    typeof value.engineVersion === 'string' &&
    /^\d+\.\d+\.\d+$/.test(value.engineVersion) &&
    'pageEdge' in value &&
    value.pageEdge === 16
  ) {
    return {
      protocolVersion: value.protocolVersion,
      engineVersion: value.engineVersion,
      pageEdge: value.pageEdge,
    };
  }
  throw new Error('启动响应与协议 v1 不匹配');
}

export async function connect(): Promise<Connection> {
  if (!isTauri()) return { source: 'fixture', info: parseBootstrap(fixture) };
  // A desktop IPC error must remain visible. Never substitute sample data on failure.
  return { source: 'desktop', info: parseBootstrap(await invoke('bootstrap')) };
}

export function guardDesktopClose(canClose: () => boolean | Promise<boolean>) {
  let closing = false;
  return getCurrentWindow().onCloseRequested(async (event) => {
    if (closing) {
      event.preventDefault();
      return;
    }
    closing = true;
    try {
      if (!(await canClose())) event.preventDefault();
    } catch {
      event.preventDefault();
    } finally {
      closing = false;
    }
  });
}
export async function exportSchematic(token: number, info: import('./blueprints').BlueprintInfo) {
  return (await import('./blueprints')).exportSchematic(token, info);
}

export { stateParts } from './archivox/exchange-common';
