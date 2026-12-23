import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  createRiverbendDistrictFixture,
  diffDistrictRuns,
  runDistrictGraph,
} from '../../../../packages/client/src/district-graph';
import { DistrictGraphWorkbench } from './DistrictGraphWorkbench';

const noop = () => {};

describe('DistrictGraphWorkbench snapshot & state rendering', () => {
  it('highlights upstream dependencies, bridge taper, and identical diff summary', () => {
    const base = createRiverbendDistrictFixture();
    const whole = runDistrictGraph(base, { mode: 'whole' });
    const shuffled = runDistrictGraph(base, { mode: 'partition_shuffled' });
    const html = renderToStaticMarkup(
      <DistrictGraphWorkbench
        run={whole}
        diff={diffDistrictRuns(whole, shuffled)}
        selectedNodeId="plot_siting"
        executionMode="partition_shuffled"
        onSelectNode={noop}
        onChangeMode={noop}
        onToggleRoadShift={noop}
        onToggleRidgeShift={noop}
        onTogglePavingOnly={noop}
        onCommit={noop}
        onRollback={noop}
        onCancel={noop}
      />,
    );

    expect(html).toContain('[7, 7, 7, 9, 9, 9, 9, 9]');
    expect(html).toContain('道路走廊与路床 [依赖]');
    expect(html).toContain('共用小桥过渡段 [依赖]');
    expect(html).toContain('完全一致');
    expect(html).toContain('只读节点追溯 (6)');
  });

  it('renders conflict alerts, stale banner, and disables commit when blocked', () => {
    const base = createRiverbendDistrictFixture();
    const blocked = runDistrictGraph(
      createRiverbendDistrictFixture({
        plots: [
          {
            ...base.plots[0],
            locked: true,
            selectedCandidateId: 'north-optimal-blocking',
          },
          base.plots[1],
        ],
      }),
    );
    const html = renderToStaticMarkup(
      <DistrictGraphWorkbench
        run={blocked}
        selectedNodeId="plot_siting"
        executionMode="whole"
        staleBanner="已丢弃迟到旧请求 generation=1"
        onSelectNode={noop}
        onChangeMode={noop}
        onToggleRoadShift={noop}
        onToggleRidgeShift={noop}
        onTogglePavingOnly={noop}
        onCommit={noop}
        onRollback={noop}
        onCancel={noop}
      />,
    );

    expect(html).toContain('role="alert"');
    expect(html).toContain('shared_access_conflict');
    expect(html).toContain('已丢弃迟到旧请求 generation=1');
    expect(html).toContain('disabled=""');
  });
});
