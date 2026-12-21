import { File } from 'node:buffer';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';
import AccountPage from '../../src/pages/AccountPage';
import OrderCard from '../../src/components/account/OrderCard';

const state = vi.hoisted(() => ({}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => state.auth }));
vi.mock('../../src/context/UserDataContext', () => ({ useUserData: () => state.data }));
vi.mock('../../src/context/CartContext', () => ({ useCart: () => state.cart }));
vi.mock('../../src/context/CompareContext', () => ({ useCompare: () => state.compare }));
vi.mock('../../src/context/CommerceContext', () => ({ useCommerce: () => state.commerce }));
vi.mock('../../src/services/supabase.ts', async (importOriginal) => ({
  ...(await importOriginal()),
  getSupabase: async () => state.client,
}));

const email = 'buyer@example.invalid';
const password = 'isolated-test-pass';
const member = { id: 'test-a', email, user_metadata: {} };
const ok = () => vi.fn().mockResolvedValue({ error: null });
const failure = { error: new Error('unavailable') };
const setup = () => {
  state.auth = {
    user: null,
    loading: false,
    cloudConfigured: true,
    signIn: ok(),
    signUp: ok(),
    reset: ok(),
    updatePassword: ok(),
    updateEmail: ok(),
    updateMetadata: ok(),
    resendVerification: ok(),
    signOut: ok(),
    deleteAccount: ok(),
    listMfaFactors: vi.fn().mockResolvedValue({ factors: [] }),
    enrollMfaTotp: ok(),
    verifyMfaTotp: ok(),
    unenrollMfaFactor: ok(),
  };
  state.data = {
    saveProfile: ok(),
    clearPersonalization: vi.fn(),
    flush: ok(),
    clearAuthenticatedState: vi.fn(),
  };
  state.cart = { count: 0 };
  state.compare = { count: 0 };
  state.commerce = { currency: 'USD', setCurrency: vi.fn() };
  state.client = null;
  state.orders = vi.fn(async () => Response.json({ orders: [] }));
  state.designs = vi.fn();
  state.asset = vi.fn();
  state.unexpected = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((path, options) => {
      if (path.startsWith('/api/customer-orders?')) return state.orders(path);
      if (path === '/api/customer-designs') return state.designs(options);
      if (path.startsWith('/api/private-file?')) return state.asset(path, options);
      state.unexpected.push(path);
      throw new Error('unexpected test request');
    }),
  );
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  );
};
beforeEach(setup);
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  expect(state.unexpected).toEqual([]);
});

function view(query = '') {
  return (
    <MemoryRouter initialEntries={['/account' + query]}>
      <LanguageProvider>
        <Routes>
          <Route path="/account" element={<AccountPage />} />
          <Route path="/checkout" element={<p>Checkout destination</p>} />
        </Routes>
      </LanguageProvider>
    </MemoryRouter>
  );
}
function account(section, owner = member) {
  state.auth.user = owner;
  return render(view('?section=' + section));
}
const input = (name, value) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));

test('account switches clear the previous owner’s profile, organization and unsaved contact data', async () => {
  const { rerender } = account('profile', {
    ...member,
    user_metadata: {
      first_name: 'First buyer',
      last_name: 'Surname',
      display_name: 'Buyer A',
      account_type: 'organization',
      organization_name: 'Team A',
      phone: '123',
    },
  });
  expect(await screen.findByLabelText('First name')).toHaveValue('First buyer');
  input('First name', 'Unsaved A');
  input('Phone number', '444');
  state.auth.user = {
    id: 'test-b',
    email: 'other@example.invalid',
    user_metadata: { first_name: 'Second buyer' },
  };
  state.data = { ...state.data, profile: {} };
  rerender(view('?section=profile'));
  expect(await screen.findByLabelText('First name')).toHaveValue('Second buyer');
  expect(screen.getByLabelText('Phone number')).toHaveValue('');
  expect(screen.getByLabelText('Display name')).toHaveValue('');
  expect(screen.queryByLabelText('Organization name')).toBeNull();
  click('Save profile');
  await screen.findByText('Profile saved.');
  expect(state.data.saveProfile).toHaveBeenCalledWith(
    expect.objectContaining({ firstName: 'Second buyer', phone: '', organizationName: '' }),
  );
});

