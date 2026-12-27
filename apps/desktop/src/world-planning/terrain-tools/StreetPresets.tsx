import { useEffect, useState } from 'react';
import { Save, Import } from 'lucide-react';
import { Foldout, ToolButton, Property } from '@owf/ui';
import type { AssetLibraryStore, EditStatus } from '@owf/client';
import type {
  StreetRequest,
  DistrictRequest,
  StoreKind,
} from '../../../../../packages/client/src/district';
import {
  saveStreetPreset,
  loadStreetPreset,
  streetPresets,
  type StreetPreset,
} from '../../../../../packages/client/src/street-preset';

type Props = {
  focusGroups?: (ids: number[]) => void;
  library: AssetLibraryStore;
  edit: EditStatus;
  disabled: boolean;
  zoned?: boolean;
  draft: StreetRequest;
  names: Record<StoreKind, string>;
  load: (r: StreetRequest, preset: DistrictRequest['preset']) => void;
};
export function StreetPresets({
  library,
  edit,
  disabled,
  draft,
  names,
  load,
  focusGroups,
  zoned,
}: Props) {
  const [checked, setChecked] = useState<number[]>([]);
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [catalog, setCatalog] = useState<StreetPreset[]>(() => {
    try {
      return streetPresets();
    } catch {
      return [];
    }
  });
  const active = edit.district?.street;
  useEffect(() => {
    if (!focusGroups || !checked.length || draft.id !== active?.id) return;
    focusGroups(checked);
    return () => focusGroups([]);
  }, [checked, draft.id, active?.id, focusGroups]);
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await action();
    } catch (reason) {
      setError(String(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Foldout label="街道预设">
      {error && (
        <div className="terrain-error" role="alert">
          {error}
        </div>
      )}
      {status && (
        <p role="status" className="terrain-hint">
          {status}
        </p>
      )}
      {active && draft.id === active.id && !edit.pending && (
        <>
          <Property label="预设名称">
            <input
              aria-label="街道预设名称"
              className="terrain-input"
              maxLength={48}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Property>
          <p className="terrain-hint">
            保存已应用的街道。勾选的店铺会在本地素材库生成独立副本，未勾选的继续使用原版。
          </p>
          {active.shops
            .filter((s) => s.edited)
            .map((s) => (
              <label className="terrain-item-meta" key={s.group}>
                <input
                  type="checkbox"
                  checked={checked.includes(s.group)}
                  disabled={disabled || busy}
                  onChange={(e) =>
                    setChecked(
                      e.target.checked
                        ? [...checked, s.group]
                        : checked.filter((x) => x !== s.group),
                    )
                  }
                />
                收录手改 · {names[s.kind]} · 组 {s.group}
              </label>
            ))}
          <ToolButton
            icon={Save}
            label="保存街道预设"
            disabled={disabled || busy || !title.trim()}
            onClick={() =>
              void perform(async () => {
                const recipe = await saveStreetPreset(library, edit, title, new Set(checked));
                setCatalog(streetPresets());
                setTitle('');
                setChecked([]);
                setStatus('已保存「' + recipe.name + '」和 ' + checked.length + ' 份独立素材。');
              })
            }
          />
        </>
      )}
      {catalog.length > 0 && (
        <>
          <p className="terrain-hint">
            {zoned
              ? '载入街区预设时沿用保存的布局，在新轮廓内选路。'
              : '在当前路径上新建。要复用原街区布局，请先切到「圈街区」。'}
            已应用的街道会保留。
          </p>
          <ul className="terrain-list">
            {catalog.map((recipe) => (
              <li key={recipe.name} className="terrain-item">
                <div className="terrain-item-meta">
                  <strong>{recipe.name}</strong>
                  <span>
                    {recipe.layout === 'market'
                      ? '沿岸市场'
                      : recipe.layout === 'block'
                        ? '围合街区'
                        : '画路径'}{' '}
                    · {recipe.width} 格宽 · {recipe.shops.length} 家店
                  </span>
                </div>
                <p className="terrain-hint">
                  {recipe.shops
                    .map((s) => names[s.kind] + (s.source ? ' v' + s.source.version : ''))
                    .join(' · ')}
                </p>
                <ToolButton
                  icon={Import}
                  label="载入街道预设"
                  disabled={disabled || busy}
                  onClick={() =>
                    void perform(async () => {
                      const next = await loadStreetPreset(
                        library,
                        recipe,
                        draft.id ? [] : draft.path,
                      );
                      load(next, recipe.paving);
                      setChecked([]);
                      setStatus(
                        '已读取「' +
                          recipe.name +
                          '」。请核对新' +
                          (zoned ? '范围' : '路径') +
                          '后预览。',
                      );
                    })
                  }
                />
              </li>
            ))}
          </ul>
        </>
      )}
      {!catalog.length && !active && (
        <p className="terrain-hint">应用街道后，可以在这里选择要收录的手改店铺。</p>
      )}
    </Foldout>
  );
}
