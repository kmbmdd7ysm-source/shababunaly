import { File as Photo } from 'node:buffer';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { LanguageProvider } from '../../src/context/LanguageContext';
import AccountPage from '../../src/pages/AccountPage';
import Avatar from '../../src/components/common/Avatar';
import ShippingQuote from '../../src/components/account/ShippingQuote';
import SpecialRequestsSection from '../../src/components/account/SpecialRequestsSection';
import OrganizationWorkspace from '../../src/components/account/OrganizationWorkspace';

// The payment configuration is read at module import. No provider is contacted.
const boundary = vi.hoisted(() => {
  vi.stubEnv('VITE_LIBYAN_BANK_CARD_PROVIDER', 'test');
  vi.stubEnv('VITE_LIBYAN_BANK_CARD_CHECKOUT_API_BASE', '/test');
  vi.stubEnv('VITE_PAYMENTS_PROVIDER', 'test');
  vi.stubEnv('VITE_PAYMENTS_PUBLISHABLE_KEY', 'test');
  vi.stubEnv('VITE_CHECKOUT_API_BASE', '/test');
  return {};
});
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => boundary.auth }));
vi.mock('../../src/context/UserDataContext', () => ({ useUserData: () => boundary.data }));
vi.mock('../../src/context/CommerceContext', () => ({ useCommerce: () => ({ currency: 'USD' }) }));
vi.mock('../../src/context/CartContext', () => ({ useCart: () => ({ count: 0 }) }));
vi.mock('../../src/context/CompareContext', () => ({ useCompare: () => ({ count: 0 }) }));
vi.mock('../../src/services/supabase', async (original) => ({
  ...(await original()),
  getSupabase: async () => boundary.client,
}));

// Fixtures represent the rows visible to the current user after database filtering.
function clientFor(rows) {
  return {
    rpc: vi.fn().mockResolvedValue({ data: null, error: null }),
    from: vi.fn((table) => {
      const result = { data: rows[table] ?? [], error: null };
      const query = {
        select: () => query,
        eq: () => query,
        or: () => query,
        in: () => query,
        order: () => (table === 'special_requests' ? Promise.resolve(result) : query),
        limit: async () => result,
      };
      return query;
    }),
  };
}
const oldPhoto = 'https://example.invalid/original.jpg';
const newPhoto = 'data:image/jpeg;base64,/9j/';
const email = 'buyer@example.invalid';
const change = (control, value) => fireEvent.change(control, { target: { value } });
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const label = (name) => screen.getByLabelText(name);
const load = (element, route = '/account') => (
  <MemoryRouter initialEntries={[route]}>
    <LanguageProvider>{element}</LanguageProvider>
  </MemoryRouter>
);
const post = vi.fn();
const unexpected = [];
beforeEach(() => {
  boundary.auth = {
    user: { id: 'buyer', email, user_metadata: {} },
    cloudConfigured: true,
    signIn: vi.fn(),
    signOut: vi.fn(),
    updateEmail: vi.fn().mockResolvedValue({}),
    updateMetadata: vi.fn().mockResolvedValue({}),
  };
  boundary.data = {
    profile: { avatar_url: oldPhoto },
    saveProfile: vi.fn().mockResolvedValue({}),
    clearAuthenticatedState: vi.fn(),
  };
  boundary.rows = { organization_members: [{ organization_id: 'club' }] };
  boundary.client = clientFor(boundary.rows);
  post.mockImplementation(async (path) => {
    if (path.startsWith('/api/customer-orders?')) return Response.json({ orders: [] });
    unexpected.push(path);
    throw new Error('Unexpected buyer request');
  });
  vi.stubGlobal('fetch', post);
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
  expect(unexpected.splice(0)).toEqual([]);
});
afterAll(() => vi.unstubAllEnvs());

it('restores the image on a new source after falling back to the anonymous avatar', () => {
  const view = render(load(<Avatar src={oldPhoto} size="compact" />));
  const avatar = screen.getByRole('img', { name: 'User profile photo' });
  const image = avatar.querySelector('img');
  expect(image).toHaveAttribute('width', '48');
  expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
  fireEvent.error(image);
  expect(avatar).toHaveTextContent('•');
  view.rerender(load(<Avatar src={newPhoto} name="Sara Ali" />));
  expect(avatar.querySelector('img')).toHaveAttribute('src', newPhoto);
  fireEvent.error(avatar.querySelector('img'));
  expect(avatar).toHaveTextContent('SA');
});

