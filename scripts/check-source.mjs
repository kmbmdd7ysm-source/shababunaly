import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

async function scan(directory) {
  let count = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    if (entry.isDirectory()) count += await scan(file);
    else if (entry.isFile() && /\.[cm]?[jt]sx?$/i.test(entry.name)) {
      count++;
      if (/TO(?:DO)|FIX(?:ME)/.test(await readFile(file, 'utf8'))) {
        console.error('unfinished marker:', file);
        process.exitCode = 1;
      }
    }
  }
  return count;
}

for (const root of ['src', 'api']) {
  const count = await scan(root);
  if (!count) throw new Error(`No source files found in required directory ${root}`);
  console.info(`Checked ${count} source files in ${root}`);
}
