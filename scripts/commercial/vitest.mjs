import { existsSync, readFileSync } from 'node:fs';
import base from '../../vitest.config.mjs';
const root = process.cwd();
const d = root + '/coverage/commercial/';
export default {
  ...base,
  root,
  plugins: [
    {
      name: 'instrument-source',
      enforce: 'pre',
      transform(text, id) {
        const name = id.split('?')[0];
        const p = d + name.slice(root.length + 1);
        if (name.startsWith(root + '/src/') && existsSync(p))
          return { code: readFileSync(p, 'utf8'), map: null };
      },
    },
    ...base.plugins,
  ],
  test: {
    ...base.test,
    maxWorkers: 2,
    setupFiles: [...base.test.setupFiles, root + '/scripts/commercial/after.mjs'],
  },
};