function imageBrowser() {
  const decode = vi.fn().mockResolvedValue({ width: 1600, height: 800, close: vi.fn() });
  vi.stubGlobal('createImageBitmap', decode);
  const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(newPhoto);
  return { decode, encode };
}
const jpeg = (name = 'photo.jpg') =>
  new Photo([Uint8Array.of(255, 216, 255)], name, { type: 'image/jpeg' });
const choose = (input, ...files) => fireEvent.change(input, { target: { files } });
const signup = () => {
  boundary.auth.user = null;
  render(load(<AccountPage />, '/account?mode=signup'));
  return label(/Profile photo \(optional\)/);
};

it('clears the signup preview after a processing failure and lets the buyer select a replacement', async () => {
  const { encode } = imageBrowser();
  const input = signup();
  click('Show password');
  expect(label('Confirm new password')).toHaveAttribute('type', 'text');
  click('Hide password');
  expect(label('Confirm new password')).toHaveAttribute('type', 'password');
  choose(input, jpeg());
  expect(await screen.findByAltText('Profile preview')).toHaveAttribute('src', newPhoto);
  encode.mockImplementationOnce(() => {
    throw new Error('Canvas unavailable');
  });
  choose(input, jpeg('second.jpg'));
  expect(await screen.findByRole('alert')).toHaveTextContent('This file is not a valid image.');
  expect(screen.queryByAltText('Profile preview')).toBeNull();
  expect(input).toHaveValue('');
  choose(input, jpeg('retry.jpg'));
  expect(await screen.findByAltText('Profile preview')).toHaveAttribute('src', newPhoto);
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([true, false])(
  'keeps the newer photo when an earlier encode finishes late (failure %s)',
  async (fails) => {
    const { decode, encode } = imageBrowser();
    const pending = Promise.withResolvers();
    decode.mockReturnValueOnce(pending.promise);
    const input = signup();
    choose(input, jpeg('first.jpg'));
    await waitFor(() => expect(decode).toHaveBeenCalledOnce());
    choose(input, jpeg('preferred.jpg'));
    const preview = await screen.findByAltText('Profile preview');
    if (fails)
      encode.mockImplementationOnce(() => {
        throw new Error('Encoder failed');
      });
    else encode.mockReturnValueOnce('data:image/jpeg;base64,/9j/AA==');
    const close = vi.fn();
    await act(async () => {
      pending.resolve({ width: 24, height: 24, close });
    });
    expect(close).toHaveBeenCalledOnce();
    expect(preview).toHaveAttribute('src', newPhoto);
    expect(input.files[0].name).toBe('preferred.jpg');
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

it('ignores an invalid file superseded during the header read', async () => {
  const { decode } = imageBrowser();
  const input = signup();
  choose(input, new Photo(['bad'], 'invalid.jpg', { type: 'image/jpeg' }));
  choose(input, jpeg('replacement.jpg'));
  expect(await screen.findByAltText('Profile preview')).toHaveAttribute('src', newPhoto);
  expect(decode).toHaveBeenCalledOnce();
  expect(input.files[0].name).toBe('replacement.jpg');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('focuses a rejected email but drops queued focus when the form goes away', async () => {
  boundary.auth.user = null;
  const frames = [];
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false })),
  );
  vi.stubGlobal('requestAnimationFrame', (callback) => frames.push(callback));
  const view = render(load(<AccountPage />));
  const field = label('Email');
  field.scrollIntoView = vi.fn();
  change(field, 'buyer@local');
  change(label(/^Password/), 'sample-pass');
  click('Continue');
  expect(screen.getByRole('alert')).toHaveTextContent('Enter a valid email address.');
  act(() => frames.shift()(0));
  expect(field).toHaveFocus();
  expect(field.scrollIntoView).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });
  click('Continue');
  view.unmount();
  act(() => frames.shift()(16));
  expect(field.scrollIntoView).toHaveBeenCalledOnce();
  expect(boundary.auth.signIn).not.toHaveBeenCalled();
});

it('does not offer verification for a credential mismatch', async () => {
  boundary.auth.user = null;
  boundary.auth.signIn.mockResolvedValueOnce({ error: new Error('invalid credentials') });
  render(load(<AccountPage />));
  change(label('Email'), email);
  change(label(/^Password/), 'sample-pass');
  click('Continue');
  expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
  expect(screen.queryByText('Verify your email')).toBeNull();
});

