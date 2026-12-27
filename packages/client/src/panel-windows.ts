import { isTauri, invoke } from '@tauri-apps/api/core';

export type Bounds = { x: number; y: number; width: number; height: number };
export const nativePanels = isTauri;
export const fitNativePanel = (label: string, restore: Bounds | null) =>
  invoke<Bounds>('workspace_panel_bounds', { label, restore });