test('the auth gate restores the session, validates credentials, retries verification, and returns to the requested checkout', async () => {
  state.auth.loading = true;
  const { rerender } = render(view('?mode=unknown&returnTo=%2Fcheckout'));
  expect(screen.getByText(/Restoring your session/)).toBeVisible();
  state.auth.loading = false;
  rerender(view());
  click('Continue');
  expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email address.');
  input('Email', 'Buyer@Example.Invalid');
  const passwordField = document.querySelector('[autocomplete=current-password]');
  click('Show password');
  expect(passwordField).toHaveAttribute('type', 'text');
  click('Hide password');
  expect(passwordField).toHaveAttribute('type', 'password');
  click('Continue');
  expect(screen.getByRole('alert')).toHaveTextContent(/at least 8/);
  fireEvent.change(passwordField, { target: { value: password } });
  state.auth.signIn.mockResolvedValueOnce({ error: new Error('Email not confirmed') });
  click('Continue');
  await screen.findByText('Verify your email');
  expect(state.auth.signIn).toHaveBeenCalledWith(email, password);
  state.auth.resendVerification.mockResolvedValueOnce(failure);
  click('Resend verification');
  await screen.findByText(/Something went wrong/);
  click('Resend verification');
  await screen.findByText(/Verification email sent again/);
  expect(state.auth.resendVerification).toHaveBeenCalledWith(email);
  click('Go to sign in');
  expect(passwordField).toHaveValue('');
  fireEvent.change(passwordField, { target: { value: password } });
  click('Continue');
  expect(await screen.findByText('Checkout destination')).toBeVisible();
});

test('forgot password normalizes email, rejects unsafe return links and supports a fresh password after recovery', async () => {
  const { unmount } = render(view('?returnTo=https%3A%2F%2Fother.invalid'));
  click('Forgot password?');
  expect(screen.queryByLabelText(/Show password/)).toBeNull();
  input('Email', 'Buyer@Example.Invalid');
  click('Continue');
  await screen.findByText(/secure reset link/);
  expect(state.auth.reset).toHaveBeenCalledWith(email);
  click('Sign in');
  click('Create account');
  click('Sign in');
  fireEvent.change(document.querySelector('[autocomplete=current-password]'), {
    target: { value: password },
  });
  state.auth.signIn.mockResolvedValueOnce(null);
  click('Continue');
  await screen.findByText('Signed in successfully.');
  expect(screen.queryByText('Checkout destination')).toBeNull();
  unmount();
  render(view('?mode=reset-password'));
  expect(screen.getByText('Choose a new password')).toBeVisible();
  expect(screen.queryByLabelText('Email')).toBeNull();
  fireEvent.change(document.querySelector('[autocomplete=new-password]'), {
    target: { value: password },
  });
  click('Continue');
  await screen.findByText('Password updated.');
  expect(state.auth.updatePassword).toHaveBeenCalledWith(password);
  expect(screen.getByLabelText('Email')).toBeVisible();
});

test.each([null, member])(
  'a verification callback clears the URL flag and shows the correct identity-specific result %#',
  async (owner) => {
    state.auth.user = owner;
    render(view('?verified=1&mode=signup'));
    const notice = await screen.findByText(/Email verified successfully/);
    expect(notice).toHaveTextContent(owner ? /account is ready/ : /Sign in with/);
    expect(screen.queryByLabelText('Full name')).toBeNull();
  },
);

