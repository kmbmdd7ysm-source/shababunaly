import { render, screen, act, fireEvent } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import { CartProvider, useCart } from '../../src/context/CartContext';
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: null, loading: false }),
}));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ status: 'static', products: [] }),
}));
vi.mock('../../src/utils/analytics.ts', () => ({ trackEvent: vi.fn() }));
function Bag() {
  const cart = useCart();
  return (
    <button onClick={() => cart.updateQuantity('shoe', 4)}>
      {cart.hydrated ? cart.count : 'loading'}
    </button>
  );
}
const key = 'shababuna-cart:guest';
const line = {
  lineId: 'original',
  key: 'shoe',
  id: 'shoe',
  type: 'product',
  quantity: 1,
  price: 50,
  maxStock: 8,
};
afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

it('preserves a newer saved draft between the initial read and the first persistence effect', async () => {
  localStorage.setItem(key, JSON.stringify([line]));
  const get = Storage.prototype.getItem;
  let changed = false;
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (name) {
    const before = get.call(this, name);
    if (!changed && name === key) {
      changed = true;
      this.setItem(key, JSON.stringify([{ ...line, quantity: 3 }]));
    }
    return before;
  });
  render(
    <CartProvider>
      <Bag />
    </CartProvider>,
  );
  await screen.findByRole('button', { name: /^[13]$/ });
  expect(JSON.parse(localStorage.getItem(key))[0].quantity).toBe(3);
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key }));
  });
  const button = await screen.findByRole('button', { name: '3' });
  fireEvent.click(button);
  expect(JSON.parse(localStorage.getItem(key))[0].quantity).toBe(4);
});
it('upgrades a legacy line once and retains its identity on the next load', async () => {
  localStorage.setItem(key, JSON.stringify([{ ...line, lineId: undefined }]));
  const first = render(
    <CartProvider>
      <Bag />
    </CartProvider>,
  );
  await screen.findByRole('button', { name: '1' });
  const ref = JSON.parse(localStorage.getItem(key))[0].lineId;
  expect(ref).toBeTruthy();
  first.unmount();
  render(
    <CartProvider>
      <Bag />
    </CartProvider>,
  );
  await screen.findByRole('button', { name: '1' });
  expect(JSON.parse(localStorage.getItem(key))[0].lineId).toBe(ref);
});