function CurrentRoute() {
  const location = useLocation();
  return <span>{location.pathname + location.search}</span>;
}

it('preserves the return destination between account sections and lets a member add an email', async () => {
  delete boundary.auth.user.email;
  const view = () =>
    load(
      <>
        <AccountPage />
        <CurrentRoute />
      </>,
      '/account?returnTo=%2Fcart',
    );
  const page = render(view());
  click('Profile');
  expect(await screen.findByLabelText('Account email')).toHaveValue('');
  expect(screen.getByText('/account?returnTo=%2Fcart&section=profile')).toBeInTheDocument();
  click('Team / Business');
  click('Personal');
  // A profile refresh can restore team membership without specifying an organization type.
  boundary.data.profile = { ...boundary.data.profile, account_type: 'organization' };
  page.rerender(view());
  expect(button('Team / Business')).toHaveAttribute('aria-pressed', 'true');
  expect(label('Organization type')).toHaveValue('club');
  change(label('Account email'), 'Buyer@example.invalid');
  change(label('Organization name'), 'Academy');
  click('Save profile');
  expect(await screen.findByText(/Check both email inboxes/)).toBeVisible();
  expect(boundary.auth.updateEmail).toHaveBeenCalledWith(email);
  expect(boundary.data.saveProfile).toHaveBeenCalledWith(
    expect.objectContaining({ organizationName: 'Academy', organizationType: 'club' }),
  );
  click('Overview');
  expect(screen.getByText('/account?returnTo=%2Fcart')).toBeInTheDocument();
  click('Sign out');
  expect(boundary.data.clearAuthenticatedState).toHaveBeenCalledBefore(boundary.auth.signOut);
});

const profile = async () => {
  render(load(<AccountPage />));
  click('Profile');
  await screen.findByText('Personal details');
  return label('Choose profile photo');
};
const avatarSource = () =>
  screen.getByRole('img', { name: /profile photo/ }).querySelector('img')?.src;

it.each([
  ['missing storage', null, 'Something went wrong.'],
  ['both rejected', new Error('failed to fetch'), 'The account service could not be reached.'],
  ['no storage reason', undefined, 'Your session expired.'],
])('restores the previous photo when replacement fails with %s', async (_case, reason, message) => {
  imageBrowser();
  if (reason === null) delete boundary.data.saveProfile;
  else boundary.data.saveProfile.mockRejectedValueOnce(reason);
  boundary.auth.updateMetadata.mockRejectedValueOnce(new Error('session expired'));
  const input = await profile();
  choose(input, jpeg());
  expect(await screen.findByRole('status')).toHaveTextContent(message);
  expect(avatarSource()).toBe(oldPhoto);
  expect(input).toBeEnabled();
  if (reason === null) expect(boundary.auth.updateMetadata).not.toHaveBeenCalled();
  else expect(boundary.auth.updateMetadata).toHaveBeenCalledWith({ avatar_url: newPhoto });
});

it('keeps a durably saved replacement if metadata replication rejects', async () => {
  imageBrowser();
  boundary.auth.updateMetadata.mockRejectedValueOnce(new Error('session expired'));
  choose(await profile(), jpeg());
  expect(await screen.findByText(/Profile photo updated/)).toBeVisible();
  expect(boundary.data.saveProfile).toHaveBeenCalledWith(
    expect.objectContaining({ avatarUrl: newPhoto, avatar_url: newPhoto }),
  );
  expect(avatarSource()).toBe(newPhoto);
});

it.each(['returned', 'rejected'])(
  'restores a failed removal when the metadata error is %s',
  async (mode) => {
    const error = new Error('session expired');
    boundary.data.saveProfile.mockRejectedValueOnce(undefined);
    if (mode === 'returned') boundary.auth.updateMetadata.mockResolvedValueOnce({ error });
    else boundary.auth.updateMetadata.mockRejectedValueOnce(error);
    await profile();
    click('Remove profile photo');
    expect(await screen.findByText(/Your session expired/)).toBeVisible();
    expect(avatarSource()).toBe(oldPhoto);
    expect(button('Remove profile photo')).toBeEnabled();
    click('Remove profile photo');
    await screen.findByText(/Profile photo removed/);
    expect(avatarSource()).toBeUndefined();
    expect(boundary.auth.updateMetadata).toHaveBeenLastCalledWith({ avatar_url: null });
  },
);

