import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';

// Both browser runners follow the public SPA rewrite, including directory
// aliases such as /basketball that only contain a nested prerendered route.
export async function readTestAsset(root, pathname) {
  const base = resolve(root);
  if (
    !pathname.startsWith('/') ||
    pathname.includes('\\') ||
    pathname.includes('\0') ||
    pathname.split('/').includes('..')
  )
    throw new Error('invalid_static_path');
  const target = resolve(base, '.' + pathname);
  if (target !== base && !target.startsWith(base + sep)) throw new Error('invalid_static_path');
  const candidates = extname(target)
    ? [target]
    : [join(target, 'index.html'), target, join(base, 'index.html')];
  for (const filename of new Set(candidates)) {
    try {
      return { filename, body: await readFile(filename) };
    } catch (error) {
      if (!['ENOENT', 'EISDIR', 'ENOTDIR'].includes(error.code)) throw error;
    }
  }
  return null;
}
