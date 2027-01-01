import { renderHook, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';

vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({ usdToLydRate: 9, rateReady: true, acceptPolicy: vi.fn() }),
}));

it('omits adult size records for youth shoes before the first response and in an offline production session', async () => {
  vi.stubEnv('PROD', true);
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  try {
    const { CatalogProvider, useCatalog } = await import('../../src/context/CatalogContext');
    const hook = renderHook(useCatalog, {
      wrapper: ({ children }) => (
        <MemoryRouter initialEntries={['/cart']}>
          <CatalogProvider>{children}</CatalogProvider>
        </MemoryRouter>
      ),
    });
    const check = () => {
      const view = hook.result.current;
      expect(view.capabilities.checkout).toBe(false);
      expect(view.getProduct('nike-kobe-3-protro-halo')).toBeDefined();
      for (const slug of [
        'nike-kobe-10-gs-independence-day',
        'nike-kobe-11-gs-8-24',
        'nike-kobe-12-ad-gs-triple-black',
      ]) {
        expect(view.getProduct(slug)).toBeUndefined();
      }
    };
    check();
    await waitFor(() => expect(hook.result.current.status).toBe('static'));
    check();
    hook.unmount();
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});