it.each(['profile', 'metadata'])(
  'removes a photo with only the %s writer available',
  async (store) => {
    if (store === 'profile') delete boundary.auth.updateMetadata;
    else delete boundary.data.saveProfile;
    await profile();
    click('Remove profile photo');
    await screen.findByText(/Profile photo removed/);
    expect(avatarSource()).toBeUndefined();
    const writer = boundary.data.saveProfile || boundary.auth.updateMetadata;
    expect(writer).toHaveBeenCalledWith(expect.objectContaining({ avatar_url: null }));
  },
);

const order = 'SHB-20261201-0000001';
const current = {
  reference: 'Q-3',
  status: 'ACCEPTED',
  shipping: 440,
  total: 3040,
  minDays: 2,
  maxDays: 4,
};
const quoteResponse = (history, overrides = {}) =>
  Response.json({
    number: order,
    merchandise: 2600,
    currency: 'USD',
    bankAvailable: false,
    payable: false,
    history,
    ...overrides,
  });
const quoteView = (refreshOrder, number = order) =>
  load(
    <ShippingQuote number={number} accountId={null} accessToken="" refreshOrder={refreshOrder} />,
  );

it('rejects mismatched and malformed guest responses, then shows past prices separately without enabling bank payment', async () => {
  const refresh = vi.fn();
  post
    .mockResolvedValueOnce(quoteResponse([current], { number: 'SHB-20261201-0000002' }))
    .mockResolvedValueOnce(quoteResponse({ offer: current }))
    .mockResolvedValueOnce(
      quoteResponse([
        current,
        { reference: 'Q-2', status: 'EXPIRED', total: 3320 },
        { reference: 'Q-1', status: 'DRAFT', total: null },
      ]),
    );
  render(quoteView(refresh));
  for (let index = 0; index < 2; index++) {
    expect(await screen.findByRole('alert')).toHaveTextContent('could not verify');
    expect(screen.queryByText('Q-3')).toBeNull();
    click('Refresh quote');
  }
  expect(await screen.findByText(/Payment is currently unavailable/)).toBeVisible();
  const guestContext = sessionStorage.getItem('shababuna-checkout-context');
  expect(guestContext).toBeTruthy();
  expect(post).toHaveBeenCalledTimes(3);
  for (const [path, options] of post.mock.calls) {
    expect(path).toBe('/api/shipping-quote');
    expect(options).toMatchObject({
      credentials: 'same-origin',
      cache: 'no-store',
      method: 'POST',
    });
    expect(JSON.parse(options.body)).toEqual({
      number: order,
      action: 'read',
      accountId: null,
      accessToken: '',
      guestContext,
    });
  }
  expect(screen.getByText('30.40 USD')).toBeVisible();
  expect(screen.queryByRole('button', { name: /bank transfer/ })).toBeNull();
  fireEvent.click(screen.getByText('Previous versions'));
  expect(screen.getByText('Q-2').parentElement).toHaveTextContent('Q-2 · 33.20 USD');
  expect(screen.getByText('Q-1').parentElement).toHaveTextContent('Q-1 · Request');
  expect(refresh).not.toHaveBeenCalled();
});

it.each(['SENT', 'ACCEPTED'])(
  'locks an expired %s offer and clears the expiry after a fresh request',
  async (status) => {
    const refresh = vi.fn();
    post
      .mockResolvedValueOnce(
        quoteResponse([{ ...current, status, validUntil: '2020-01-01T00:00:00Z' }], {
          bankAvailable: true,
        }),
      )
      .mockResolvedValueOnce(quoteResponse([]));
    render(quoteView(refresh));
    expect(await screen.findByText(/This quote has expired/)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: /bank transfer|accept quote|decline quote/i }),
    ).toBeNull();
    click('Refresh quote');
    expect(await screen.findByText(/No payment is due/)).toBeVisible();
    expect(screen.queryByText(/This quote has expired/)).toBeNull();
    expect(screen.queryByText('Q-3')).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
  },
);

