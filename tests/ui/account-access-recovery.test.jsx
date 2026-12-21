import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { useState } from 'react';
import SecuritySection from '../../src/pages/account/SecuritySection';
import ProfileSection from '../../src/pages/account/ProfileSection';
import MfaSecurityPanel from '../../src/components/account/MfaSecurityPanel';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { CartProvider, useCart } from '../../src/context/CartContext';
import CartDrawer from '../../src/components/layout/CartDrawer';
import MainHeader from '../../src/components/layout/MainHeader';
import SearchOverlay from '../../src/components/layout/SearchOverlay';
import { STORAGE_KEYS } from '../../src/config';

const pick = (value) => value.en;
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: null, loading: false }),
}));
vi.mock('../../src/context/CatalogContext', () => {
  const products = [
    {
      id: 'sample-one',
      slug: 'sample-collection',
      brand: 'Trialmark',
      quoteOnly: true,
      category: 'equipment',
    },
  ];
  return {
    useCatalog: () => ({
      products,
      status: 'ready',
      readyToShipProducts: () => [],
      capabilities: {},
      getProduct: (id) => products.find((item) => item.id === id),
    }),
  };
});
vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({ countryCode: 'LY', currency: 'USD', usdToLydRate: 9 }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  window.history.replaceState(null, '', '/');
});

it('only sends one account change for native submissions while the earlier one is awaiting confirmation', async () => {
  const request = Promise.withResolvers();
  const updatePassword = vi
    .fn()
    .mockReturnValueOnce(request.promise)
    .mockResolvedValueOnce({ data: { user: { id: 'local' } } });
  render(<SecuritySection auth={{ updatePassword }} lang="en" pick={pick} />);
  const input = screen.getByLabelText('New password');
  const button = screen.getByRole('button', { name: 'Update password' });
  fireEvent.change(input, { target: { value: 'local-sample' } });
  fireEvent.submit(input.form);
  expect(button).toBeDisabled();
  fireEvent.submit(input.form);
  expect(updatePassword).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Password changed.')).toBeNull();
  await act(async () => request.resolve({ data: null, error: new Error('network unavailable') }));
  expect(button).toBeEnabled();
  expect(input).toHaveValue('local-sample');
  fireEvent.click(button);
  await screen.findByText('Password changed.');
  expect(updatePassword).toHaveBeenCalledTimes(2);
  expect(input).toHaveValue('');
});

it('does not present a successful account operation or call a different adapter while capabilities are missing', async () => {
  const confirm = vi.fn(() => true);
  vi.stubGlobal('confirm', confirm);
  const change = vi.fn();
  const auth = { updatePassword: change };
  const signOut = vi.fn();
  const { rerender } = render(<SecuritySection auth={auth} lang="en" pick={pick} />);
  fireEvent.click(screen.getByRole('button', { name: 'Sign out all devices' }));
  fireEvent.click(screen.getByRole('button', { name: 'Delete account' }));
  expect(confirm).toHaveBeenCalledWith('Permanently delete this account?');
  expect(change).not.toHaveBeenCalled();
  expect(screen.queryByRole('status')).toBeNull();
  rerender(<SecuritySection auth={{ ...auth, signOut }} lang="en" pick={pick} />);
  expect(signOut).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Sign out all devices' }));
  expect(signOut).toHaveBeenCalledExactlyOnceWith('global');
});

it('keeps a rejected enrollment at its original assurance level and allows a clean retry', async () => {
  const enrollMfaTotp = vi
    .fn()
    .mockRejectedValueOnce(undefined)
    .mockResolvedValueOnce({ id: 'trial' });
  const verifyMfaTotp = vi.fn();
  render(
    <MfaSecurityPanel auth={{ cloudConfigured: true, enrollMfaTotp, verifyMfaTotp }} pick={pick} />,
  );
  const start = await screen.findByRole('button', {
    name: 'Add authenticator',
  });
  fireEvent.click(start);
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Something went wrong. Please try again.',
  );
  expect(screen.getByText('AAL1')).toBeInTheDocument();
  expect(screen.queryByLabelText('Six-digit code')).toBeNull();
  expect(start).toBeEnabled();
  fireEvent.click(start);
  expect(await screen.findByLabelText('Six-digit code')).toHaveValue('');
  expect(screen.getByRole('button', { name: 'Verify and enable' })).toBeDisabled();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(verifyMfaTotp).not.toHaveBeenCalled();
});

