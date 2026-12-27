import type { EditStatus } from '@owf/client';

export type LocalStep = {
  label: string;
  undo: () => Promise<boolean>;
  redo: () => Promise<boolean>;
};
type Entry = LocalStep | 'world';
type Command = 'undo' | 'redo';

// The Rust edit cursor owns world data. Matching tokens in this stack only
// interleave selection changes with world edits, never duplicate voxel deltas.
export class EditorHistory {
  private past: Entry[] = [];
  private future: Entry[] = [];
  private branch = false;
  private active = false;
  next(command: Command) {
    const value = (command === 'undo' ? this.past : this.future).at(-1);
    return value && value !== 'world' ? value.label : '世界修改';
  }
  push(entry: Entry) {
    this.past.push(entry);
    if (this.past.length > 128) this.past.shift();
    this.future.length = 0;
    this.branch = true;
  }
  recorded(before: EditStatus, after: EditStatus) {
    if ((after.cursor ?? 0) > (before.cursor ?? 0)) this.push('world');
  }
  can(command: Command, edit?: EditStatus) {
    if (this.active || !edit) return false;
    const step = (command === 'undo' ? this.past : this.future).at(-1);
    if (step && step !== 'world') return true;
    return !!edit[command] && (command === 'undo' || !!step || !this.branch);
  }
  async move(command: Command, edit: EditStatus, change: (command: Command) => Promise<void>) {
    if (!this.can(command, edit)) return;
    const [from, to] = command === 'undo' ? [this.past, this.future] : [this.future, this.past];
    const step = from.at(-1) ?? 'world';
    this.active = true;
    try {
      if (step === 'world') await change(command);
      else if (!(await step[command]()))
        throw Error('选区来源已变化，未跳过本次操作，请重新核对当前选区');
      from.pop();
      to.push(step);
      return step === 'world' ? '世界修改' : step.label;
    } finally {
      this.active = false;
    }
  }
}
