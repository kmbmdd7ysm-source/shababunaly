import { render, act, screen, waitFor, fireEvent } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CompareProvider, useCompare } from '../../src/context/CompareContext';
import { UserDataProvider, useUserData } from '../../src/context/UserDataContext';

const mock = vi.hoisted(() => ({ user: null, cart: vi.fn(), fetch: vi.fn(), save: vi.fn() }));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ loading: false, user: mock.user }),
}));
vi.mock('../../src/context/CartContext', () => ({
  useCart: () => ({ items: [{ id: 'wrong-cart', key: 'wrong' }], replaceItems: mock.cart }),
}));
vi.mock('../../src/services/sync/cloudState.ts', () => ({
  fetchCloudState: mock.fetch,
  upsertCloudState: mock.save,
  fetchProfile: async (id) => ({ name: id }),
  upsertProfile: vi.fn(),
}));
vi.mock('../../src/utils/analytics.ts', () => ({ trackEvent: vi.fn() }));
function Selection() {
  const compare = useCompare();
  const data = useUserData();
  return (
    <button onClick={() => compare.toggle('extra')}>
      {[data.profile.name, ...data.wishlist, ...compare.ids].filter(Boolean).join(' ')}
    </button>
  );
}
function App() {
  return (
    <CompareProvider>
      <UserDataProvider>
        <Selection />
      </UserDataProvider>
    </CompareProvider>
  );
}
afterEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  mock.user = null;
});
it('discards a delayed previous account response and never merges another account’s in-memory cart', async () => {
  let release;
  mock.fetch.mockImplementation((id) =>
    id === 'first'
      ? new Promise((resolve) => {
          release = resolve;
        })
      : Promise.resolve({ wishlist: ['current'], compare: ['selected'] }),
  );
  mock.user = { id: 'first' };
  const { rerender } = render(<App />);
  mock.user = { id: 'second' };
  rerender(<App />);
  await waitFor(() =>
    expect(screen.getByRole('button')).toHaveTextContent('second current selected'),
  );
  await act(async () =>
    release({ wishlist: ['private'], compare: ['old'], cart: [{ id: 'old', key: 'old' }] }),
  );
  expect(screen.getByRole('button')).toHaveTextContent(/^second current selected$/);
  expect(mock.save).toHaveBeenCalledTimes(1);
  expect(mock.save).toHaveBeenCalledWith('second', expect.objectContaining({ cart: [] }));
  expect(mock.cart).toHaveBeenCalledTimes(1);
  expect(mock.cart).toHaveBeenCalledWith([]);
});
it('keeps a guest selection independent when changing accounts and handles malformed storage', async () => {
  localStorage.setItem('shababuna-compare:guest', '["shoe","shoe",null]');
  localStorage.setItem('shababuna-compare:user:staff', '{"invalid":true}');
  mock.fetch.mockResolvedValue({});
  const { rerender } = render(<App />);
  fireEvent.click(screen.getByRole('button', { name: 'shoe' }));
  expect(screen.getByRole('button')).toHaveTextContent('shoe extra');
  mock.user = { id: 'staff' };
  rerender(<App />);
  await waitFor(() => expect(screen.getByRole('button')).toHaveTextContent(/^staff$/));
  mock.user = null;
  rerender(<App />);
  await waitFor(() => expect(screen.getByRole('button')).toHaveTextContent(/^shoe extra$/));
});
