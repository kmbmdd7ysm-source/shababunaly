import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const root = process.cwd() + '/',
  d = root + 'coverage/commercial/';
registerHooks({
  load(url, context, next) {
    if (url.startsWith('file://' + root) && /\.(?:ts|mjs|js)(?:\?.*)?$/.test(url)) {
      const path = fileURLToPath(url).slice(root.length),
        file = d + path;
      if (
        (path.startsWith('api/') ||
          path.startsWith('src/') ||
          path.startsWith('supabase/functions/')) &&
        existsSync(file)
      ) {
        const x = readFileSync(file, 'utf8');
        return {
          format: 'module',
          shortCircuit: true,
          source: path.endsWith('.ts') ? stripTypeScriptTypes(x) : x,
        };
      }
    }
    return next(url, context);
  },
});
process.on('exit', (code) => {
  if (!code && globalThis.__sb_browser_cov__)
    writeFileSync(
      d + 'results/node-' + process.pid + '.json',
      JSON.stringify(globalThis.__sb_browser_cov__),
    );
});
