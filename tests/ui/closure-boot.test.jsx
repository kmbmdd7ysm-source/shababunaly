import { it, expect, vi, afterEach } from 'vitest';
import { act, waitFor } from '@testing-library/react';

import { STORAGE_KEYS } from '../../src/config';

let appRoot;
vi.mock('react-dom/client', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    createRoot: (...args) => (appRoot = actual.createRoot(...args)),
  };
});
afterEach(async () => {
  if (appRoot)
    await act(async () => {
      appRoot.unmount();
    });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  document.getElementById('root')?.remove();
});

it('reports a missing host element rather than leaving a silently blank store', async () => {
  await expect(import('../../src/main.tsx')).rejects.toThrow('Root element #root was not found');
});

it('starts the review shell with private storage unavailable and unregisters old workers once on use', async () => {
  vi.resetModules();
  vi.stubGlobal('scrollTo', vi.fn());
  window.matchMedia.mockImplementation((media) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const unregister = vi.fn(async () => true),
    register = vi.fn(),
    drop = vi.fn(async () => true);
  vi.stubGlobal('caches', { keys: async () => ['old-store'], delete: drop });
  vi.stubEnv('VITE_SHOW_BUILD_MARKER', 'true');
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: false, configured: false }), {
          status: 503,
        }),
    ),
  );
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      register,
      getRegistrations: async () => [{ unregister }],
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });
  const read = Storage.prototype.getItem;
  const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (k) {
    if (k === STORAGE_KEYS.language)
      throw new DOMException('Persistence unavailable', 'SecurityError');
    return read.call(this, k);
  });
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  history.replaceState(null, '', '/help');
  try {
    await act(async () => {
      await import('../../src/main.tsx');
    });
    expect(get).toHaveBeenCalledWith(STORAGE_KEYS.language);
    expect(document.documentElement.lang).toBe('en');
    expect(document.documentElement.dir).toBe('ltr');
    expect(document.body.dir).toBe('ltr');
    expect(unregister).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('pointerdown'));
    await waitFor(() => expect(drop).toHaveBeenCalledWith('old-store'));
    window.dispatchEvent(new Event('keydown'));
    expect(unregister).toHaveBeenCalledTimes(1);
    expect(register).not.toHaveBeenCalled();
    expect(root.childElementCount).toBeGreaterThan(0);
  } finally {
    delete navigator.serviceWorker;
  }
});