it('discards both late failure and late success after switching order numbers', async () => {
  const previous = Promise.withResolvers(),
    middle = Promise.withResolvers(),
    next = Promise.withResolvers();
  const refresh = vi.fn();
  post
    .mockReturnValueOnce(previous.promise)
    .mockReturnValueOnce(middle.promise)
    .mockReturnValueOnce(next.promise);
  const view = render(quoteView(refresh));
  view.rerender(quoteView(refresh, 'SHB-20261201-0000002'));
  const latest = 'SHB-20261201-0000003';
  view.rerender(quoteView(refresh, latest));
  expect(post.mock.calls.map(([, args]) => args.signal.aborted)).toEqual([true, true, false]);
  await act(async () => {
    middle.reject(new Error('connection closed'));
    previous.resolve(quoteResponse([current], { payable: true }));
  });
  expect(button('Refresh quote')).toBeDisabled();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText('Q-3')).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
  await act(async () => {
    next.resolve(quoteResponse([{ ...current, reference: 'Current order' }], { number: latest }));
  });
  expect(screen.getByText('Current order')).toBeVisible();
  expect(button('Refresh quote')).toBeEnabled();
});

const requests = (rows) => {
  boundary.rows.special_requests = rows;
  return render(load(<SpecialRequestsSection />));
};

it('retains a special request and editable note across response failures and reloads after a successful retry', async () => {
  const row = {
    id: 'request-42',
    request_number: 'SR-42',
    status: 'quoted',
    quote_total: 52.5,
    currency: 'legacy',
  };
  boundary.client.rpc
    .mockResolvedValueOnce({ error: new Error('quote_changed') })
    .mockResolvedValueOnce({ error: { code: 'OFFLINE' } })
    .mockResolvedValueOnce({ error: null });
  requests([row]);
  expect(await screen.findByText('52.50 legacy')).toBeVisible();
  click('Accept quote');
  expect(await screen.findByRole('alert')).toHaveTextContent('quote_changed');
  expect(boundary.client.rpc).toHaveBeenCalledWith('customer_respond_special_request', {
    p_request_id: 'request-42',
    p_decision: 'accepted',
    p_note: '',
  });
  const note = label('Optional response note');
  change(note, 'Please revise the size range');
  click('Reject');
  await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('response_failed'));
  expect(button('Reject')).toBeEnabled();
  expect(note).toHaveValue('Please revise the size range');
  boundary.rows.special_requests = [{ ...row, status: 'rejected' }];
  click('Reject');
  expect(await screen.findByText('Rejected')).toBeVisible();
  expect(boundary.client.rpc).toHaveBeenLastCalledWith('customer_respond_special_request', {
    p_request_id: 'request-42',
    p_decision: 'rejected',
    p_note: 'Please revise the size range',
  });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
});

it('handles a request list failure without surfacing an unstructured database response', async () => {
  boundary.client.from.mockImplementationOnce(() => {
    throw { code: 'OFFLINE', details: 'debug text' };
  });
  requests([]);
  expect(await screen.findByRole('alert')).toHaveTextContent('requests_unavailable');
  expect(screen.queryByText(/debug text/)).toBeNull();
  expect(screen.getByRole('link', { name: 'New request' })).toHaveAttribute(
    'href',
    '/special-request',
  );
});

it('shows the empty state for a malformed list response and no quote actions', async () => {
  requests({ count: 1 });
  expect(await screen.findByText(/You have no special requests/)).toBeVisible();
  expect(screen.queryByRole('article')).toBeNull();
  expect(boundary.client.rpc).not.toHaveBeenCalled();
});

it('keeps incomplete or unrecognized request records read-only', async () => {
  requests([{ id: 'pending', status: 'waiting_on_supplier', request_number: 'SR-27' }, {}]);
  expect(await screen.findByText('waiting_on_supplier')).toBeVisible();
  expect(screen.getAllByRole('article')).toHaveLength(2);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.queryByText('Quote total')).toBeNull();
  expect(screen.queryByText(/undefined|null/)).toBeNull();
});

it('prevents sending a quote decision without a request ID', async () => {
  requests([{ request_number: 'SR-14', status: 'quoted' }]);
  const note = await screen.findByLabelText('Optional response note');
  change(note, 'Check price');
  expect(note).toHaveValue('Check price');
  expect(button('Accept quote')).toBeDisabled();
  expect(button('Reject')).toBeDisabled();
  expect(boundary.client.rpc).not.toHaveBeenCalled();
});