function fillSignup() {
  input('Full name', '<Example> Buyer');
  input('Email', 'Buyer@Example.Invalid');
  fireEvent.change(document.querySelector('[autocomplete=new-password]'), {
    target: { value: password },
  });
  input('Confirm new password', password);
}
test('organization signup verifies required fields and sends only scoped metadata before verification', async () => {
  render(view('?mode=signup'));
  click('Create Account');
  expect(screen.getByRole('alert')).toHaveTextContent('Enter your full name.');
  input('Full name', 'Example Buyer');
  click(/Team & business/);
  click('Create Account');
  expect(screen.getByRole('alert')).toHaveTextContent('Enter the organization name.');
  input('Organization name', '<Test Club>');
  input(/Organization type/, 'school');
  fillSignup();
  input('Confirm new password', 'mismatch');
  click('Create Account');
  expect(screen.getByRole('alert')).toHaveTextContent('Passwords do not match.');
  input('Confirm new password', password);
  click('Create Account');
  await screen.findByText(/Check your email to verify/);
  expect(state.auth.signUp).toHaveBeenCalledWith(email, password, {
    fullName: 'Example Buyer',
    full_name: 'Example Buyer',
    first_name: 'Example',
    last_name: 'Buyer',
    display_name: 'Example Buyer',
    account_type: 'organization',
    organization_name: 'Test Club',
    organization_type: 'school',
  });
  expect(screen.getByText('Verify your email')).toBeVisible();
  click('Go to sign in');
  expect(screen.getByLabelText('Email')).toHaveValue(email);
});

test.each([true, false])(
  'personal registration handles local consent and only navigates with a returned session (%s)',
  async (cloud) => {
    state.auth.cloudConfigured = cloud;
    render(view('?mode=signup&returnTo=%2Fcheckout'));
    click(/Team & business/);
    click(/Personal account/);
    fillSignup();
    if (cloud) state.auth.signUp.mockResolvedValueOnce({ data: { session: {} } });
    else fireEvent.click(screen.getByRole('checkbox'));
    click('Create Account');
    await screen.findByText(cloud ? 'Checkout destination' : /Account created successfully/);
    const meta = state.auth.signUp.mock.calls[0][2];
    expect(meta).toMatchObject({
      organization_name: '',
      organization_type: '',
      account_type: 'customer',
    });
    if (cloud) expect(meta).not.toHaveProperty('registration_notice');
    else expect(meta.registration_notice).toBe(true);
  },
);

test('personal and team details, email changes and verification failures show accurate save feedback', async () => {
  account('profile');
  await screen.findByText('Personal details');
  state.auth.resendVerification.mockResolvedValueOnce(failure);
  click('Verify email');
  await screen.findByText(/Something went wrong/);
  click('Verify email');
  await screen.findByText(/Verification email sent/);
  expect(state.auth.resendVerification).toHaveBeenCalledWith(email);
  input('First name', '<New>');
  input('Last name', 'Buyer');
  input('Phone number', ' 123 ');
  click('Team / Business');
  input('Organization name', 'Team X');
  input(/Organization type/, 'federation');
  input('Account email', 'New@Example.Invalid');
  click('Save profile');
  await screen.findByText(/Check both email inboxes/);
  expect(state.auth.updateEmail).toHaveBeenCalledWith('new@example.invalid');
  expect(state.auth.updateMetadata).toHaveBeenCalledWith(
    expect.objectContaining({
      first_name: 'New',
      last_name: 'Buyer',
      phone: '123',
      display_name: 'New Buyer',
      account_type: 'organization',
      organization_name: 'Team X',
      organization_type: 'federation',
    }),
  );
  click('Personal');
  input('Display name', 'Alias');
  state.auth.updateEmail.mockResolvedValueOnce(failure);
  click('Save profile');
  await screen.findByText(/Something went wrong/);
  expect(state.data.saveProfile).toHaveBeenLastCalledWith(
    expect.objectContaining({
      accountType: 'customer',
      organizationName: '',
      organizationType: '',
      displayName: 'Alias',
    }),
  );
  input('Account email', email);
  click('Save profile');
  await screen.findByText('Profile saved.');
  state.auth.updateMetadata.mockResolvedValueOnce(failure);
  click('Save profile');
  await screen.findByText(/Something went wrong/);
  click('Team / Business');
  expect(screen.getByRole('combobox')).toHaveValue('club');
});

