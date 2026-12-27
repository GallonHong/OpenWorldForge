import type { Page } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Opt-in for the isolated synthetic desktop suite. Keep only timing and operation
// counts. No URLs, shader sources, input values, profiles or screenshots leave it.
export async function profileEditorLod(
  page: Page,
  root: string,
  kind: string,
  run: () => Promise<void>,
) {
  const edits = process.env.OWF_LOD_PROFILE === 'edits';
  if (!edits && process.env.OWF_LOD_PROFILE !== '1') return run();
  const session = await page.context().newCDPSession(page);
  const monitor = await page.evaluateHandle((detailed) => {
    const canvas = document.querySelector<HTMLCanvasElement>('.viewport > canvas')!;
    const gl = canvas.getContext('webgl2')!;
    const events: { at: number; label: string }[] = [];
    const frames: number[] = [];
    const textured = new Set<string>();
    const metrics: {
      label: string;
      name: string;
      ms: number;
      frame: number;
      upload?: number;
      repeated?: number;
    }[] = [];
    let main = true,
      remaining = 2 * 1024 * 1024;
    const seen = new Map<number, Uint8Array[]>();
    function compare(data: ArrayBufferView) {
      const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      const rows = seen.get(bytes.length) ?? [];
      for (const row of rows) {
        if (row.every((byte, i) => byte === bytes[i])) return bytes.length;
      }
      if (bytes.length <= remaining && rows.length < 25) {
        remaining -= bytes.length;
        rows.push(bytes.slice());
        seen.set(bytes.length, rows);
      }
      return 0;
    }
    const restore: (() => void)[] = [];
    let label = 'open';
    let quiet: number | undefined;
    function stage(next: string) {
      window.clearTimeout(quiet);
      if (next !== 'flight' && next !== 'waiting')
        quiet = window.setTimeout(() => stage('waiting'), 1000);
      if (next === label) return;
      label = next;
      events.push({ at: performance.now(), label });
    }
    for (const name of [
      'clear',
      'linkProgram',
      'getProgramInfoLog',
      'getShaderInfoLog',
      'texSubImage3D',
      'bindFramebuffer',
      'bufferData',
    ] as const) {
      if (!detailed && (name === 'bindFramebuffer' || name === 'bufferData')) continue;
      const old = gl[name],
        own = Object.getOwnPropertyDescriptor(gl, name);
      Object.defineProperty(gl, name, {
        configurable: true,
        value(...args: unknown[]) {
          const start = performance.now();
          const result = Reflect.apply(old, gl, args);
          if (name === 'bindFramebuffer') {
            if (args[0] !== gl.READ_FRAMEBUFFER) main = !args[1];
            return result;
          }
          const buffer = name === 'bufferData' && ArrayBuffer.isView(args[1]) ? args[1] : undefined;
          metrics.push({
            name: name === 'clear' && !main ? 'offscreen' : name,
            label,
            ms: performance.now() - start,
            frame: frames.length,
            upload: buffer?.byteLength,
            repeated: buffer && compare(buffer),
          });
          return result;
        },
      });
      restore.push(() => {
        if (own) Object.defineProperty(gl, name, own);
        else Reflect.deleteProperty(gl, name);
      });
    }
    const listeners = new AbortController();
    const opts = { capture: true, signal: listeners.signal };
    window.addEventListener(
      'click',
      (e) => {
        const target = e.target as Element,
          button = target.closest('button');
        const title = button?.getAttribute('aria-label') || button?.textContent?.trim();
        if (title === '地图') stage('map');
        else if (title === '进入三维') stage('jump');
        else if (title === '预览' || title === '应用修改' || title === '撤销')
          stage(detailed ? title : 'edit');
        else if (target === canvas) stage('pick');
      },
      opts,
    );
    window.addEventListener(
      'dblclick',
      (e) => {
        if (e.target instanceof HTMLCanvasElement && e.target !== canvas) stage('first3d');
      },
      opts,
    );
    window.addEventListener(
      'wheel',
      (e) => {
        if (e.target === canvas) stage('zoom');
      },
      opts,
    );
    window.addEventListener(
      'pointerdown',
      (e) => {
        if (e.target === canvas && e.button === 2) stage('flight');
      },
      opts,
    );
    window.addEventListener(
      'pointerup',
      (e) => {
        if (e.button === 2) stage('afterFlight');
      },
      opts,
    );
    let raf = 0;
    function frame(t: number) {
      frames.push(t);
      if (
        textured.size < 2 &&
        document.querySelector('.block-panel .texture-source code') &&
        document
          .querySelector('.block-panel .texture-source small')
          ?.textContent?.includes('Minecraft ')
      ) {
        const state = document.querySelector('.block-panel .state-title b')?.textContent;
        if (state === 'minecraft:oak_planks' || state === 'minecraft:gold_block')
          textured.add(state);
      }
      raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);
    return {
      start() {
        events.push({ at: performance.now(), label });
        stage(label);
      },
      finish() {
        window.clearTimeout(quiet);
        listeners.abort();
        cancelAnimationFrame(raf);
        restore.forEach((f) => f());
        return { events, frames, metrics, textured: [...textured], end: performance.now() };
      },
    };
  }, edits);
  try {
    await session.send('Profiler.enable');
    await session.send('Profiler.setSamplingInterval', { interval: 1000 });
    await monitor.evaluate((m) => m.start());
    await session.send('Profiler.start');
    await run();
  } finally {
    try {
      const { events, frames, metrics, textured, end } = await monitor.evaluate((m) => m.finish());
      const { profile } = await session.send('Profiler.stop');
      const at = (t: number) => {
        for (let i = events.length - 1; i >= 0; i--)
          if (events[i]!.at <= t) return events[i]!.label;
        return 'open';
      };
      const labels = new Map(profile.nodes.map((n) => [n.id, n.callFrame.functionName]));
      const time = new Map<string, number>();
      let t = events[0]!.at;
      for (const [i, id] of (profile.samples ?? []).entries()) {
        const delta = (profile.timeDeltas?.[i] ?? 0) / 1000;
        t += delta;
        const name = labels.get(id) ?? '';
        const key =
          at(t) +
          '/' +
          ([
            'getProgramInfoLog',
            'getShaderInfoLog',
            'toDataURL',
            '(idle)',
            '(garbage collector)',
          ].includes(name)
            ? name
            : 'other');
        time.set(key, (time.get(key) ?? 0) + delta);
      }
      const summary = Array.from(new Set(events.map((e) => e.label)), (label) => {
        const intervals = frames
          .slice(1)
          .flatMap((v, i) => (at(frames[i]!) === label ? [v - frames[i]!] : []))
          .sort((a, b) => a - b);
        const gl = metrics.filter((m) => m.label === label);
        const main = gl.filter((m) => m.name === 'clear');
        const wall = events.reduce(
          (sum, e, i) => sum + (e.label === label ? (events[i + 1]?.at ?? end) - e.at : 0),
          0,
        );
        return {
          label,
          ...(edits
            ? {
                mainPasses: main.length,
                separateFrames: new Set(main.map((m) => m.frame)).size,
                offscreenPasses: gl.filter((m) => m.name === 'offscreen').length,
                uploadedBytes: gl.reduce((s, m) => s + (m.upload ?? 0), 0),
                repeatedBytes: gl.reduce((s, m) => s + (m.repeated ?? 0), 0),
              }
            : {}),
          wall,
          frames: intervals.length,
          p95: intervals[Math.ceil(intervals.length * 0.95) - 1] ?? null,
          worst: intervals.at(-1) ?? null,
          links: gl.filter((m) => m.name === 'linkProgram').length,
          uploads: gl.filter((m) => m.name === 'texSubImage3D').length,
          checksMs: gl.filter((m) => m.name.endsWith('InfoLog')).reduce((s, m) => s + m.ms, 0),
        };
      });
      await writeFile(
        join(root, 'lod-profile-' + kind + '.json'),
        JSON.stringify({ summary, textured, sampledMs: Object.fromEntries(time) }, null, 2),
      );
    } finally {
      await monitor.dispose();
      await session.detach();
    }
  }
}