it('disables unbound card actions and resets the pending state on a rejected payment request', async () => {
  post.mockRejectedValueOnce({ code: 'OFFLINE' });
  requests([
    { status: 'awaiting_payment', request_number: 'SR-50' },
    { id: 'pending', status: 'awaiting_payment' },
  ]);
  const unbound = within((await screen.findByText('SR-50')).closest('article'));
  expect(unbound.getByRole('button', { name: 'Pay securely by card' })).toBeDisabled();
  expect(unbound.getByRole('button', { name: 'Libyan bank card' })).toBeDisabled();
  const linked = within(screen.getAllByRole('article')[1]);
  const pay = linked.getByRole('button', { name: 'Libyan bank card' });
  expect(pay).toBeEnabled();
  fireEvent.click(pay);
  expect(await screen.findByRole('alert')).toHaveTextContent('payment_unavailable');
  expect(post).toHaveBeenCalledOnce();
  const [path, options] = post.mock.calls[0];
  expect(path).toBe('/api/create-special-request-session');
  expect(JSON.parse(options.body)).toEqual({
    customerEmail: '',
    requestNumber: '',
    paymentMethod: 'libyan_bank_card',
  });
  expect(pay).toBeEnabled();
});

async function workspace(tables = {}) {
  boundary.auth.user.user_metadata = { account_type: 'organization' };
  Object.assign(boundary.rows, tables);
  render(load(<OrganizationWorkspace />));
  await screen.findByRole('button', { name: 'Refresh' });
  expect(screen.queryByRole('alert')).toBeNull();
}

it('keeps empty team areas distinguishable from a failed load and disables incomplete submissions', async () => {
  await workspace({
    team_rosters: [{ id: 'draft', name: 'Spring', players: [] }],
    project_messages: [{ id: 'update', created_at: '2026-03-11' }],
  });
  click(/Rosters/);
  expect(screen.getByRole('article')).toHaveTextContent('00Spring');
  click(/Shipping/);
  expect(screen.getByRole('heading', { name: 'No shipping yet' })).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Track' })).toBeNull();
  click(/Team Locker/);
  expect(screen.getByRole('heading', { name: 'No team locker yet' })).toBeVisible();
  expect(screen.queryByRole('link', { name: /Open Store/ })).toBeNull();
  click(/Messages/);
  expect(screen.getByRole('article')).toHaveTextContent('Shababuna update');
  change(screen.getByRole('textbox'), '    ');
  expect(button('Send Message')).toBeDisabled();
  click(/Reorders/);
  expect(label('Source')).toHaveValue('');
  expect(button('Submit Reorder')).toBeDisabled();
  expect(boundary.client.rpc).not.toHaveBeenCalled();
});

it('blocks reorders for an incomplete source record, then accepts a valid selection with the original note', async () => {
  await workspace({
    quote_requests: [{ quote_number: 'QT-legacy' }],
    custom_designs: [{ name: 'Legacy uniform' }, { id: 'kit:8', status: 'approved' }],
    reorder_requests: [{ id: 'legacy', created_at: '2026-03-12T12:00:00' }],
  });
  click(/Reorders/);
  expect(screen.getByRole('article')).toHaveTextContent('Mar 12, 2026');
  expect(screen.getByRole('article')).not.toHaveTextContent(/undefined|null/);
  const note = screen.getByPlaceholderText('Quantities or changes needed');
  change(note, 'Three additional shirts');
  for (const source of ['quote:', 'design:']) {
    change(label('Source'), source);
    expect(label('Source')).toHaveValue(source);
    expect(button('Submit Reorder')).toBeDisabled();
    await userEvent.click(button('Submit Reorder'));
    expect(boundary.client.rpc).not.toHaveBeenCalled();
    expect(note).toHaveValue('Three additional shirts');
  }
  change(label('Source'), 'design:kit:8');
  expect(label('Source')).toHaveDisplayValue('kit:8');
  click('Submit Reorder');
  await waitFor(() => expect(boundary.client.rpc).toHaveBeenCalledOnce());
  expect(boundary.client.rpc).toHaveBeenCalledWith('customer_create_reorder_request', {
    p_payload: expect.objectContaining({
      organization_id: 'club',
      source_quote_id: null,
      source_design_id: 'kit:8',
      customer_note: 'Three additional shirts',
    }),
  });
  await screen.findByRole('button', { name: 'Refresh' });
  expect(screen.getByPlaceholderText('Quantities or changes needed')).toHaveValue('');
});