test('preferences expose real sync state, save size and communication opt-in, clear local history and sign out after a failed flush', async () => {
  state.data.profile = {
    preferred_size: 'M',
    preferred_language: 'ar',
    preferred_colors: ['blue'],
  };
  state.commerce.preferenceStatus = 'synced';
  const { rerender } = account('preferences');
  await screen.findByText('Synced');
  for (const [status, text] of [
    ['syncing', 'Synchronizing…'],
    ['offline', 'Saved locally — offline'],
    ['error', 'Saved locally — sync pending'],
    ['idle', 'Saved locally'],
  ]) {
    state.commerce.preferenceStatus = status;
    rerender(view());
    expect(screen.getByText(text)).toBeVisible();
  }
  input('Preferred size', 'XL');
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'LYD' } });
  expect(state.commerce.setCurrency).toHaveBeenCalledWith('LYD');
  click('Save preferences');
  await screen.findByText('Profile saved.');
  expect(state.data.saveProfile).toHaveBeenCalledWith(
    expect.objectContaining({ preferredSize: 'XL', marketingConsent: true }),
  );
  click('Clear personalization history');
  expect(state.data.clearPersonalization).toHaveBeenCalledOnce();
  click('Overview');
  expect(button('Overview')).toHaveAttribute('aria-current', 'page');
  state.data.flush.mockRejectedValueOnce(new Error('offline'));
  click('Sign out');
  await waitFor(() => expect(state.auth.signOut).toHaveBeenCalledOnce());
  expect(state.data.clearAuthenticatedState.mock.invocationCallOrder[0]).toBeLessThan(
    state.auth.signOut.mock.invocationCallOrder[0],
  );
});

test('a stale order lookup cannot cross account boundaries, and history retries keep snapshot pagination', async () => {
  let late;
  state.orders.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        late = resolve;
      }),
  );
  const { rerender } = account('orders');
  await screen.findByText('Loading orders…');
  state.orders.mockResolvedValueOnce(new Response(null, { status: 503 }));
  state.auth.user = { id: 'other-buyer', email: 'other@example.invalid' };
  rerender(view());
  await screen.findByText('We could not load your orders.');
  await act(async () =>
    late(Response.json({ orders: [{ user_id: 'test-a', order_number: 'A-private' }] })),
  );
  expect(screen.queryByText('A-private')).toBeNull();
  const history = (page, legacy = false, unavailable = false) =>
    Response.json({
      orders: [{ user_id: 'other-buyer', order_number: 'B-page-' + page, order_items: [] }],
      total: 25,
      page,
      snapshot: 25,
      legacy,
      hasLegacy: true,
      unavailable,
    });
  state.orders
    .mockResolvedValueOnce(history(1, false, true))
    .mockResolvedValueOnce(history(2))
    .mockResolvedValueOnce(history(1))
    .mockResolvedValueOnce(history(1, true));
  click('Retry');
  await screen.findByText(/Cloud synchronization is temporarily unavailable/);
  expect(button('Previous')).toBeDisabled();
  click('Next');
  await screen.findByText('B-page-2');
  expect(state.orders).toHaveBeenLastCalledWith('/api/customer-orders?page=2&snapshot=25');
  expect(button('Next')).toBeDisabled();
  click('Previous');
  await screen.findByText('B-page-1');
  click('Earlier orders');
  await screen.findByText('Current orders');
  expect(state.orders).toHaveBeenLastCalledWith('/api/customer-orders?page=1&legacy=1');
  click('Current orders');
  await screen.findByText('No orders yet.');
});

test('a local Arabic history card distinguishes merchandise from final charges and escapes the order link', () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  const card = (changes) => (
    <MemoryRouter>
      <LanguageProvider>
        <OrderCard
          order={{
            createdAt: '2026-09-01',
            syncState: 'local-only',
            shippingQuoteRequired: true,
            ...changes,
          }}
        />
      </LanguageProvider>
    </MemoryRouter>
  );
  const { rerender } = render(
    card({
      orderNumber: 'A / B',
      total: 22,
      items: [
        { sku: 'blue', quantity: 1, name: 'Blue' },
        { id: 'red', quantity: 2, name: 'Red' },
      ],
    }),
  );
  expect(screen.getByText('طلب محلي')).toBeVisible();
  expect(screen.getByText('قيمة المنتجات فقط')).toBeVisible();
  expect(screen.getByText(/1 × Blue/)).toBeVisible();
  expect(screen.getByRole('link')).toHaveAttribute('href', '/order-tracking/A%20%2F%20B');
  rerender(card({}));
  expect(screen.getByText('0.00')).toBeVisible();
  expect(screen.queryByRole('listitem')).toBeNull();
});

