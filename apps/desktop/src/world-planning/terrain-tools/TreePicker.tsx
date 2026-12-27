import { useEffect, useState } from 'react';
import type { AssetLibraryStore, LibraryAssetEntry, TreeAsset } from '@owf/client';
import { treeSnapshot } from '../../../../../packages/client/src/terrain-tree';

export function TreePicker({
  library,
  tree,
  disabled,
  choose,
}: {
  library: AssetLibraryStore;
  tree?: TreeAsset;
  disabled: boolean;
  choose: (t?: TreeAsset) => void;
}) {
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<LibraryAssetEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    library.listAssets({ search: query, limit: 50 }).then(
      (page) => {
        if (live) setItems(page.items.filter((e) => e.format === 'schem'));
      },
      (error) => {
        if (live) setError(String(error));
      },
    );
    return () => {
      live = false;
    };
  }, [query, library]);
  async function useAsset(entry: LibraryAssetEntry) {
    setBusy(true);
    setError('');
    try {
      choose(await treeSnapshot(library, { assetId: entry.assetId, version: entry.latestVersion }));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary className="terrain-hint">
        树种 · {tree ? tree.name + ' v' + tree.version : '内置橡树'}
      </summary>
      <input
        className="terrain-input"
        aria-label="查找本地树木"
        value={query}
        placeholder="按素材名查找"
        onChange={(e) => setQuery(e.target.value)}
      />
      {error && (
        <p className="terrain-error" role="alert">
          {error}
        </p>
      )}
      <div className="terrain-btn-row">
        <button
          className="terrain-tool-chip"
          disabled={disabled || busy}
          aria-pressed={!tree}
          onClick={() => {
            choose();
            setError('');
          }}
        >
          内置橡树
        </button>
        {items.map((e) => (
          <button
            key={e.assetId}
            className="terrain-tool-chip"
            disabled={disabled || busy}
            aria-pressed={tree?.assetId === e.assetId && tree?.version === e.latestVersion}
            onClick={() => void useAsset(e)}
          >
            {e.name} v{e.latestVersion}
          </button>
        ))}
      </div>
      <p className="terrain-hint">
        从素材库选择单树根的 Java 蓝图。仅使用原木、木块和树叶，独立保存当前版本。
      </p>
    </details>
  );
}