it('renders unknown production stages and does not expose inactive stores', async () => {
  await workspace({
    quote_requests: [{ id: 'order' }],
    production_updates: [
      { id: 'new', quote_id: 'order', status: 'awaiting_fabric' },
      { id: 'old', quote_id: 'order', title: 'Final checks', message: 'Packing' },
    ],
    team_locker_stores: [{ id: 'private', name: 'Academy' }],
  });
  click(/Production/);
  expect(screen.getByRole('heading', { name: 'awaiting_fabric' })).toBeVisible();
  expect(
    screen.getByRole('heading', { name: 'Final checks' }).closest('article'),
  ).toHaveTextContent('Packing');
  click(/Team Locker/);
  expect(screen.getByRole('article')).toHaveTextContent('Academy');
  expect(screen.queryByRole('link', { name: /Open Store/ })).toBeNull();
});

function captureDownloads() {
  const urls = vi.fn(() => 'blob:local-pdf');
  const revoke = vi.fn();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = urls;
      static revokeObjectURL = revoke;
    },
  );
  const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  return async (filename) => {
    const blob = urls.mock.lastCall[0];
    expect(blob.type).toBe('application/pdf');
    expect(save.mock.contexts.at(-1).download).toBe(filename);
    expect(revoke).toHaveBeenCalledWith('blob:local-pdf');
    const reader = new FileReader();
    const loaded = new Promise((resolve, reject) => {
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
    });
    reader.readAsText(blob);
    return loaded;
  };
}

it('exports the selected legacy quote and invoice with the displayed currency and balance', async () => {
  const pdf = captureDownloads();
  await workspace({
    quote_requests: [
      { id: 'draft-01', created_at: '2026-02-01' },
      {
        id: 'team-02',
        status: 'revised',
        total: 105,
        shipping_total: 0,
        tax_total: '0',
        discount_total: '',
        amount_paid: 35,
        remaining_balance: 70,
      },
    ],
    invoices: [{ id: 'awaiting-number', created_at: '2026-02-12' }],
    payment_proofs: [{ id: 'proof-02', proof_number: 'BANK-02', currency: 'LYD' }],
    organization_contracts: [{ id: 'draft-contract', contract_number: 'CN-02' }],
  });
  click(/Quotes/);
  const draft = within(screen.getByText('draft-01').closest('article'));
  expect(draft.getByText('Under review')).toBeVisible();
  expect(draft.queryByRole('button', { name: 'Download Invoice PDF' })).toBeNull();
  fireEvent.click(draft.getByRole('button', { name: 'Download Quote PDF' }));
  const draftText = await pdf('quote-draft-01.pdf');
  expect(draftText).toContain('Total: Under review');
  expect(draftText).toContain('Outstanding: Under review');
  expect(draftText).toContain('Paid: Under review');
  expect(draftText).not.toMatch(/NaN|undefined|team-02/);
  const revised = within(screen.getByText('team-02').closest('article'));
  expect(revised.getByText('revised')).toBeVisible();
  expect(revised.getByText('105 USD')).toBeVisible();
  expect(revised.getByText('Later: $70.00')).toBeVisible();
  fireEvent.click(revised.getByRole('button', { name: 'Download Invoice PDF' }));
  const invoiceText = await pdf('invoice-team-02.pdf');
  expect(invoiceText).toContain('Outstanding: 70.00 USD');
  expect(invoiceText).toContain('Total: 105.00 USD');
  expect(invoiceText).toContain('Tax: 0.00 USD');
  expect(invoiceText).toContain('Shipping: 0.00 USD');
  expect(invoiceText).toContain('Discount: Under review');
  expect(invoiceText).not.toContain('draft-01');
  click(/Documents/);
  expect(screen.getByRole('option', { name: 'team-02' })).toHaveValue('team-02');
  expect(screen.getByText('BANK-02').closest('article')).toHaveTextContent('Under review');
  expect(screen.getByText(/CN-02/).closest('article')).not.toHaveTextContent('Record Acceptance');
  expect(screen.getByRole('button', { name: 'Download PDF' }).closest('article')).toHaveTextContent(
    'Under review',
  );
  click('Download PDF');
  const pending = await pdf('invoice-invoice.pdf');
  expect(pending).toContain('Total: Under review');
  expect(pending).toContain('Paid: Under review');
  expect(pending).not.toMatch(/undefined|NaN|team-02/);
});

