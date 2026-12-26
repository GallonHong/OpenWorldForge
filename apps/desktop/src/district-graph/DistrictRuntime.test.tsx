import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { DistrictGraphWorkbench } from './DistrictGraphWorkbench';
import {
  DEFAULT_DISTRICT_SETTINGS,
  type DistrictRuntimeProps,
  type DistrictGraphReport,
} from './report';

const noop = () => {};
const report: DistrictGraphReport = {
  ok: true,
  generation: 7,
  changed: 3,
  restored: 1,
  nodes: [
    {
      nodeId: 'road_corridor',
      label: '路床',
      dependencies: [],
      changeCount: 3,
      readCount: 12,
      cacheHit: false,
      inputs: ['路网 v7'],
      outputs: ['铺装 v8'],
    },
  ],
  conflicts: [],
  backtracks: [],
  bridgeTransitionWidths: [],
  snapshotDigest: 'riverbend-test',
};
function render(change: Partial<DistrictRuntimeProps> = {}) {
  return renderToStaticMarkup(
    <DistrictGraphWorkbench
      settings={DEFAULT_DISTRICT_SETTINGS}
      report={report}
      onChange={noop}
      onRun={noop}
      onPreview={noop}
      onCancel={noop}
      busy={false}
      {...change}
    />,
  );
}
const preview = (html: string) => html.match(/<button[^>]+aria-label="预览变化"[^>]*>/)?.[0];
it('uses only supplied runtime facts and keeps calculation separate from preview', () => {
  const html = render();
  expect(html).toContain('恢复旧范围 1 格');
  expect(html).toContain('路网 v7');
  expect(html).toContain('铺装 v8');
  expect(html).toContain('riverbend-test');
  expect(html).not.toContain('提交到会话');
  expect(preview(html)).not.toContain('disabled');
  const empty = render({ report: null });
  expect(empty).not.toContain('恢复旧范围');
  expect(preview(empty)).toContain('disabled');
});
it('refuses stale, cancelled, blocked, empty, unauthorized and in-flight previews', () => {
  for (const update of [
    { busy: true },
    { error: '无可用范围' },
    { staleBanner: '旧请求' },
    { report: { ...report, ok: false } },
    { report: { ...report, canPreview: false } },
    { report: { ...report, changed: 0 } },
  ]) {
    expect(preview(render(update))).toContain('disabled');
  }
  const blocked = render({
    report: {
      ...report,
      conflicts: [
        {
          nodeId: 'road_corridor',
          code: 'manual_conflict',
          message: '保留手工门廊',
          path: ['road_corridor', 'plot_siting'],
        },
      ],
    },
  });
  expect(blocked).toContain('road_corridor → plot_siting');
  expect(preview(blocked)).toContain('disabled');
});
