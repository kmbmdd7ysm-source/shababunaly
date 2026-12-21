import { registerHooks } from 'node:module';

// Resolve the same extensionless service imports and public build-time flags
// as Vite. Deregister immediately after loading the actual source modules.
export async function browserServices(...modules) {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (
        specifier.startsWith('.') &&
        context.parentURL?.includes('/src/') &&
        !/\.[jt]s$/.test(specifier)
      )
        return next(specifier + '.ts', context);
      return next(specifier, context);
    },
    load(url, context, next) {
      const result = next(url, context);
      if (!url.endsWith('/src/services/b2b.ts') && !url.endsWith('/src/config/integrations.ts'))
        return result;
      return {
        ...result,
        source:
          'import.meta.env = Object.freeze({ DEV: false });\n' +
          Buffer.from(result.source).toString(),
      };
    },
  });
  try {
    return await Promise.all(modules.map((path) => import('../../src/services/' + path + '.ts')));
  } finally {
    hook.deregister();
  }
}