test('saved drafts require confirmation and scoped deletion, with stale responses discarded on owner switch', async () => {
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  vi.stubGlobal('confirm', confirm);
  state.designs
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        designs: [
          { id: 'native-a', version: 2, name: 'A design' },
          { id: 'legacy-b', name: 'Earlier design' },
        ],
      }),
    )
    .mockResolvedValueOnce(Response.json({ ok: false }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ ok: false }));
  const { rerender } = account('saved');
  await screen.findByText(/A design/);
  expect(screen.getByText(/Earlier design/)).toHaveTextContent('Version 1');
  click('Delete draft');
  expect(state.designs).toHaveBeenCalledOnce();
  click('Delete draft');
  await screen.findByText(/Could not load your designs/);
  click('Delete draft');
  await waitFor(() => expect(screen.queryByText(/A design/)).toBeNull());
  const options = state.designs.mock.calls[2][0];
  expect(options.headers['X-Shababuna-Account']).toBe('test-a');
  expect(JSON.parse(options.body)).toEqual({ id: 'native-a', version: 2, action: 'remove' });
  state.auth.user = { id: 'new-owner' };
  rerender(view());
  await screen.findByText(/Could not load your designs/);
  expect(screen.queryByText(/Earlier design/)).toBeNull();
});

test('switching owner clears authenticator enrollment, password draft, private exports and errors', async () => {
  state.auth.enrollMfaTotp.mockResolvedValueOnce({
    id: 'sample-factor',
    totp: { secret: 'isolated QR sample', qr_code: 'data:image/png;base64,AA==' },
  });
  const { rerender } = account('security');
  await screen.findByText('Add authenticator');
  input('New password', 'sample-new-password');
  click('Add authenticator');
  await screen.findByText('isolated QR sample');
  expect(screen.getByAltText('Authenticator QR code')).toBeVisible();
  input('Six-digit code', 'a1234');
  expect(button('Verify and enable')).toBeDisabled();
  fireEvent.submit(screen.getByLabelText('Six-digit code').form);
  expect(state.auth.verifyMfaTotp).not.toHaveBeenCalled();
  state.auth.user = { id: 'other', email: 'other@example.invalid' };
  rerender(view());
  await screen.findByText('Add authenticator');
  expect(screen.queryByText('isolated QR sample')).toBeNull();
  expect(screen.getByLabelText('New password')).toHaveValue('');
});

test('authenticator enrolment, retry, removal confirmation, global signout and account deletion denial stay isolated', async () => {
  const approve = vi.fn().mockReturnValueOnce(false).mockReturnValue(true);
  vi.stubGlobal('confirm', approve);
  state.auth.listMfaFactors
    .mockRejectedValueOnce({ message: 'No factors available' })
    .mockResolvedValueOnce({
      factors: [{ id: 'm1', status: 'verified', friendly_name: 'Fixture phone' }],
      aal: { currentLevel: 'aal2' },
    });
  state.auth.enrollMfaTotp
    .mockRejectedValueOnce(new Error('Cannot enroll'))
    .mockResolvedValueOnce({ id: 'cancel' })
    .mockResolvedValueOnce({ id: 'm1', totp: { secret: 'fixture' } });
  state.auth.verifyMfaTotp.mockRejectedValueOnce({ message: 'Try another code' });
  state.auth.unenrollMfaFactor.mockRejectedValueOnce('Remove denied');
  account('security');
  await screen.findByText('No factors available');
  click('Add authenticator');
  await screen.findByText('Cannot enroll');
  click('Add authenticator');
  await screen.findByText('Scan and verify');
  click('Cancel');
  click('Add authenticator');
  await screen.findByText('fixture');
  input('Six-digit code', '123-4567');
  click('Verify and enable');
  await screen.findByText('Try another code');
  click('Verify and enable');
  await screen.findByText('AAL2');
  expect(state.auth.verifyMfaTotp).toHaveBeenCalledWith('m1', '123456');
  click('Remove');
  expect(state.auth.unenrollMfaFactor).not.toHaveBeenCalled();
  click('Remove');
  await screen.findByText('Remove denied');
  click('Remove');
  await screen.findByText('AAL1');
  expect(screen.queryByText('Fixture phone')).toBeNull();
  click('Sign out all devices');
  expect(state.auth.signOut).toHaveBeenCalledWith('global');
  approve.mockReturnValueOnce(false);
  click('Delete account');
  expect(state.auth.deleteAccount).not.toHaveBeenCalled();
  state.auth.deleteAccount.mockRejectedValueOnce(new Error('Denied'));
  click('Delete account');
  await screen.findByText(/Something went wrong/);
  expect(state.auth.deleteAccount).toHaveBeenCalledOnce();
});