it('preserves the name of an older organization profile when selecting a type for the first time', () => {
  const save = vi.fn();
  function Account() {
    const [profile, setProfile] = useState({
      accountType: 'organization',
      organizationName: 'Test team',
    });
    return (
      <ProfileSection
        profile={profile}
        setProfile={setProfile}
        pick={pick}
        lang="en"
        auth={{}}
        accountEmail="fixture@example.invalid"
        busy={false}
        save={(event) => {
          event.preventDefault();
          save(profile);
        }}
      />
    );
  }
  render(<Account />);
  const kind = screen.getByRole('combobox', { name: 'Organization type' });
  expect(kind).toHaveValue('club');
  expect(save).not.toHaveBeenCalled();
  fireEvent.change(kind, { target: { value: 'school' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
  expect(save).toHaveBeenCalledExactlyOnceWith({
    accountType: 'organization',
    organizationName: 'Test team',
    organizationType: 'school',
  });
});

function page(body) {
  localStorage.setItem(STORAGE_KEYS.language, 'en');
  return (
    <MemoryRouter initialEntries={['/shop']}>
      <LanguageProvider>{body}</LanguageProvider>
    </MemoryRouter>
  );
}
it('closes the shopping bag and releases scrolling after opening from a focused vector icon', async () => {
  function Bag() {
    const cart = useCart();
    return (
      <>
        <svg role="button" tabIndex="0" aria-label="Open shopping bag" onClick={cart.openDrawer} />
        {cart.hydrated && <CartDrawer />}
      </>
    );
  }
  const initialOverflow = document.body.style.overflow;
  render(
    page(
      <CartProvider>
        <Bag />
      </CartProvider>,
    ),
  );
  await screen.findByRole('dialog', { hidden: true });
  const trigger = screen.getByRole('button', { name: 'Open shopping bag' });
  trigger.focus();
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  expect(screen.getByRole('dialog')).toHaveFocus();
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(document.body.style.overflow).toBe(initialOverflow);
});

it('cancels a pending header repaint when the host unmounts during a burst of scroll events', () => {
  const request = vi.fn(() => 19);
  const cancel = vi.fn();
  vi.stubGlobal('requestAnimationFrame', request);
  vi.stubGlobal('cancelAnimationFrame', cancel);
  const { unmount } = render(page(<MainHeader />));
  fireEvent.scroll(window);
  fireEvent.scroll(window);
  expect(request).toHaveBeenCalledOnce();
  unmount();
  expect(cancel).toHaveBeenCalledExactlyOnceWith(19);
  fireEvent.scroll(window);
  expect(request).toHaveBeenCalledOnce();
});

it('retains a quote-only result and correct destination when the media and localized title are absent', () => {
  function Finder() {
    const [open, setOpen] = useState(true);
    const route = useLocation();
    return (
      <>
        <SearchOverlay open={open} onClose={() => setOpen(false)} />
        <output>{route.pathname}</output>
      </>
    );
  }
  render(page(<Finder />));
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: 'Trialmark' },
  });
  const offer = screen.getByText('Price on request').closest('a');
  expect(offer).toHaveAttribute('href', '/products/sample-collection');
  expect(within(offer).getByRole('img', { name: 'Image unavailable' })).toHaveTextContent(
    'Media coming soon',
  );
  expect(offer.querySelector('img')).toBeNull();
  expect(offer).not.toHaveTextContent(/USD|LYD|NaN/);
  fireEvent.click(offer);
  expect(screen.getByRole('status')).toHaveTextContent('/products/sample-collection');
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each([null, {}, { message: ' ' }, { message: 0 }])(
  'uses the Arabic recovery text when an authenticator list error has no readable details (%j)',
  async (error) => {
    const auth = { cloudConfigured: true, listMfaFactors: vi.fn().mockRejectedValue(error) };
    render(<MfaSecurityPanel auth={auth} pick={(text) => text.ar} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('حدث خطأ ما. حاول مرة أخرى.');
    expect(screen.getByText('AAL1')).toBeInTheDocument();
    expect(screen.queryByRole('article')).toBeNull();
  },
);
