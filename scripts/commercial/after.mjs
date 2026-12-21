import { afterAll } from 'vitest';
import { writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
afterAll(() => {
  if (globalThis.__sb_browser_cov__)
    writeFileSync(
      'coverage/commercial/results/ui-' + randomUUID() + '.json',
      JSON.stringify(globalThis.__sb_browser_cov__),
    );
});
