import type { EditAction, EditStatus } from '@owf/client';

export type LocalStep = {
  label: string;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
};
type Entry = LocalStep | { world: true; label: string };
const unknownWorld = { world: true as const, label: '世界修改' };
function worldLabel(action: EditAction) {
  switch (action.action) {
    case 'build':
      return action.stroke.mode === 'erase' ? '擦除方块' : '放置方块';
    case 'repair':
      return '替换方块';
    case 'masked':
    case 'preview':
      return action.stroke.filter ? '批量替换' : '填充选区';
    case 'tool':
      return {
        move: '移动选区',
        paste: '粘贴选区',
        array: '阵列复制',
        flood: '连通填充',
        place: '放置素材',
      }[action.tool.mode];
    case 'terrain': {
      const op = action.op;
      switch (op.op) {
        case 'forestBrush':
          return op.erase ? '擦除林区' : '刷林区';
        case 'tree':
          return op.remove ? '移除树木' : '种树';
        case 'moveTree':
          return '移动树木';
        case 'retainTree':
          return '保留树木';
        case 'brush':
        case 'addStroke':
        case 'addObject':
          return op.name || '地形笔画';
        case 'putArea':
          return '调整区域';
        case 'deleteArea':
          return '删除区域';
        default:
          return '调整地形';
      }
    }
    case 'group': {
      const op = action.op;
      return op.kind === 'transform'
        ? op.copy
          ? '复制选区'
          : op.rotation
            ? '旋转选区'
            : '移动选区'
        : op.kind === 'start'
          ? '建立分组'
          : op.kind === 'add'
            ? '加入分组'
            : op.kind === 'remove'
              ? '移出分组'
              : '调整分组';
    }
    case 'district':
      return '生成街区';
    case 'graph_preview':
      return '应用街区节点图';
    case 'road':
      return '生成道路';
    case 'placement_preview':
      return '放置候选';
    case 'instance':
      return '调整关联实例';
    case 'cableRepair':
      return '修复连线';
    default:
      return unknownWorld.label;
  }
}
type Command = 'undo' | 'redo';

// The Rust edit cursor owns world data. Matching tokens in this stack only
// interleave selection changes with world edits, never duplicate voxel deltas.
export class EditorHistory {
  private past: Entry[] = [];
  private future: Entry[] = [];
  private branch = false;
  private active = false;
  private proposal?: { token: number; label: string };
  next(command: Command) {
    const value = (command === 'undo' ? this.past : this.future).at(-1);
    return value?.label ?? unknownWorld.label;
  }
  push(entry: Entry) {
    this.past.push(entry);
    if (this.past.length > 128) this.past.shift();
    this.future.length = 0;
    this.branch = true;
  }
  recorded(before: EditStatus, after: EditStatus, action: EditAction) {
    const label =
      action.action === 'commit' && this.proposal?.token === before.token
        ? this.proposal.label
        : worldLabel(action);
    if ((after.cursor ?? 0) > (before.cursor ?? 0)) this.push({ world: true, label });
    // A preview can be retried after a rejected commit. Cursor advancement,
    // not a UI click, is the only event that appends a world step.
    if (!after.pending) this.proposal = undefined;
    else if (!before.pending || label !== unknownWorld.label)
      this.proposal = { token: after.token, label };
  }
  can(command: Command, edit?: EditStatus) {
    if (this.active || !edit) return false;
    const step = (command === 'undo' ? this.past : this.future).at(-1);
    if (step && !('world' in step)) return true;
    return !!edit[command] && (command === 'undo' || !!step || !this.branch);
  }
  async move(command: Command, edit: EditStatus, change: (command: Command) => Promise<void>) {
    if (!this.can(command, edit)) return;
    const [from, to] = command === 'undo' ? [this.past, this.future] : [this.future, this.past];
    const step = from.at(-1) ?? unknownWorld;
    this.active = true;
    try {
      if ('world' in step) await change(command);
      else if (!(await step[command]()))
        throw Error('选区来源已变化，未跳过本次操作，请重新核对当前选区');
      from.pop();
      to.push(step);
      return step.label;
    } finally {
      this.active = false;
    }
  }
}
