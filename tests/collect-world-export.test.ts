import { expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectWorldExport } from './collect-world-export';

it.each(['Java/region/r.0.0.mca', 'copy.mcworld'])(
  'retains the published bytes across a volume boundary for %s',
  async (member) => {
    const root = await mkdtemp(join(tmpdir(), 'owf-cross-volume-'));
    try {
      const source = join(root, 'Exports', 'World-1-0');
      const fixture = join(root, 'fixture');
      await mkdir(join(source, 'Java', 'region'), { recursive: true });
      const label = member.split('/')[0]!;
      const payload = Buffer.from([1, 2, 3, 4]);
      await writeFile(join(source, member), payload, { flag: 'wx' });
      const collect = (code: string) =>
        collectWorldExport(join(source, label), fixture, async () => {
          throw Object.assign(Error(code), { code });
        });
      await expect(collect('EACCES')).rejects.toMatchObject({ code: 'EACCES' });
      expect(await collect('EXDEV')).toBe(join(fixture + '-published', label));
      expect(await readFile(join(fixture + '-published', member))).toEqual(payload);
      expect(await readFile(join(source, member))).toEqual(payload);
      await expect(collect('EXDEV')).rejects.toMatchObject({ code: 'EEXIST' });
    } finally {
      await rm(root, { recursive: true });
    }
  },
);
