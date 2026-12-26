import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
  loadMaterials,
  materialProbe,
  materialSample,
  isMaterial,
  canonicalIdentityKey,
  displayName,
  recordForEntry,
  type CatalogAccess,
  type MaterialSelectionRecord,
  type EditStatus,
  type XYZ,
  type PackSource,
  type ProjectHotbarState,
} from '@owf/client';
import { BlockCatalogWorkbench } from './block-catalog';
import { Dialog } from '@owf/ui';

type RecordState = MaterialSelectionRecord;
type Preferences = Pick<ProjectHotbarState, 'favorites' | 'recent'>;
const key = 'owf.materials.v1.';
function readPrefs(platform: string): Preferences {
  try {
    const raw = localStorage.getItem(key + platform);
    if (raw && raw.length <= 150000) {
      const data = JSON.parse(raw) as Preferences;
      if (Array.isArray(data.favorites) && Array.isArray(data.recent))
        return {
          favorites: data.favorites
            .filter((v: unknown) => typeof v === 'string' && v.length <= 256)
            .slice(0, 1100),
          recent: data.recent
            .filter((m: unknown) => isMaterial(m) && m.platform === platform)
            .slice(0, 12),
        };
    }
  } catch {
    /* A disabled or corrupt local profile must not block the catalog. */
  }
  return { favorites: [], recent: [] };
}
export function useMaterials(
  edit: EditStatus | undefined,
  session: number,
  notify: (s: string) => void,
) {
  const [access, setAccess] = useState<CatalogAccess>();
  const [failure, fail] = useState('');
  const [current, setCurrent] = useState<RecordState | null>(null);
  const [preset, setPreset] = useState(0);
  const [prefs, setPrefs] = useState<Preferences>({ favorites: [], recent: [] });
  const [retry, setRetry] = useState(0);
  const token = edit?.token;
  const generation = useRef(0);
  const alive = !!edit;
  useEffect(() => {
    setCurrent(null);
    setPreset(0);
    setAccess(undefined);
    fail('');
    generation.current++;
  }, [session]);
  useEffect(() => {
    if (!alive || token === undefined || edit?.pending || access) return;
    let valid = true;
    loadMaterials(token).then(
      (result) => {
        if (!valid) return;
        setAccess(result);
        setPrefs(readPrefs(result.platform));
        fail('');
      },
      (err) => {
        if (valid) fail(String(err));
      },
    );
    return () => {
      valid = false;
    };
  }, [alive, token, access, retry, edit?.pending]);
  const probe = useCallback(
    (m: RecordState) =>
      token === undefined ? Promise.reject(Error('请先打开工程')) : materialProbe(token, m),
    [token],
  );
  const store = (value: Preferences) => {
    setPrefs(value);
    if (access)
      try {
        localStorage.setItem(key + access.platform, JSON.stringify(value));
      } catch {
        notify('本机存储不可用，收藏和最近使用仅保留到本次关闭');
      }
  };
  function choose(m: RecordState) {
    generation.current++;
    setCurrent(m);
    fail('');
    const id = canonicalIdentityKey(m);
    store({
      ...prefs,
      recent: [m, ...prefs.recent.filter((r) => canonicalIdentityKey(r) !== id)].slice(0, 12),
    });
  }
  function favorite(id: string) {
    const favorites = new Set(prefs.favorites);
    if (favorites.has(id)) favorites.delete(id);
    else favorites.add(id);
    store({ ...prefs, favorites: [...favorites] });
  }
  async function sample(at: XYZ) {
    if (token === undefined) return;
    const id = ++generation.current;
    try {
      const m = await materialSample(token, at);
      if (id !== generation.current) return;
      choose(m);
      notify('已吸取 ' + m.id);
    } catch (e) {
      if (id === generation.current) notify(String(e));
    }
  }
  function selectQuick(value: string) {
    if (value.startsWith('minecraft:') && access) {
      const entry = access.catalog.byPlatformId[access.platform].get(value);
      if (entry && access.capabilities.get(value)?.canPlace) choose(recordForEntry(entry));
    } else {
      setCurrent(null);
      setPreset(Number(value));
      generation.current++;
    }
  }
  const quick = useMemo(
    () =>
      access?.catalog[access.platform].filter((e) => access.capabilities.get(e.id)?.canPlace) ?? [],
    [access],
  );
  const label =
    current && access ? access.catalog.byPlatformId[access.platform].get(current.id) : undefined;
  const name = current && label ? displayName(label, current.properties) : current?.id;
  const hotbar: ProjectHotbarState = {
    projectId: String(session),
    slots: edit?.hotbar ?? Array(9).fill(null),
    ...prefs,
  };
  return {
    current,
    access,
    probe,
    name,
    quick,
    selectQuick,
    preset,
    sample,
    choose,
    hotbar,
    favorite,
    failure,
    reload() {
      fail('');
      setRetry((n) => n + 1);
    },
  };
}
export type MaterialTools = ReturnType<typeof useMaterials>;
export function MaterialWindow({
  tools,
  packs,
  busy,
  error,
  close,
  assign,
}: {
  tools: MaterialTools;
  packs: readonly PackSource[];
  busy: boolean;
  error: string;
  close: () => void;
  assign: (index: number, record: RecordState | null) => void;
}) {
  const { access, hotbar, current, probe, choose, favorite, failure } = tools;
  return (
    <Dialog title="方块库" onClose={close}>
      {access ? (
        <BlockCatalogWorkbench
          catalog={access.catalog}
          platform={access.platform}
          hotbar={hotbar}
          current={current}
          capabilities={access.capabilities}
          probe={probe}
          onUse={(m) => {
            choose(m);
            close();
          }}
          onAssignSlot={assign}
          onToggleFavorite={favorite}
          packs={packs}
          busy={busy}
          error={error}
        />
      ) : failure ? (
        <div role="alert">
          {failure}
          <button type="button" onClick={tools.reload}>
            重试
          </button>
        </div>
      ) : (
        <p>正在读取离线方块库…</p>
      )}
    </Dialog>
  );
}
