import { beforeEach } from 'node:test';

function saveStorage(storage) {
  const entries = Array.from({ length: storage.length }, (_, index) => {
    const key = storage.key(index);
    return [key, storage.getItem(key)];
  });
  storage.clear();
  return () => {
    storage.clear();
    for (const [key, value] of entries) storage.setItem(key, value);
  };
}

// Scope every service fixture to its suite. The Node coverage runner imports
// all suites into one process, where no browser shim or fake service may leak.
export function useIsolatedEnvironment() {
  beforeEach((t) => {
    const original = process.env;
    const stores = [globalThis.localStorage, globalThis.sessionStorage]
      .filter(Boolean)
      .map(saveStorage);
    const globals = new Map(
      ['fetch', 'window', 'document', 'FileReader'].map((name) => [
        name,
        Object.getOwnPropertyDescriptor(globalThis, name),
      ]),
    );
    process.env = { NODE_ENV: 'test' };
    t.after(() => {
      process.env = original;
      for (const restore of stores) restore();
      for (const [name, descriptor] of globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else delete globalThis[name];
      }
    });
  });
}
