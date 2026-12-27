import {
  openEditorWindow,
  type EditStatus,
  type VoxelPreview,
  type PackSource,
  type WorldProjectStatus,
} from '@owf/client';
import type { CameraFrame, createViewport } from '@owf/viewport';
import type {
  BrowserView,
  DesktopWorld,
} from '../../../../packages/client/src/world-browser/desktop';
import type { MapEntry } from './WorldBrowserWorkbench';
import type { ExtractionBox } from '../../../../packages/client/src/world-browser/extraction';
import { brushState, slot } from '../../../../packages/client/src/extraction';
import { fromObservation, inside } from '../extraction/selection-frame';
import { column, movedPose } from './scene-navigation';
import { digest } from '../../../../packages/client/src/world-browser/source';

export type WorldMode = 'map' | '3d' | 'open';
export type LiveWindow = { session: DesktopWorld; view: BrowserView };
export type LiveWorldHost = {
  canvas?: HTMLCanvasElement | null;
  intent: 'open' | 'attach' | 'sync' | 'library';
  viewer: ReturnType<typeof createViewport> | null;
  edit?: EditStatus;
  packs: readonly PackSource[];
  blocked: boolean;
  autoLod: boolean;
  setAutoLod: (next: boolean) => void;
  startFiles?: File[];
  navigation: { current?: (frame: CameraFrame) => void };
  locate: { current?: (at: [number, number, number], retry: () => void) => void };
  showMap: { current?: () => void };
  pinned: boolean;
  cut: boolean;
  beforeReplace: () => Promise<boolean>;
  travel: boolean;
  install: (
    next: LiveWindow,
    preview: VoxelPreview,
    entry: MapEntry | undefined,
    continueView: boolean,
    fork?: boolean,
  ) => void;
  changeMode: (mode: WorldMode, title?: string, readonly?: boolean) => void;
  setLoading: (loading: boolean) => void;
};

export function windowIdentity(session: DesktopWorld): WorldProjectStatus['source'] {
  const { descriptor, dataVersion } = session.source;
  return {
    sourceId: descriptor.sourceId,
    name: descriptor.displayName,
    bedrock: descriptor.platform !== 'java',
    dataVersion: dataVersion ?? 0,
  };
}

export async function editWindow(prior: EditStatus | undefined, next: LiveWindow) {
  const { session, view } = next;
  const source = windowIdentity(session);
  const [x, z] = view.center;
  const resume = prior?.worldProject?.source.sourceId === source.sourceId;
  return openEditorWindow({
    token: prior?.token,
    windowKey: session.editorKey(view),
    source,
    center: [Math.floor(x / 16), Math.floor(z / 16)],
    resume,
  });
}

export async function restoreWindow(edit: EditStatus, center: [number, number]) {
  if (!edit.worldProject) throw Error('请先打开存档工程');
  return openEditorWindow({
    token: edit.token,
    center,
    source: edit.worldProject.source,
    resume: true,
  });
}

export function frameEntry(
  viewer: NonNullable<LiveWorldHost['viewer']>,
  view: BrowserView,
  entry?: MapEntry,
) {
  const [x, z] = view.center;
  const { top } = column(view, [x, z]);
  const { origin } = viewer.worldFrame();
  const at: [number, number, number] = [x + 0.5, (top ?? origin[1]) + 1, z + 0.5];
  if (entry) {
    viewer.alignMap([entry.x, at[1], entry.z], entry.scale, entry.u, entry.v);
    return 'top';
  }
  viewer.setView('perspective');
  const pose = viewer.capture();
  const next = movedPose(pose, at.map((n, i) => n - origin[i]! - pose.target[i]!) as typeof at);
  const [a, b, c] = next.target;
  next.position = [a + 13, b + 17, c + 18];
  viewer.restore(next);
  return 'perspective';
}

// The browser supplies original entity bytes and an explicit unknown mask.
// Overlay only positions edited by the native session on that verified source.
export async function readLiveSelection(
  live: LiveWindow,
  project: WorldProjectStatus,
  bounds: ExtractionBox,
  signal: AbortSignal,
) {
  const { session, view } = live;
  if (session.source.descriptor.sourceId !== project.source.sourceId)
    throw Error('工程与存档版本不一致，请重新关联原存档');
  const raw = await session.observe(
    view,
    { bounds, subtract: [], mode: 'lossless', geometry: true },
    signal,
  );
  signal.throwIfAborted();
  const observed = fromObservation(
    { ...raw, geometry: true },
    session.source.descriptor,
    project.source.sourceId,
    session.source.dataVersion,
  );
  const affected = project.overrides.filter(([p]) => inside(p, bounds));
  if (affected.length) {
    const cells = new Map(observed.cells);
    const palettes = new Map(observed.palette.map((p, i) => [brushState(p), i]));
    const protectedSlots = new Set(
      [...(observed.entities ?? []), ...(observed.restricted ?? [])].map(([i]) => i),
    );
    for (const [point, state] of affected) {
      const index = slot(point, observed.size, observed.min);
      if (!cells.has(index) || protectedSlots.has(index))
        throw Error('选区内的已改方块无法与原存档核对，请重新读取');
      const brush = project.palette[state]!;
      const name = brushState(brush);
      let id = palettes.get(name);
      if (id === undefined) {
        id = observed.palette.push(brush) - 1;
        palettes.set(name, id);
      }
      cells.set(index, id);
    }
    observed.cells = [...cells];
  }
  observed.fingerprint = await digest(
    new TextEncoder().encode(
      JSON.stringify([
        project.source.sourceId,
        bounds,
        observed.palette,
        observed.cells,
        observed.holes,
        observed.entities,
      ]),
    ),
  );
  return observed;
}
