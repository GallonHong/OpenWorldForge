import { Plus, Trash2 } from 'lucide-react';
import { BlockIcon } from '../BlockArtwork';
import { Foldout, ToolButton } from '@owf/ui';
import { surfaceMaterials, type SurfaceMaterial, type MaterialPool } from '@owf/client';

export function PoolEditor({
  pool,
  patch,
}: {
  pool: MaterialPool;
  patch: (p: { pool: MaterialPool }) => void;
}) {
  return (
    <Foldout label={`方块配比 · ${pool.length} / 8`}>
      {pool.map((entry, i) => (
        <div key={i} className="mg-row mg-pool">
          <BlockIcon state={entry.id} size={26} />
          <select
            aria-label={'材质 ' + (i + 1)}
            value={entry.id}
            onChange={(e) =>
              patch({
                pool: pool.map((b, j) =>
                  i === j ? { ...b, id: e.target.value as SurfaceMaterial } : b,
                ),
              })
            }
          >
            {Object.entries(surfaceMaterials).map(([id, [name]]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          <input
            aria-label={'权重 ' + (i + 1)}
            type="number"
            min={0}
            max={1000}
            required
            value={entry.weight}
            onChange={(e) => {
              const weight = e.target.valueAsNumber;
              if (e.target.validity.valid)
                patch({ pool: pool.map((b, j) => (i === j ? { ...b, weight } : b)) });
            }}
          />
          <ToolButton
            compact
            label={'移除材质 ' + (i + 1)}
            icon={Trash2}
            onClick={() => patch({ pool: pool.filter((_, j) => j !== i) })}
          />
        </div>
      ))}
      {!pool.some((p) => p.weight > 0) && (
        <p className="wp-warning">各项都是 0，保留原来的地面。</p>
      )}
      <div className="mg-row mg-buttons">
        <ToolButton
          label="添加材质"
          icon={Plus}
          disabled={pool.length >= 8}
          onClick={() => patch({ pool: [...pool, { id: 'minecraft:cobblestone', weight: 1 }] })}
        />
        <span>份数 0–1000</span>
      </div>
    </Foldout>
  );
}
