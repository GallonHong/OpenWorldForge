import { cp, lstat, mkdir, readdir, rename } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

/** Stage the newly published synthetic world alongside its own test input. */
export async function collectWorldExport(
  file: string,
  fixtureRoot: string,
  move: typeof rename = rename,
) {
  const source = dirname(resolve(file));
  if (
    !['Java', 'copy.mcworld'].includes(basename(file)) ||
    !/^World-\d+-\d+$/.test(basename(source)) ||
    basename(dirname(source)) !== 'Exports' ||
    !(await lstat(source)).isDirectory()
  ) {
    throw Error('Expected a freshly published OWF test world');
  }
  const target = resolve(fixtureRoot) + '-published';
  try {
    await move(source, target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    // Documents and the checkout can be on different drives on Windows.
    // Never remove or overwrite a world to make a cross-volume rename work.
    await mkdir(target);
    for (const name of await readdir(source)) {
      await cp(join(source, name), join(target, name), {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
    }
  }
  return join(target, basename(file));
}
