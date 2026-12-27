import { useEffect, useState } from 'react';
import { Plus, Trash2, Store, ChevronLeft, ChevronRight } from 'lucide-react';
import { Foldout, Property, ToolButton } from '@owf/ui';
import {
  demoShop,
  isTownHouse,
  readCityAsset,
  type AssetLibraryStore,
  type CityAsset,
  type LibraryPage,
} from '@owf/client';
import type { CityEditor } from './city-edit';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const pageSize = 40;
export function CityShops({
  library,
  editor,
}: {
  library?: AssetLibraryStore;
  editor: CityEditor;
}) {
  const { plan, reading, setReading, change } = editor;
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<LibraryPage>();
  const [id, setId] = useState('');
  const [version, setVersion] = useState<number>();
  const [notice, setNotice] = useState('');
  const entry = page?.items.find((e) => e.assetId === id);
  const selected = version ?? entry?.latestVersion;
  useEffect(() => {
    let live = true;
    if (!library) return;
    const timer = setTimeout(() => {
      library.listAssets({ search, offset, limit: pageSize }).then(
        (p) => {
          if (live) setPage(p);
        },
        () => {
          if (live) setNotice('素材库暂时无法读取，请检查本机存储。');
        },
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [library, search, offset]);
  function reset() {
    setId('');
    setVersion(undefined);
    setNotice('');
    setPage(undefined);
  }
  function add(asset: CityAsset) {
    if (plan.assets.some((a) => a.id === asset.id && a.version === asset.version)) {
      setNotice('这个版本已绑定。');
      return;
    }
    if (
      plan.assets.length >= 8 ||
      plan.assets.reduce((n, a) => n + a.blocks.length, asset.blocks.length) > 65536
    ) {
      setNotice('最多 8 个版本，方块总数最多 65,536。');
      return;
    }
    change({ ...plan, assets: [...plan.assets, asset] });
    setNotice('');
  }
  async function bind() {
    if (!selected || !entry || !library || reading) return;
    setReading(true);
    setNotice('');
    try {
      add(await readCityAsset(library, { assetId: entry.assetId, version: selected }));
    } catch (e) {
      setNotice(message(e));
    } finally {
      setReading(false);
    }
  }
  const demo = demoShop();
  return (
    <Foldout label={'临街商铺 · ' + plan.assets.length + ' / 8'}>
      {!plan.assets.length && (
        <p>
          绑定已确认入口的 Java 蓝图或添加示例小店。
          {plan.joint
            ? '联合选址可先搭白模，再进入「替换素材与入口」指定版本。'
            : '不绑定时仅修路、划地，并按「沿街设施」设置安排内置场所。'}
        </p>
      )}
      {plan.assets.map((asset, i) => (
        <div
          className="city-line"
          key={asset.id + '@' + asset.version}
          data-source={isTownHouse(asset) ? 'template' : asset.id === demo.id ? 'demo' : 'library'}
        >
          <span>
            <strong>{asset.name}</strong> ·{' '}
            {isTownHouse(asset) ? '内置样板' : asset.id === demo.id ? '内置示例' : '素材库'} · 第{' '}
            {asset.version} 版
            <small>
              {asset.size.join(' × ')} 格 · 入口朝
              {{ '+X': '东', '-X': '西', '+Z': '南', '-Z': '北' }[asset.entrance.face]}
            </small>
          </span>
          <ToolButton
            compact
            label={'移除商铺 ' + (i + 1)}
            icon={Trash2}
            title="仅移除绑定，已保留的商铺请先解除保留"
            disabled={
              reading ||
              plan.joint?.assets?.some(
                (a) => a.assetId === asset.id && a.version === asset.version,
              ) ||
              plan.joint?.program.some(
                (p) => p.assetId === asset.id && p.version === asset.version,
              ) ||
              plan.pins?.some((p) => p.assetId === asset.id && p.version === asset.version)
            }
            onClick={() => change({ ...plan, assets: plan.assets.filter((a) => a !== asset) })}
          />
        </div>
      ))}
      <div className="city-row">
        <ToolButton
          label="添加示例小店"
          icon={Store}
          disabled={reading || plan.assets.length >= 8 || plan.assets.some((a) => a.id === demo.id)}
          onClick={() => add(demo)}
        />
      </div>
      {library && (
        <>
          <Property label="查找素材">
            <input
              aria-label="查找商铺素材"
              value={search}
              disabled={reading}
              placeholder="名称或标签"
              onChange={(e) => {
                reset();
                setOffset(0);
                setSearch(e.target.value);
              }}
            />
          </Property>
          <Property label="商铺素材">
            <select
              aria-label="商铺素材"
              value={id}
              disabled={reading || !page?.items.length}
              onChange={(e) => {
                setId(e.target.value);
                setVersion(undefined);
                setNotice('');
              }}
            >
              <option value="">
                {!page ? '读取中…' : page.items.length ? '选择素材' : '没有匹配的素材'}
              </option>
              {page?.items.map((item) => (
                <option key={item.assetId} value={item.assetId}>
                  {item.name}
                </option>
              ))}
            </select>
          </Property>
          {!!page && page.total > pageSize && (
            <div className="city-row">
              <ToolButton
                label="上一页商铺"
                icon={ChevronLeft}
                compact
                disabled={reading || !offset}
                onClick={() => {
                  reset();
                  setOffset(offset - pageSize);
                }}
              />
              {offset + 1}–{offset + page.items.length} / {page.total}
              <ToolButton
                label="下一页商铺"
                icon={ChevronRight}
                compact
                disabled={reading || offset + pageSize >= page.total}
                onClick={() => {
                  reset();
                  setOffset(offset + pageSize);
                }}
              />
            </div>
          )}
          {entry && (
            <Property label="固定版本">
              <select
                aria-label="商铺版本"
                value={selected}
                disabled={reading}
                onChange={(e) => {
                  setVersion(Number(e.target.value));
                  setNotice('');
                }}
              >
                {[...entry.versions].reverse().map((v) => (
                  <option key={v} value={v}>
                    第 {v} 版
                  </option>
                ))}
              </select>
            </Property>
          )}
          <div className="city-row">
            <ToolButton
              icon={Plus}
              label="绑定这个版本"
              disabled={reading || !entry || plan.assets.length >= 8}
              onClick={() => void bind()}
            />
            {reading && <span>核对入口和方块…</span>}
          </div>
          <p>
            在素材库的「识别与复核立面」标记入口并保存。仅支持无实体的 Java 1.20.1
            .schem，绑定后随草稿保存一份方块副本。
          </p>
        </>
      )}
      {notice && (
        <p className="wp-warning" role="alert">
          {notice}
        </p>
      )}
    </Foldout>
  );
}