test('private export download uses the authenticated request and clears the prior owner’s export on switch', async () => {
  const row = { id: '1', created_at: '2026-01-01', status: 'ready', export_asset_id: 'file/x' };
  const list = vi
    .fn()
    .mockResolvedValueOnce({ data: [row, { id: '2', status: 'pending' }] })
    .mockResolvedValueOnce({ data: [row] })
    .mockResolvedValueOnce({ data: [] });
  const db = {
    from: () => db,
    select: () => db,
    order: () => db,
    limit: list,
    rpc: ok(),
    auth: { getSession: vi.fn(async () => ({ data: { session: { access_token: 'test-only' } } })) },
  };
  state.client = db;
  state.asset
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ url: 'https://example.invalid/local' }));
  const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const { rerender } = account('security');
  await screen.findByText('pending');
  click('Download');
  await screen.findByText(/Something went wrong/);
  click('Request data export');
  await screen.findByText('Privacy export requested.');
  expect(db.rpc).toHaveBeenCalledWith('request_my_privacy_export');
  click('Download');
  await waitFor(() => expect(download).toHaveBeenCalledOnce());
  expect(state.asset).toHaveBeenCalledWith('/api/private-file?assetId=file%2Fx', {
    headers: { Authorization: 'Bearer test-only' },
    cache: 'no-store',
  });
  state.auth.user = { id: 'other' };
  rerender(view());
  await waitFor(() => expect(list).toHaveBeenCalledTimes(3));
  expect(screen.queryByText('Download')).toBeNull();
  state.client = null;
  click('Request data export');
  await waitFor(() => expect(button('Request data export')).toBeEnabled());
  expect(screen.queryByText('Privacy export requested.')).toBeNull();
});

const avatar = 'data:image/jpeg;base64,/9j/';
function photoInput(input) {
  const bitmap = { width: 2100, height: 1400, close: vi.fn() };
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => bitmap),
  );
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillRect: vi.fn(),
    drawImage,
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(avatar);
  const valid = new File([new Uint8Array([255, 216, 255])], 'phone.jpg', { type: 'image/jpeg' });
  return {
    bitmap,
    drawImage,
    valid,
    choose: (...files) => fireEvent.change(input, { target: { files } }),
  };
}

test('registration photo stays in the preview and never enters signup metadata', async () => {
  render(view('?mode=signup'));
  const { choose, valid, bitmap } = photoInput(document.querySelector('input[type=file]'));
  choose();
  choose(new File(['x'], 'x.txt', { type: 'text/plain' }));
  await screen.findByText(/Choose a JPG/);
  choose(new File(['broken'], 'x.jpg', { type: 'image/jpeg' }));
  await screen.findByText(/not a valid image/);
  choose(valid);
  expect(await screen.findByAltText('Profile preview')).toHaveAttribute('src', avatar);
  expect(bitmap.close).toHaveBeenCalledOnce();
  click('Remove');
  expect(screen.queryByAltText('Profile preview')).toBeNull();
  choose(valid);
  await screen.findByAltText('Profile preview');
  fillSignup();
  click('Create Account');
  await screen.findByText(/Check your email to verify/);
  expect(JSON.stringify(state.auth.signUp.mock.calls)).not.toContain(avatar);
});

