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
import ReturnsSection from '../../src/components/account/ReturnsSection';
import OrderCard from '../../src/components/account/OrderCard';
import OrderShipments from '../../src/components/account/OrderShipments';
import AddressesSection from '../../src/components/account/AddressesSection';
import { STORAGE_KEYS } from '../../src/config';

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

it('does not offer the old quote again if the session expires during the decision refresh', async () => {
  requests([{ id: 'offer', request_number: 'SR-29', status: 'quoted' }]);
  const accept = await screen.findByRole('button', { name: 'Accept quote' });
  boundary.client.from.mockImplementationOnce(() => {
    throw new Error('session_expired');
  });
  await userEvent.click(accept);
  expect(await screen.findByRole('alert')).toHaveTextContent('session_expired');
  expect(screen.queryByText('SR-29')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Accept quote' })).toBeNull();
  expect(boundary.client.rpc).toHaveBeenCalledExactlyOnceWith('customer_respond_special_request', {
    p_request_id: 'offer',
    p_decision: 'accepted',
    p_note: '',
  });
  expect(post).not.toHaveBeenCalled();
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

it.each([undefined, '   ', 27])(
  'prevents sending a quote decision with invalid ID %s',
  async (id) => {
    requests([{ id, request_number: 'SR-14', status: 'quoted' }]);
    const note = await screen.findByLabelText('Optional response note');
    change(note, 'Check price');
    expect(note).toHaveValue('Check price');
    expect(button('Accept quote')).toBeDisabled();
    expect(button('Reject')).toBeDisabled();
    expect(boundary.client.rpc).not.toHaveBeenCalled();
  },
);

it.each([
  ['quoted', 'Accept quote', 'awaiting_payment', 'Libyan bank card'],
  ['awaiting_payment', 'Libyan bank card', 'quoted', 'Reject'],
])(
  'keeps an unbound %s request locked while another request is pending',
  async (status, action, pendingStatus, pendingAction) => {
    const pending = Promise.withResolvers();
    const payment = pendingStatus === 'awaiting_payment';
    const transport = payment ? post : boundary.client.rpc;
    transport.mockReturnValueOnce(pending.promise);
    requests([
      { status, request_number: 'SR-older', customer_email: email },
      { id: 'recent', status: pendingStatus, request_number: 'SR-recent', customer_email: email },
    ]);
    const unbound = await screen.findByRole('button', { name: action });
    const linked = button(pendingAction);
    expect(unbound).toBeDisabled();
    fireEvent.click(linked);
    await waitFor(() => expect(transport).toHaveBeenCalledOnce());
    expect(linked).toBeDisabled();
    expect(unbound).toBeDisabled();
    await userEvent.click(unbound);
    await act(async () => pending.reject(new Error('retry_required')));
    expect(screen.getByRole('alert')).toHaveTextContent('retry_required');
    expect(linked).toBeEnabled();
    expect(unbound).toBeDisabled();
    expect(transport).toHaveBeenCalledOnce();
    expect(payment ? boundary.client.rpc : post).not.toHaveBeenCalled();
  },
);

it('does not let a second request unlock or duplicate a pending quote decision', async () => {
  const pending = Promise.withResolvers();
  boundary.client.rpc.mockReturnValueOnce(pending.promise);
  requests([
    { id: 'first', status: 'quoted', request_number: 'SR-first' },
    { id: 'second', status: 'quoted', request_number: 'SR-second' },
  ]);
  const [first, second] = await screen.findAllByRole('button', { name: 'Accept quote' });
  const notes = screen.getAllByLabelText('Optional response note');
  change(notes[0], 'first note');
  change(notes[1], 'second note');
  await userEvent.click(first);
  await userEvent.click(second);
  await userEvent.click(first);
  expect(boundary.client.rpc).toHaveBeenCalledExactlyOnceWith('customer_respond_special_request', {
    p_request_id: 'first',
    p_decision: 'accepted',
    p_note: 'first note',
  });
  await act(async () => pending.resolve({ error: new Error('review_pending') }));
  expect(second).toBeEnabled();
  await userEvent.click(second);
  await waitFor(() => expect(boundary.client.rpc).toHaveBeenCalledTimes(2));
  expect(boundary.client.rpc).toHaveBeenLastCalledWith('customer_respond_special_request', {
    p_request_id: 'second',
    p_decision: 'accepted',
    p_note: 'second note',
  });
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

function deliveredOrder(orderNumber, variantId, name) {
  return {
    orderNumber,
    source: 'cloud',
    orderStatus: 'delivered',
    deliveredAt: new Date(Date.now() - 86_400_000).toISOString(),
    items: [{ variantId, name, quantity: 2 }],
  };
}

it('excludes unnumbered deliveries and permits a return only against an eligible order', async () => {
  boundary.rows.return_requests = [
    {
      id: 'previous',
      order_number: 'SHB-41',
      return_number: 'R-41',
      created_at: '2026-02-14T09:00:00Z',
    },
    {
      order_number: 'SHB-42',
      return_number: 'R-42',
      status: 'under_review',
      created_at: '2026-02-15T09:00:00Z',
    },
  ];
  const orders = [
    deliveredOrder(null, 'legacy', 'Warmup shirt'),
    deliveredOrder('SHB-41', 'team-blue', 'Blue jersey'),
    deliveredOrder('SHB-42', 'team-red', 'Red jersey'),
  ];
  render(load(<ReturnsSection orders={orders} />));
  const select = await screen.findByLabelText('Delivered order');
  expect(screen.getByText('R-41').closest('article')).toHaveTextContent('Unknown');
  expect(button('Cancel request')).toBeDisabled();
  expect(screen.queryByRole('option', { name: 'SHB-42' })).toBeNull();
  expect(select).toHaveValue('SHB-41');
  expect(within(select).getAllByRole('option')).toHaveLength(1);
  expect(boundary.client.rpc).not.toHaveBeenCalled();
  change(label('Reason'), 'Wrong size');
  expect(screen.queryByText('Warmup shirt')).toBeNull();
  expect(label('Quantity')).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox', { name: /Blue jersey/ }));
  change(label('Quantity'), '2');
  boundary.client.rpc.mockResolvedValueOnce({ error: new Error('order_under_review') });
  click('Submit Return Request');
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('order_under_review'));
  expect(boundary.client.rpc).toHaveBeenCalledOnce();
  expect(boundary.client.rpc).toHaveBeenCalledWith('create_return_request', {
    p_order_number: 'SHB-41',
    p_reason: 'Wrong size',
    p_details: '',
    p_items: [{ variantId: 'team-blue', sku: 'team-blue', name: 'Blue jersey', quantity: 2 }],
  });
  expect(label('Quantity')).toHaveValue(2);
  expect(button('Submit Return Request')).toBeEnabled();
});

it('keeps a return without an ID locked while another cancellation is in progress', async () => {
  const pending = Promise.withResolvers();
  boundary.client.rpc.mockReturnValueOnce(pending.promise);
  boundary.rows.return_requests = [
    { return_number: 'R-old', status: 'requested' },
    { id: 'return-4', return_number: 'R-4', status: 'requested' },
  ];
  render(load(<ReturnsSection />));
  await screen.findByText('R-4');
  const cancel = (ref) =>
    within(screen.getByText(ref).closest('article')).getByRole('button', {
      name: 'Cancel request',
    });
  expect(cancel('R-old')).toBeDisabled();
  fireEvent.click(cancel('R-4'));
  await waitFor(() => expect(boundary.client.rpc).toHaveBeenCalledOnce());
  expect(cancel('R-old')).toBeDisabled();
  await userEvent.click(cancel('R-old'));
  await act(async () => {
    pending.resolve({ error: new Error('Already reviewed') });
  });
  expect(cancel('R-4')).toBeEnabled();
  expect(cancel('R-old')).toBeDisabled();
  expect(boundary.client.rpc.mock.calls).toEqual([
    [
      'customer_cancel_return_request',
      { p_return_id: 'return-4', p_note: 'Cancelled by customer.' },
    ],
  ]);
});

it('rechecks eligibility when fresh return history replaces an incomplete response', async () => {
  boundary.rows.return_requests = { count: 1 };
  render(load(<ReturnsSection orders={[deliveredOrder('SHB-27', 'plain', 'Away shorts')]} />));
  expect(await screen.findByLabelText('Delivered order')).toHaveValue('SHB-27');
  boundary.rows.return_requests = [
    {
      id: 'req-27',
      order_number: 'SHB-27',
      status: 'requested',
      return_number: 'R-27',
      created_at: '2026-02-10T12:00:00Z',
    },
  ];
  click('Refresh');
  expect(await screen.findByText('R-27')).toBeVisible();
  expect(screen.getByText(/No delivered retail order/)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Submit Return Request' })).toBeNull();
  expect(button('Cancel request')).toBeEnabled();
  expect(boundary.client.rpc).not.toHaveBeenCalled();
});

it('localizes a single parcel and avoids displaying a missing tracking number', () => {
  const updatedAt = '2026-04-17T14:30:00.000Z';
  const parcel = { status: 'IN_TRANSIT', carrier: 'Dispatch', trackingNumber: null, updatedAt };
  const view = (lang) => (
    <dl>
      <OrderShipments lang={lang} shipment={parcel} />
    </dl>
  );
  const page = render(view('ar'));
  expect(screen.getByText('حالة الشحن').nextElementSibling).toHaveTextContent('الشحنة في الطريق');
  expect(screen.queryByText('رقم تتبع الشحنة')).toBeNull();
  page.rerender(view('en'));
  const details = screen.getByText('Shipping status').nextElementSibling;
  expect(details).toHaveTextContent('In Transit · Dispatch');
  expect(details.querySelector('time')).toHaveAttribute('datetime', updatedAt);
  expect(details.querySelector('time').textContent).toBe(new Date(updatedAt).toLocaleString('en'));
  expect(screen.queryByText('Tracking number')).toBeNull();
});

it.each(['success', 'error'])(
  'ignores a previous owner’s late saved design %s after a session change',
  async (outcome) => {
    boundary.client = null;
    const previous = Promise.withResolvers();
    const requests = [];
    post.mockImplementation(async (path, options) => {
      if (path.startsWith('/api/customer-orders?')) return Response.json({ orders: [] });
      if (path !== '/api/customer-designs') {
        unexpected.push(path);
        throw new Error('Unexpected account request');
      }
      const owner = options.headers['X-Shababuna-Account'];
      requests.push(owner);
      if (owner === 'buyer') return previous.promise;
      return Response.json({
        ok: true,
        designs: [{ id: 'kit/current', name: 'New uniform', version: 2 }],
      });
    });
    const account = () => load(<AccountPage />, '/account?section=saved');
    const page = render(account());
    await waitFor(() => expect(requests).toEqual(['buyer']));
    boundary.auth.user = { id: 'coach', email: 'coach@example.invalid', user_metadata: {} };
    page.rerender(account());
    const link = await screen.findByRole('link', { name: 'New uniform · Version 2' });
    expect(link).toHaveAttribute('href', '/customize/advanced?design=kit%2Fcurrent');
    await act(async () => {
      if (outcome === 'success')
        previous.resolve(
          Response.json({ ok: true, designs: [{ id: 'old', name: 'Private jersey' }] }),
        );
      else previous.reject(new Error('unavailable'));
    });
    expect(requests).toEqual(['buyer', 'coach']);
    expect(link).toBeVisible();
    expect(screen.queryByText(/Private jersey/)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  },
);

it('does not load designs, orders or addresses until a session has an owner ID', async () => {
  boundary.auth.user = { email, user_metadata: {} };
  render(load(<AccountPage />, '/account?section=saved'));
  expect(await screen.findByRole('heading', { name: 'Saved activity' })).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Delete draft' })).toBeNull();
  click('Addresses');
  expect(await screen.findByText('No saved addresses')).toBeVisible();
  expect(boundary.client.from).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it('keeps individual buyers out of team documents from a bookmarked workspace', async () => {
  render(load(<AccountPage />, '/account?section=workspace'));
  const apply = await screen.findByRole('link', { name: 'Apply for organization access' });
  expect(apply).toHaveAttribute('href', '/teams-wholesale#team-quote');
  expect(screen.queryByRole('button', { name: 'Submit Reorder' })).toBeNull();
  expect(boundary.client.rpc).not.toHaveBeenCalled();
});

it('opens a bookmarked returns panel without offering a claim on an empty account', async () => {
  render(load(<AccountPage />, '/account?section=returns'));
  expect(
    await screen.findByText('No delivered retail order is currently eligible for return.'),
  ).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Submit return request' })).toBeNull();
  expect(boundary.client.from).toHaveBeenCalledWith('return_requests');
});

it('offers sourcing from the bookmarked requests panel when no quotes are pending', async () => {
  render(load(<AccountPage />, '/account?section=special-requests'));
  expect(await screen.findByText('You have no special requests yet.')).toBeVisible();
  expect(screen.getByRole('link', { name: 'New request' })).toHaveAttribute(
    'href',
    '/special-request',
  );
  expect(boundary.client.from).toHaveBeenCalledWith('special_requests');
});

it('disables mutations for an incomplete address without blocking another address', async () => {
  const incomplete = {
    label: 'Court',
    first_name: 'Nadia',
    address_line_1: 'Court 4',
    country: 'LY',
  };
  const valid = { id: 'office-17', label: 'Office', first_name: 'Nadia A', country: 'LY' };
  post
    .mockResolvedValueOnce(Response.json({ addresses: [incomplete, valid] }))
    .mockResolvedValueOnce(
      Response.json({ addresses: [incomplete, { ...valid, is_default: true }] }),
    );
  const confirm = vi.fn(() => true);
  vi.stubGlobal('confirm', confirm);
  render(load(<AddressesSection userId="buyer" pick={(value) => value.en} language="en" />));
  const unavailable = within((await screen.findByText('Court')).closest('article'));
  for (const name of ['Edit', 'Set default', 'Delete']) {
    const action = unavailable.getByRole('button', { name });
    expect(action).toBeDisabled();
    await userEvent.click(action);
  }
  expect(post).toHaveBeenCalledOnce();
  expect(confirm).not.toHaveBeenCalled();
  expect(label('First name')).toHaveValue('');
  const office = within(screen.getByText('Office').closest('article'));
  fireEvent.click(office.getByRole('button', { name: 'Edit' }));
  expect(label('First name')).toHaveValue('Nadia A');
  fireEvent.click(office.getByRole('button', { name: 'Set default' }));
  expect(await screen.findByText('Office · Default')).toBeVisible();
  expect(post).toHaveBeenCalledTimes(2);
  expect(JSON.parse(post.mock.calls[1][1].body)).toEqual({ action: 'default', id: 'office-17' });
  expect(label('First name')).toHaveValue('Nadia A');
});

it('keeps unnumbered project documents separate from usable proof and reorder sources', async () => {
  const pdf = captureDownloads();
  await workspace({
    quote_requests: [
      { status: 'under_review', request_data: { teamName: 'Junior squad' } },
      {
        id: 'ref-2',
        quote_number: 'QT-2',
        status: 'quote_sent',
        total: 90,
        request_data: { teamName: 'Senior squad' },
      },
    ],
    custom_designs: [{ status: 'draft', product_type: 'Warmup jersey' }],
  });
  click(/Quotes/);
  const pending = within(screen.getByText('Under review', { selector: 'p' }).closest('article'));
  fireEvent.click(pending.getByRole('button', { name: 'Download Quote PDF' }));
  const draftText = await pdf('quote-.pdf');
  expect(draftText).toContain('Organization: Junior squad');
  expect(draftText).toContain('Total: Under review');
  expect(draftText).not.toMatch(/undefined|Senior squad|QT-2/);
  click(/Documents/);
  const documents = label('Reference document');
  expect(documents).toHaveValue('');
  expect(documents).toBeInvalid();
  change(label('Amount'), '15');
  await userEvent.upload(
    label('Proof image or PDF'),
    new File(['proof'], 'transfer.pdf', { type: 'application/pdf' }),
  );
  expect(button('Upload Proof')).toBeDisabled();
  await userEvent.click(button('Upload Proof'));
  expect(post).not.toHaveBeenCalled();
  change(documents, 'ref-2');
  expect(documents).toHaveDisplayValue('QT-2');
  expect(documents).toBeValid();
  expect(button('Upload Proof')).toBeEnabled();
  click(/Reorders/);
  expect(button('Submit Reorder')).toBeDisabled();
  change(label('Source'), 'quote:ref-2');
  expect(label('Source')).toHaveDisplayValue('QT-2');
  expect(button('Submit Reorder')).toBeEnabled();
  expect(boundary.client.rpc).not.toHaveBeenCalled();
});

it('disables decisions on designs and quotes that lack an ID and sends only the selected valid decision', async () => {
  await workspace({
    custom_designs: [{ name: 'Junior kit', status: 'proof_ready' }],
    quote_requests: [
      { id: '   ', status: 'awaiting_approval', quote_number: 'QT-import' },
      { id: 'senior-3', status: 'awaiting_approval', quote_number: 'QT-current' },
    ],
  });
  for (const name of ['Approve Proof', 'Request Changes']) {
    expect(button(name)).toBeDisabled();
    await userEvent.click(button(name));
  }
  click(/Quotes/);
  const legacy = within(screen.getByText('QT-import').closest('article'));
  for (const name of ['Accept Quote', 'Request Changes']) {
    const action = legacy.getByRole('button', { name });
    expect(action).toBeDisabled();
    await userEvent.click(action);
  }
  expect(boundary.client.rpc).not.toHaveBeenCalled();
  const current = within(screen.getByText('QT-current').closest('article'));
  change(current.getByPlaceholderText('Optional note'), 'Keep the blue trim');
  fireEvent.click(current.getByRole('button', { name: 'Accept Quote' }));
  await waitFor(() => expect(boundary.client.rpc).toHaveBeenCalledOnce());
  expect(boundary.client.rpc).toHaveBeenCalledWith('customer_respond_to_quote', {
    p_quote_id: 'senior-3',
    p_decision: 'accepted',
    p_note: 'Keep the blue trim',
  });
  await screen.findByRole('button', { name: 'Refresh' });
});

it('requires a public quote number for both payment methods while leaving a valid deposit payable', async () => {
  const deposit = {
    status: 'deposit_required',
    amount_due_now: 18,
    request_data: { customerEmail: email },
  };
  const number = 'QT-20261220-123456';
  await workspace({
    quote_requests: [
      { ...deposit, id: 'internal-41' },
      { ...deposit, id: 'internal-42', quote_number: number },
    ],
  });
  click(/Quotes/);
  const incomplete = within(screen.getByText('internal-41').closest('article'));
  for (const name of ['Pay by Card', 'Libyan Bank Card']) {
    const action = incomplete.getByRole('button', { name });
    expect(action).toBeDisabled();
    await userEvent.click(action);
  }
  expect(post).not.toHaveBeenCalled();
  post.mockResolvedValueOnce(Response.json({ error: 'provider_unavailable' }, { status: 503 }));
  const current = within(screen.getByText(number).closest('article'));
  fireEvent.click(current.getByRole('button', { name: 'Pay by Card' }));
  expect(await current.findByRole('status')).toHaveTextContent(
    'payment method is temporarily unavailable',
  );
  expect(post).toHaveBeenCalledOnce();
  const [path, options] = post.mock.calls[0];
  expect(path).toBe('/api/create-quote-session');
  expect(JSON.parse(options.body)).toEqual({
    quoteNumber: number,
    customerEmail: email,
    paymentMethod: 'online_card',
  });
  expect(incomplete.queryByRole('status')).toBeNull();
});

it.each([true, false])(
  'blocks a missing contract ID even with the signer and consent supplied (external %s)',
  async (external) => {
    vi.stubEnv('VITE_SIGNATURE_PROVIDER', external ? 'test' : '');
    boundary.auth.session = { access_token: 'fixture' };
    await workspace({
      organization_contracts: [
        {
          contract_number: 'CN-16',
          title: 'Tournament terms',
          status: 'sent',
          signature_mode: external ? 'external_required' : 'internal',
        },
      ],
    });
    click(/Documents/);
    change(screen.getByPlaceholderText('Authorized signer name'), 'Alex Sami');
    if (!external)
      change(screen.getByPlaceholderText('Type your full legal name as signature'), 'Alex Sami');
    fireEvent.click(screen.getByRole('checkbox'));
    const action = button(external ? 'Open Verified Signature' : 'Record Acceptance');
    expect(action).toBeDisabled();
    await userEvent.click(action);
    expect(post).not.toHaveBeenCalled();
    expect(screen.queryByText(/Internal acceptance recorded/)).toBeNull();
  },
);

it.each(['en', 'ar'])(
  'omits missing and invalid order and return dates while preserving localized valid dates (%s)',
  async (lang) => {
    localStorage.setItem(STORAGE_KEYS.language, lang);
    const createdAt = '2026-03-15T09:00:00Z';
    const dates = [undefined, 'bad date', createdAt];
    boundary.rows.return_requests = dates.map((date, index) => ({
      id: 'return-' + index,
      return_number: 'R-' + index,
      status: 'closed',
      created_at: date,
    }));
    render(
      load(
        <>
          {dates.map((date, index) => (
            <OrderCard key={index} order={{ orderNumber: 'ORDER-' + index, createdAt: date }} />
          ))}
          <ReturnsSection />
        </>,
      ),
    );
    await screen.findByText('R-2');
    for (const index of [0, 1]) {
      expect(
        screen
          .getByText('ORDER-' + index)
          .closest('article')
          .querySelector('time'),
      ).toBeNull();
      expect(
        screen
          .getByText('R-' + index)
          .closest('article')
          .querySelector('small'),
      ).toBeNull();
    }
    const orderDate = screen.getByText('ORDER-2').closest('article').querySelector('time');
    expect(orderDate).toHaveAttribute('datetime', createdAt);
    expect(orderDate.textContent).toBe(
      new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(createdAt)),
    );
    const returnDate = screen.getByText('R-2').closest('article').querySelector('small');
    expect(returnDate.textContent).toBe(
      new Intl.DateTimeFormat(lang === 'ar' ? 'ar-LY' : 'en-US', { dateStyle: 'medium' }).format(
        new Date(createdAt),
      ),
    );
  },
);

it('handles unavailable account features and requires confirmation before clearing password changes', async () => {
  boundary.rows.privacy_export_requests = { count: 0 };
  boundary.auth.updatePassword = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce({ data: { user: { id: 'buyer' } } });
  render(load(<AccountPage />, '/account?section=security'));
  fireEvent.click(await screen.findByRole('button', { name: 'Add authenticator' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('MFA unavailable');
  expect(screen.queryByText('Scan and verify')).toBeNull();
  const password = label('New password');
  change(password, 'replacement-for-test');
  click('Update password');
  await screen.findByText('Something went wrong. Please try again.');
  expect(password).toHaveValue('replacement-for-test');
  expect(screen.queryByText('Password changed.')).toBeNull();
  click('Update password');
  await screen.findByText('Password changed.');
  expect(password).toHaveValue('');
  expect(boundary.auth.updatePassword).toHaveBeenCalledTimes(2);
  click('Request data export');
  await screen.findByText('Privacy export requested.');
  expect(boundary.client.rpc).toHaveBeenCalledWith('request_my_privacy_export');
  expect(screen.queryByRole('button', { name: 'Download' })).toBeNull();
  expect(
    boundary.client.from.mock.calls.filter(([table]) => table === 'privacy_export_requests'),
  ).toHaveLength(2);
});

it('renders Arabic export dates while an incomplete authenticator list is unavailable', async () => {
  localStorage.setItem(STORAGE_KEYS.language, 'ar');
  const created = '2026-12-09T12:30:00Z';
  boundary.auth.listMfaFactors = vi.fn().mockResolvedValue({ aal: { currentLevel: 'aal2' } });
  boundary.rows.privacy_export_requests = [
    { id: 'export-2', status: 'pending', created_at: created },
  ];
  render(load(<AccountPage />, '/account?section=security'));
  const row = (await screen.findByText('pending')).closest('li');
  expect(row.querySelector('time').textContent).toBe(new Date(created).toLocaleDateString('ar-LY'));
  expect(screen.getByText('AAL2')).toBeVisible();
  expect(button('إضافة تطبيق مصادقة')).toBeEnabled();
  expect(screen.queryByRole('button', { name: 'تحميل' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'إزالة' })).toBeNull();
});

it('retains an unnamed authenticator after a failed change and refreshes the list only on confirmation', async () => {
  boundary.auth.listMfaFactors = vi
    .fn()
    .mockResolvedValueOnce({ factors: [{ id: 'factor-a' }] })
    .mockResolvedValueOnce({ factors: [] });
  boundary.auth.unenrollMfaFactor = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({});
  vi.stubGlobal(
    'confirm',
    vi.fn(() => true),
  );
  render(load(<AccountPage />, '/account?section=security'));
  const factor = await screen.findByText('Authenticator');
  expect(factor.closest('article')).not.toHaveTextContent('undefined');
  click('Remove');
  expect(await screen.findByRole('alert')).toHaveTextContent('Error');
  expect(factor).toBeVisible();
  expect(boundary.auth.listMfaFactors).toHaveBeenCalledOnce();
  click('Remove');
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove' })).toBeNull());
  expect(boundary.auth.unenrollMfaFactor).toHaveBeenLastCalledWith('factor-a');
  expect(boundary.auth.listMfaFactors).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('opens the selected team store even when another active listing has no destination', async () => {
  boundary.auth.user.user_metadata = { account_type: 'organization' };
  boundary.rows.team_locker_stores = [
    { id: 'old', name: 'Legacy team', status: 'active' },
    { id: 'current', name: 'Junior team', status: 'active', slug: 'junior team' },
  ];
  render(
    load(
      <>
        <OrganizationWorkspace />
        <CurrentRoute />
      </>,
    ),
  );
  await screen.findByRole('button', { name: 'Refresh' });
  click(/Team Locker/);
  const card = (name) => within(screen.getByRole('heading', { name }).closest('article'));
  const current = card('Junior team').getByRole('link', { name: /Open Store/ });
  expect(current).toHaveAttribute('href', '/team-locker/junior%20team');
  const otherLinks = card('Legacy team')
    .queryAllByRole('link')
    .map((link) => link.getAttribute('href'));
  expect(otherLinks).not.toContain(current.getAttribute('href'));
  expect(otherLinks.join(' ')).not.toMatch(/undefined|null/);
  fireEvent.click(current);
  expect(await screen.findByText('/team-locker/junior%20team')).toBeVisible();
  expect(post).not.toHaveBeenCalled();
});

it('allows another authenticator setup attempt when the provider returns no useful message', async () => {
  boundary.auth.listMfaFactors = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({
      factors: [{ id: 'device-a', friendly_name: 'Travel phone', status: 'verified' }],
    });
  boundary.auth.enrollMfaTotp = vi
    .fn()
    .mockRejectedValueOnce({ message: null })
    .mockResolvedValueOnce({ id: 'device-a' });
  boundary.auth.verifyMfaTotp = vi
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({});
  render(load(<AccountPage />, '/account?section=security'));
  expect(await screen.findByRole('alert')).toHaveTextContent('Error');
  click('Add authenticator');
  await waitFor(() => expect(button('Add authenticator')).toBeEnabled());
  expect(screen.queryByText('Scan and verify')).toBeNull();
  click('Add authenticator');
  const code = await screen.findByLabelText('Six-digit code');
  expect(screen.queryByRole('alert')).toBeNull();
  change(code, '123456');
  click('Verify and enable');
  expect(await screen.findByRole('alert')).toHaveTextContent('Error');
  expect(screen.queryByText('Travel phone')).toBeNull();
  expect(button('Verify and enable')).toBeEnabled();
  change(code, '654321');
  click('Verify and enable');
  expect(await screen.findByText('Travel phone')).toBeVisible();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(boundary.auth.verifyMfaTotp).toHaveBeenLastCalledWith('device-a', '654321');
  expect(boundary.auth.listMfaFactors).toHaveBeenCalledTimes(2);
});