it('keeps draft proof data local after a cleared file selection or an expired session', async () => {
  const user = userEvent.setup();
  await workspace({ quote_requests: [{ id: 'quote-02' }] });
  click(/Documents/);
  const fileInput = label('Proof image or PDF');
  const receipt = new File(['temporary proof'], 'proof.pdf', { type: 'application/pdf' });
  change(label('Amount'), '14.50');
  await user.upload(fileInput, receipt);
  expect(button('Upload Proof')).toBeEnabled();
  await user.upload(fileInput, []);
  expect(button('Upload Proof')).toBeDisabled();
  await user.upload(fileInput, receipt);
  // user-event supplies a FileList on the element, which jsdom's native validation cannot see.
  // Check the full form before simulating the browser's submit event.
  const submit = button('Upload Proof');
  expect(submit).toBeEnabled();
  expect(label('Reference document')).toHaveValue('quote-02');
  expect(label('Amount')).toBeValid();
  expect(fileInput.files[0]).toBe(receipt);
  fireEvent.submit(submit.form, { submitter: submit });
  expect(await screen.findByRole('status')).toHaveTextContent('authentication_required');
  expect(button('Upload Proof')).toBeEnabled();
  expect(label('Amount')).toHaveValue(14.5);
  expect(fileInput.files[0]).toBe(receipt);
  expect(post).not.toHaveBeenCalled();
});

it.each([true, false])(
  'requires authentication before signing an optional-provider contract (provider configured %s)',
  async (active) => {
    vi.stubEnv('VITE_SIGNATURE_PROVIDER', active ? 'test' : '');
    delete boundary.auth.user.email;
    await workspace({
      organization_contracts: [
        {
          id: 'terms-4',
          title: 'Academy terms',
          status: 'sent',
          signature_mode: 'external_optional',
        },
      ],
    });
    click(/Documents/);
    const name = screen.getByPlaceholderText('Authorized signer name');
    expect(name).toHaveValue('');
    change(name, 'Alex Sami');
    change(screen.getByPlaceholderText('Type your full legal name as signature'), 'Alex Sami');
    expect(button('Record Acceptance')).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    click('Record Acceptance');
    expect(await screen.findByRole('status')).toHaveTextContent('authentication_required');
    expect(post).not.toHaveBeenCalled();
    expect(button('Record Acceptance')).toBeEnabled();
  },
);

it.each([true, false])(
  'routes an optional signature through the configured service and retains the form on failure (external %s)',
  async (active) => {
    vi.stubEnv('VITE_SIGNATURE_PROVIDER', active ? 'test' : '');
    boundary.auth.session = { access_token: 'fixture' };
    post.mockResolvedValueOnce(Response.json({ error: 'signature_expired' }, { status: 409 }));
    await workspace({
      organization_contracts: [
        { id: 'cn-4', status: 'sent', title: 'Membership', signature_mode: 'external_optional' },
      ],
    });
    click(/Documents/);
    expect(screen.getByPlaceholderText('Authorized signer name')).toHaveValue('buyer');
    change(screen.getByPlaceholderText('Authorized signer name'), 'Alex Sami');
    const signature = screen.getByPlaceholderText('Type your full legal name as signature');
    change(signature, 'Alex Sami');
    fireEvent.click(screen.getByRole('checkbox'));
    click('Record Acceptance');
    expect(await screen.findByRole('status')).toHaveTextContent('signature_expired');
    expect(post).toHaveBeenCalledOnce();
    const [path, options] = post.mock.calls[0];
    expect(path).toBe(active ? '/api/signature-envelope' : '/api/contract-sign');
    expect(JSON.parse(options.body)).toEqual({
      contractId: 'cn-4',
      signerName: 'Alex Sami',
      signerEmail: email,
      ...(active
        ? {}
        : { signatureValue: 'Alex Sami', signatureType: 'typed', consentVersion: '1.0' }),
    });
    expect(signature).toHaveValue('Alex Sami');
    expect(button('Record Acceptance')).toBeEnabled();
  },
);

it('keeps a buyer decision editable after a non-Error reply from the quote service', async () => {
  boundary.client.rpc.mockResolvedValueOnce({ error: 'Quote no longer open' });
  await workspace({ quote_requests: [{ id: 'team-17', status: 'quote_sent' }] });
  click(/Quotes/);
  const note = screen.getByPlaceholderText('Optional note');
  change(note, 'Leave the sponsor mark in place');
  click('Request Changes');
  expect(await screen.findByRole('status')).toHaveTextContent('Quote no longer open');
  expect(note).toHaveValue('Leave the sponsor mark in place');
  expect(boundary.client.rpc).toHaveBeenCalledWith('customer_respond_to_quote', {
    p_quote_id: 'team-17',
    p_note: 'Leave the sponsor mark in place',
    p_decision: 'changes_requested',
  });
  expect(button('Request Changes')).toBeEnabled();
});