test('profile photo writes recover from storage and metadata failure without losing a previously saved photo', async () => {
  account('profile', { ...member, email_confirmed_at: '2026-01-01' });
  await screen.findByText('Email verified');
  const { choose, valid } = photoInput(screen.getByLabelText('Choose profile photo'));
  choose();
  choose(new File(['invalid'], 'x.png', { type: 'image/png' }));
  await screen.findByText(/Choose a valid photo/);
  state.data.saveProfile.mockRejectedValueOnce(new Error('storage unavailable'));
  state.auth.updateMetadata.mockResolvedValueOnce(failure);
  choose(valid);
  await screen.findByText(/Something went wrong/);
  expect(screen.queryByText('Remove profile photo')).toBeNull();
  choose(valid);
  await screen.findByText(/Profile photo updated/);
  expect(state.auth.updateMetadata).toHaveBeenCalledWith({ avatar_url: avatar });
  state.data.saveProfile.mockRejectedValueOnce(new Error('storage unavailable'));
  state.auth.updateMetadata.mockRejectedValueOnce(new Error('sync unavailable'));
  click('Remove profile photo');
  await screen.findByText(/Something went wrong/);
  expect(button('Remove profile photo')).toBeEnabled();
  click('Remove profile photo');
  await screen.findByText(/Profile photo removed/);
  expect(state.auth.updateMetadata).toHaveBeenLastCalledWith({ avatar_url: null });
  expect(screen.queryByText('Remove profile photo')).toBeNull();
});

test('all twenty account records are reachable and a failed retry stays on the partial legacy snapshot', async () => {
  const block = Promise.withResolvers();
  const row = (id) => ({ id, user_id: member.id, order_number: 'HISTORY-' + id, order_items: [] });
  const history = (page, orders, unavailable = 0) =>
    Response.json({
      page,
      orders,
      unavailable,
      total: 23,
      snapshot: 23,
      legacy: true,
      hasLegacy: true,
    });
  state.orders
    .mockResolvedValueOnce(Response.json({ orders: [], hasLegacy: true }))
    .mockResolvedValueOnce(
      history(
        1,
        Array.from({ length: 20 }, (_, i) => row(i + 1)),
      ),
    )
    .mockResolvedValueOnce(history(2, [row(21)], 2))
    .mockImplementationOnce(() => block.promise)
    .mockResolvedValueOnce(history(2, [row(21), row(22), row(23)]));
  account('orders');
  await screen.findByText('Earlier orders');
  click('Earlier orders');
  await screen.findByText('HISTORY-1');
  for (let n = 1; n <= 20; ++n) {
    expect(screen.getByText('HISTORY-' + n)).toBeVisible();
  }
  click('Next');
  await screen.findByText('HISTORY-21');
  const path = '/api/customer-orders?page=2&snapshot=23&legacy=1';
  expect(state.orders).toHaveBeenLastCalledWith(path);
  click('Retry');
  expect(button('Retrying…')).toBeDisabled();
  expect(button('Previous')).toBeDisabled();
  expect(button('Current orders')).toBeDisabled();
  expect(screen.getByText('HISTORY-21')).toBeVisible();
  expect(state.orders).toHaveBeenLastCalledWith(path);
  await act(async () => block.resolve(new Response(null, { status: 503 })));
  await screen.findByText('We could not load your orders.');
  click('Retry');
  await screen.findByText('HISTORY-23');
  expect(state.orders).toHaveBeenLastCalledWith(path);
  expect(button('Previous')).toBeEnabled();
  expect(button('Current orders')).toBeEnabled();
});

test('a partial empty account page is not presented as a new customer without orders', async () => {
  state.orders.mockResolvedValueOnce(
    Response.json({ orders: [], unavailable: 1, total: 1, snapshot: 1, page: 1 }),
  );
  account('orders');
  await screen.findByText('Retry');
  expect(screen.queryByText('No orders yet.')).toBeNull();
  click('Retry');
  await screen.findByText('No orders yet.');
  expect(state.orders).toHaveBeenLastCalledWith('/api/customer-orders?page=1&snapshot=1');
});
