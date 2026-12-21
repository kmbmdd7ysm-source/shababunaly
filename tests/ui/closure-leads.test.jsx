import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PublishedSections from '../../src/components/layout/PublishedSections';
import { InventoryCsvManager } from '../../src/components/operations/InventoryCsvManager';
import { STORAGE_KEYS } from '../../src/config';
import { LanguageProvider, useLanguage } from '../../src/context/LanguageContext';
import { SiteContext, applyEdition, readEdition } from '../../src/context/SiteContent';
import TeamLockerPage from '../../src/pages/TeamLockerPage';
import TeamsWholesalePage from '../../src/pages/TeamsWholesalePage';

const boundary = vi.hoisted(() => ({
  auth: null,
  catalog: null,
  getSupabase: vi.fn(),
}));

vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => boundary.auth }));
vi.mock('../../src/context/CatalogContext', () => ({ useCatalog: () => boundary.catalog }));
vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({ countryCode: 'LY' }),
}));
vi.mock('../../src/services/supabase', () => ({ getSupabase: boundary.getSupabase }));

const kit = {
  id: 'kit',
  slug: 'match-kit',
  name: { en: 'Club kit', ar: 'طقم النادي' },
  quoteOnly: true,
  image: '/images/kit.webp',
};
const products = [kit, { ...kit, id: 'warmup', slug: 'warmup-kit' }];
const member = {
  id: 'member',
  email: 'manager@example.invalid',
  user_metadata: { organization_name: 'North Club', organization_type: 'federation' },
};
const scroll = vi.fn();
const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');

beforeEach(() => {
  boundary.auth = { user: null, loading: false };
  boundary.catalog = {
    getProduct: (slug) => products.find((item) => item.slug === slug),
    getProductById: (id) => products.find((item) => item.id === id),
    capabilities: { cart: false },
    isLowStock: () => false,
  };
  boundary.getSupabase.mockResolvedValue(null);
  window.matchMedia.mockImplementation((media) => ({
    media,
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scroll });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (originalScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', originalScroll);
  else delete Element.prototype.scrollIntoView;
  localStorage.removeItem(STORAGE_KEYS.language);
});

function page(path, children) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LanguageProvider>{children}</LanguageProvider>
    </MemoryRouter>,
  );
}

const button = (name) => screen.getByRole('button', { name });
const change = (name, value) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
const reply = (status, body) => new Response(JSON.stringify(body), { status });

function SwitchLanguage() {
  const { setLang } = useLanguage();
  return (
    <button type="button" onClick={() => setLang('ar')}>
      Arabic
    </button>
  );
}

function quoteProvider() {
  const request = vi.fn(async () =>
    reply(201, { persisted: true, quote: { id: 'saved', quote_number: 'Q-12' } }),
  );
  vi.stubGlobal('fetch', request);
  return request;
}

async function submitQuote(request, expected = /received and saved/, label = 'Send team request') {
  const count = request.mock.calls.length;
  fireEvent.click(button(label));
  expect(await screen.findByRole('status')).toHaveTextContent(expected);
  expect(request).toHaveBeenCalledTimes(count + 1);
  return JSON.parse(request.mock.lastCall[1].body);
}

describe('Team quotes', () => {
  it('submits guest details, blocks repeat clicks and renews the retry key when quantity changes', async () => {
    const pending = Promise.withResolvers();
    const request = vi
      .fn()
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(reply(503, { error: 'unavailable' }))
      .mockResolvedValueOnce(
        reply(201, { persisted: true, quote: { id: 'saved', quote_number: 'Q-12' } }),
      );
    vi.stubGlobal('fetch', request);
    page('/teams-wholesale', <TeamsWholesalePage />);

    const submit = button('Send team request');
    fireEvent.click(button(/^Equipment/));
    change('Full name', 'Test Coach');
    change('Team / Organization', 'South Club');
    change('Email', 'coach@example.invalid');
    change('Phone / WhatsApp', '0000000000');
    change(/Organization type/, 'school_university');
    fireEvent.click(screen.getByText('Libya'));
    change('Search countries', 'Tunisia');
    fireEvent.click(screen.getByRole('option', { name: /Tunisia/ }));
    change('Needed by', '2030-10-12');
    change('What do you need?', 'Practice balls');
    change('Estimated quantity', 'many');
    expect(screen.getByLabelText('Estimated quantity')).toBeInvalid();
    fireEvent.click(submit);
    expect(request).not.toHaveBeenCalled();

    change('Estimated quantity', '12 balls');
    expect(screen.getByLabelText('Estimated quantity')).toHaveValue('12');
    fireEvent.click(submit);
    expect(button('Sending…')).toBeDisabled();
    fireEvent.click(submit);
    await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    const [path, options] = request.mock.calls[0];
    expect(path).toBe('/api/public-quote-request');
    expect(options).toMatchObject({
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
    });
    const first = JSON.parse(options.body);
    expect(first).toMatchObject({
      idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
      artwork: [],
      organizationId: null,
      payload: {
        formType: 'teams_wholesale_quote',
        customerName: 'Test Coach',
        customerEmail: 'coach@example.invalid',
        organization: 'South Club',
        accountType: 'school_university',
        country: 'TN',
        phone: '0000000000',
        package: 'equipment',
        productGroup: 'equipment',
        quantity: 12,
        deadline: '2030-10-12',
        requirements: 'Practice balls',
        language: 'en',
      },
    });

    await act(async () => pending.reject(new TypeError('offline')));
    expect(screen.getByRole('status')).toHaveTextContent(/could not be submitted/);
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(await screen.findByRole('status')).toHaveTextContent(/try again/);
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual(first);
    change('Estimated quantity', '24');
    fireEvent.click(submit);
    expect(await screen.findByRole('status')).toHaveTextContent('Request Q-12 received and saved');
    const edited = JSON.parse(request.mock.calls[2][1].body);
    expect(edited.idempotencyKey).not.toEqual(first.idempotencyKey);
    expect(edited.payload).toEqual({ ...first.payload, quantity: 24 });
    expect(submit).toBeEnabled();
  });

  it('renews the key for a new category or linked product and preserves it for retries', async () => {
    boundary.auth.user = member;
    const request = quoteProvider();
    page(
      '/teams-wholesale',
      <>
        <Link to="/teams-wholesale?product=match-kit#team-quote">Match kit request</Link>
        <TeamsWholesalePage />
      </>,
    );
    change('Full name', 'Sample Coach');
    change('What do you need?', 'Request for next season');
    const initial = await submitQuote(request);
    expect(initial.payload.productGroup).toBe('custom-teamwear');

    fireEvent.click(button(/^Equipment/));
    request.mockResolvedValueOnce(reply(503, { error: 'unavailable' }));
    const updated = await submitQuote(request, /try again/);
    expect(updated.payload).toEqual({
      ...initial.payload,
      package: 'equipment',
      productGroup: 'equipment',
    });
    expect(updated.idempotencyKey).not.toEqual(initial.idempotencyKey);
    expect(await submitQuote(request)).toEqual(updated);

    fireEvent.click(screen.getByRole('link', { name: 'Match kit request' }));
    await waitFor(() => expect(scroll).toHaveBeenCalledWith({ block: 'start' }));
    const linked = await submitQuote(request);
    expect(linked.payload).toEqual({ ...updated.payload, productGroup: 'match-kit' });
    expect(
      new Set([initial.idempotencyKey, updated.idempotencyKey, linked.idempotencyKey]).size,
    ).toBe(3);
  });

  it('distinguishes a country search from a changed destination or language', async () => {
    boundary.auth.user = member;
    const request = quoteProvider();
    page(
      '/teams-wholesale?product=match-kit',
      <>
        <SwitchLanguage />
        <TeamsWholesalePage />
      </>,
    );
    change('Full name', 'Sample Coach');
    request.mockResolvedValueOnce(reply(503, { error: 'unavailable' }));
    const initial = await submitQuote(request, /try again/);

    fireEvent.click(screen.getByText('Libya'));
    change('Search countries', 'Tunisia');
    fireEvent.click(button('Close country picker'));
    expect(await submitQuote(request)).toEqual(initial);

    fireEvent.click(screen.getByText('Libya'));
    fireEvent.click(screen.getByText('Tunisia'));
    const destination = await submitQuote(request);
    expect(destination.payload).toEqual({ ...initial.payload, country: 'TN' });
    expect(destination.idempotencyKey).not.toEqual(initial.idempotencyKey);

    fireEvent.click(button('Arabic'));
    const localized = await submitQuote(request, /تم استلام وحفظ الطلب/, 'إرسال طلب الفريق');
    expect(localized.payload).toEqual({ ...destination.payload, language: 'ar' });
    expect(localized.idempotencyKey).not.toEqual(destination.idempotencyKey);
  });

  it('recovers from a browser request-key error without posting an unkeyed quote', async () => {
    boundary.auth.user = member;
    const request = quoteProvider();
    page('/teams-wholesale?product=match-kit', <TeamsWholesalePage />);
    change('Full name', 'Sample Coach');
    vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementationOnce(() => {
      throw new Error('unavailable');
    });
    fireEvent.click(button('Send team request'));
    expect(await screen.findByRole('status')).toHaveTextContent(/try again/);
    expect(button('Send team request')).toBeEnabled();
    expect(request).not.toHaveBeenCalled();
    expect((await submitQuote(request)).idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('prefills member and product details, preserves typed requirements across links, and distinguishes email delivery from saving', async () => {
    boundary.auth.user = member;
    const request = vi.fn().mockResolvedValue(
      reply(202, {
        persisted: false,
        quote: { id: 'delivered', quote_number: 'Q-27' },
      }),
    );
    vi.stubGlobal('fetch', request);
    page(
      '/teams-wholesale?product=match-kit#quote',
      <>
        <Link to="/teams-wholesale?product=warmup-kit#team-quote">Warmup request</Link>
        <TeamsWholesalePage />
      </>,
    );
    expect(scroll).toHaveBeenCalledWith({ block: 'start' });
    expect(scroll.mock.contexts[0]).toBe(document.getElementById('team-quote'));
    expect(screen.getByLabelText('Email')).toHaveValue(member.email);
    expect(screen.getByLabelText('Team / Organization')).toHaveValue('North Club');
    expect(screen.getByLabelText(/Organization type/)).toHaveValue('federation');
    expect(screen.getByLabelText('What do you need?')).toHaveValue('match-kit');
    change('Full name', 'Test Manager');
    change('What do you need?', 'Include a print proof');
    fireEvent.click(screen.getByRole('link', { name: 'Warmup request' }));
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
    expect(screen.getByLabelText('What do you need?')).toHaveValue('Include a print proof');
    fireEvent.click(button('Send team request'));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('Request Q-27 was delivered by email');
    expect(status).toHaveTextContent('do not submit a duplicate');
    expect(status).not.toHaveTextContent('received and saved');
    expect(JSON.parse(request.mock.calls[0][1].body).payload).toMatchObject({
      productGroup: 'warmup-kit',
      package: 'custom-teamwear',
      requirements: 'Include a print proof',
    });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('shows a localized receipt without leaking a missing reference into the message', async () => {
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    boundary.auth.user = member;
    const request = vi
      .fn()
      .mockResolvedValue(reply(200, { persisted: true, quote: { id: 'saved' } }));
    vi.stubGlobal('fetch', request);
    page('/teams-wholesale?product=match-kit', <TeamsWholesalePage />);
    change('الاسم الكامل', 'مدرب النادي');
    fireEvent.click(button('إرسال طلب الفريق'));
    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('تم استلام وحفظ الطلب');
    expect(status).not.toHaveTextContent(/undefined|null/);
    expect(JSON.parse(request.mock.calls[0][1].body).payload.language).toBe('ar');
  });
});

function AccountDestination() {
  const { search } = useLocation();
  return <p>{new URLSearchParams(search).get('returnTo')}</p>;
}

function lockerPage() {
  return page(
    '/team-locker/North-Club',
    <Routes>
      <Route path="/team-locker/:slug" element={<TeamLockerPage />} />
      <Route path="/teams-wholesale" element={<TeamsWholesalePage />} />
      <Route path="/account" element={<AccountDestination />} />
    </Routes>,
  );
}

const store = {
  id: 'north',
  status: 'active',
  name: 'North Club',
  description: 'Approved uniforms',
};
function lockerProvider() {
  boundary.auth.user = member;
  const query = {
    from: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data: store }),
    order: vi.fn().mockResolvedValue({ data: [] }),
  };
  boundary.getSupabase.mockResolvedValue(query);
  return query;
}

describe('Private team locker', () => {
  it('waits for account hydration before choosing whether to redirect', () => {
    boundary.auth.loading = true;
    expect(lockerPage().container).toBeEmptyDOMElement();
    expect(boundary.getSupabase).not.toHaveBeenCalled();
  });

  it('preserves the requested locker in the sign-in redirect', async () => {
    lockerPage();
    expect(await screen.findByText('/team-locker/North-Club')).toBeVisible();
    expect(boundary.getSupabase).not.toHaveBeenCalled();
  });

  it('limits the count and cards to visible catalog items and carries the selected item into a quote', async () => {
    const query = lockerProvider();
    query.order.mockResolvedValue({
      data: [{ product_id: 'retired' }, { product_id: '' }, { product_id: 'kit' }],
    });
    lockerPage();
    expect(screen.getByRole('status')).toHaveTextContent('Loading team store');
    expect(await screen.findByRole('heading', { name: 'North Club' })).toBeVisible();
    expect(screen.getByText('Approved uniforms')).toBeVisible();
    expect(document.head.querySelector('meta[name="robots"]')).toHaveAttribute(
      'content',
      'noindex, nofollow',
    );
    expect(query.from.mock.calls).toEqual([['team_locker_stores'], ['team_locker_products']]);
    expect(query.eq.mock.calls).toEqual([
      ['slug', 'north-club'],
      ['locker_store_id', 'north'],
      ['status', 'active'],
    ]);
    expect(query.order).toHaveBeenCalledWith('sort_order', { ascending: true });
    expect(screen.getByLabelText('1 published')).toBeVisible();
    const card = screen.getByRole('article');
    expect(within(card).getByText('Club kit')).toHaveAttribute('href', '/products/match-kit');
    expect(within(card).getByText('Price on request')).toBeVisible();
    fireEvent.click(button('Request price'));
    expect(await screen.findByLabelText('What do you need?')).toHaveValue('match-kit');
  });

  it('distinguishes an active locker with zero products from denied access', async () => {
    lockerProvider().order.mockResolvedValue({ data: null });
    lockerPage();
    expect(await screen.findByText('No products published yet')).toBeVisible();
    expect(screen.getByLabelText('0 published')).toBeVisible();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
  });

  it('withholds store details and skips product lookup for a closed store', async () => {
    const query = lockerProvider();
    query.maybeSingle.mockResolvedValue({ data: { ...store, status: 'closed' } });
    lockerPage();
    expect(await screen.findByText('Team store unavailable')).toBeVisible();
    expect(screen.queryByText('North Club')).toBeNull();
    expect(screen.queryByText('published')).toBeNull();
    expect(query.order).not.toHaveBeenCalled();
  });

  it.each(['provider error', undefined])(
    'hides internal details for an untyped rejection (%s)',
    async (failure) => {
      lockerProvider().order.mockRejectedValue(failure);
      lockerPage();
      expect(await screen.findByText('Team store unavailable')).toBeVisible();
      expect(screen.getByText(/account may not have access/)).toBeVisible();
      expect(screen.queryByText(/provider error|undefined|team_locker_unavailable/)).toBeNull();
      expect(screen.queryByText('published')).toBeNull();
    },
  );

  it.each(['success', 'failure'])(
    'ignores a late %s after the member switches lockers',
    async (outcome) => {
      const pending = Promise.withResolvers();
      const query = lockerProvider();
      query.maybeSingle.mockResolvedValueOnce({ data: store }).mockResolvedValueOnce({
        data: { ...store, id: 'south', name: 'South Club' },
      });
      query.order.mockReturnValueOnce(pending.promise);
      page(
        '/team-locker/north',
        <>
          <Link to="/team-locker/south">Switch club</Link>
          <Routes>
            <Route path="/team-locker/:slug" element={<TeamLockerPage />} />
          </Routes>
        </>,
      );
      await waitFor(() => expect(query.order).toHaveBeenCalledTimes(1));
      fireEvent.click(screen.getByRole('link', { name: 'Switch club' }));
      expect(await screen.findByText('South Club')).toBeVisible();
      await act(async () => {
        if (outcome === 'success') pending.resolve({ data: [{ product_id: 'kit' }] });
        else pending.reject(new Error('internal'));
      });
      expect(screen.getByText('South Club')).toBeVisible();
      expect(screen.getByLabelText('0 published')).toBeVisible();
      expect(screen.queryByRole('article')).toBeNull();
      expect(screen.queryByText('Team store unavailable')).toBeNull();
    },
  );
});

const block = (kind, en, ar, options = {}) => ({
  kind,
  path: '/teams-wholesale',
  en,
  ar,
  ...options,
});

function publishedPage(blocks) {
  const edition = readEdition({ revision: 17, blocks });
  return page(
    '/teams-wholesale?product=match-kit#quote',
    <SiteContext.Provider value={edition}>
      <nav>
        <PublishedSections top />
      </nav>
      <main>
        <PublishedSections />
      </main>
    </SiteContext.Provider>,
  );
}

describe('Published sections', () => {
  it('separates navigation and body content, excludes reserved blocks and updates on route change', async () => {
    publishedPage([
      block('announcement', 'New kit deadline', 'موعد الطلب'),
      block('navigation', 'Browse kits', 'تصفح الأطقم', { link: '/shop' }),
      block('faq', 'Choose a quantity.', 'اختر الكمية.', {
        titleEn: 'How do I start?',
        titleAr: 'كيف أبدأ؟',
      }),
      block('social', 'Club updates', 'أخبار النادي', { link: 'https://instagram.com/example' }),
      block('social', 'Invalid link', 'رابط غير صالح', { link: 'https://invalid.example/club' }),
      block('announcement', 'Shop offers', 'عروض المتجر', { path: '/shop' }),
      ...['seo', 'hero', 'product', 'feature'].map((kind) => block(kind, 'Reserved', 'محجوز')),
    ]);
    const nav = screen.getByRole('navigation');
    const main = screen.getByRole('main');
    expect(within(nav).getByText('New kit deadline')).toBeVisible();
    expect(main).not.toHaveTextContent('New kit deadline');
    expect(nav).not.toHaveTextContent('Club updates');
    expect(nav.firstElementChild).toHaveAttribute('data-revision', '17');
    expect(main.firstElementChild).toHaveAttribute('data-revision', '17');
    expect(screen.queryByText(/Reserved|Invalid link|Shop offers/)).toBeNull();
    const summary = within(main).getByText('How do I start?');
    const answer = within(main).getByText('Choose a quantity.');
    expect(answer).not.toBeVisible();
    fireEvent.click(summary);
    expect(answer).toBeVisible();
    const social = within(main).getByRole('link', { name: 'Club updates' });
    expect(social).toHaveAttribute('href', 'https://instagram.com/example');
    expect(social).toHaveAttribute('target', '_blank');
    expect(social).toHaveAttribute('rel', 'noreferrer');
    const browse = within(nav).getByRole('link', { name: 'Browse kits' });
    expect(browse).toHaveAttribute('href', '/shop');
    fireEvent.click(browse);
    expect(await within(nav).findByText('Shop offers')).toBeVisible();
    expect(main).toBeEmptyDOMElement();
  });

  it('uses Arabic headings and accessible video labels, with plain text when the FAQ has no title', () => {
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    const media = { poster: '/media/kit.webp', video: '/media/hero-videos/club.mp4' };
    publishedPage([
      block('video', 'Season preview', 'معاينة الموسم', {
        ...media,
        titleEn: 'Preview',
        titleAr: 'لمحة',
      }),
      block('video', 'Practice reel', 'مقطع التدريب', media),
      block('banner', 'Print options', 'خيارات الطباعة', { poster: '/images/print.png' }),
      block('faq', 'Contact us.', 'تواصل معنا.'),
    ]);
    expect(screen.getByRole('navigation')).toBeEmptyDOMElement();
    expect(screen.getByText('لمحة')).toBeVisible();
    expect(screen.getByText('معاينة الموسم')).toBeVisible();
    expect(screen.queryByText(/Season preview|Practice reel|Preview/)).toBeNull();
    const video = screen.getByLabelText('لمحة');
    expect(video).toHaveAttribute('controls');
    expect(video).toHaveAttribute('poster', media.poster);
    expect(video).toHaveAttribute('preload', 'none');
    expect(video).toHaveProperty('muted', true);
    expect(screen.getByLabelText('مقطع التدريب')).toHaveAttribute('src', media.video);
    const image = screen.getByAltText('');
    expect(image).toHaveAttribute('src', '/images/print.png');
    expect(image).toHaveAttribute('loading', 'lazy');
    expect(screen.getByText('تواصل معنا.').closest('details')).toBeNull();
  });

  it('applies product copy and feature order only to eligible catalog entries', () => {
    const plain = { id: 'not-yet-published' };
    const edition = readEdition({
      revision: 18,
      blocks: [
        block('product', 'Made for practice', 'مخصص للتدريب', { path: '/products/warmup-kit' }),
        block('feature', 'Practice kits', 'أطقم التدريب', {
          path: '/',
          link: '/products/warmup-kit',
        }),
        block('feature', 'Match kits', 'أطقم اللعب', { link: '/products/match-kit' }),
      ],
    });
    const regular = { id: 'standard', slug: 'standard' };
    const items = [plain, ...products, regular];
    const result = applyEdition(items, edition, '/teams-wholesale');
    expect(result.map((item) => item.id)).toEqual(['warmup', 'kit', plain.id, regular.id]);
    expect(result[0]).toMatchObject({
      editorialRank: 0,
      featured: true,
      editorialDescription: true,
      description: { en: 'Made for practice', ar: 'مخصص للتدريب' },
    });
    expect(result[1]).toMatchObject({ editorialRank: 1, featured: true });
    expect(result[1]).not.toHaveProperty('editorialDescription');
    expect(result[2]).toBe(plain);
    expect(result[3]).toEqual(regular);
    expect(items[1]).not.toHaveProperty('featured');
    expect(applyEdition(items, readEdition({ revision: -1, blocks: [] }), '/')).toBe(items);
  });
});

const csv = 'warehouse_code,sku,on_hand\nLY,TEAM-M,9';
const pick = ({ en }) => en;

function inventoryPanel(state) {
  const rpc = vi.fn();
  boundary.getSupabase.mockResolvedValue({ rpc });
  const run = vi.fn((_task, action) => action());
  const { container } = render(<InventoryCsvManager state={state} pick={pick} run={run} />);
  const input = container.querySelector('input[type="file"]');
  function selectFile(name, contents) {
    const file = new File([], name, { type: 'text/csv' });
    // jsdom lacks File.text in this toolchain. Keep each read asynchronous.
    file.text = async () => contents;
    fireEvent.change(input, { target: { files: [file] } });
  }
  const clear = () => fireEvent.change(input, { target: { files: [] } });
  return { rpc, run, selectFile, clear };
}

function readDownload(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(reader.result);
    reader.readAsText(blob);
  });
}

describe('Inventory CSV', () => {
  it('round-trips quoted SKUs and zero balances through a downloadable CSV and validates before applying', async () => {
    const create = vi.fn(() => 'blob:https://example.invalid/inventory');
    const revoke = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = create;
        static revokeObjectURL = revoke;
      },
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const sku = 'KIT,"M"';
    const { selectFile, rpc } = inventoryPanel({
      warehouseInventory: [
        {
          warehouse: { code: 'LY' },
          variant: { sku },
          on_hand: 0,
          reserved: 0,
          reorder_point: 3,
          verified_at: '2026-01-01',
        },
        {
          warehouse: { code: 'TN' },
          variant_id: 'TEAM-L',
          on_hand: 8,
          reserved: 1,
          reorder_point: 0,
        },
      ],
    });
    fireEvent.click(button('Export Inventory CSV'));
    expect(create).toHaveBeenCalledTimes(1);
    const blob = create.mock.calls[0][0];
    expect(blob.type).toBe('text/csv;charset=utf-8');
    expect(click).toHaveBeenCalledTimes(1);
    const anchor = click.mock.contexts[0];
    expect(anchor.download).toMatch(/^shababuna-inventory-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(anchor.href).toBe('blob:https://example.invalid/inventory');
    expect(revoke).toHaveBeenCalledWith(anchor.href);
    expect(revoke.mock.invocationCallOrder[0]).toBeGreaterThan(click.mock.invocationCallOrder[0]);
    const exported = await readDownload(blob);
    expect(exported).toBe(
      [
        'warehouse_code,sku,on_hand,reserved,reorder_point,verified_at',
        'LY,"KIT,""M""",0,0,3,2026-01-01',
        'TN,TEAM-L,8,1,0,',
      ].join('\n'),
    );

    rpc
      .mockImplementationOnce(async (_name, params) => ({
        data: {
          ok: true,
          batchId: params.p_batch_id,
          dryRun: true,
          errors: [],
          preview: [
            {
              warehouseId: 'west',
              warehouseCode: 'LY',
              variantId: 'medium',
              sku,
              beforeOnHand: 7,
              afterOnHand: 0,
              reserved: 0,
            },
            {
              warehouseId: 'east',
              warehouseCode: 'TN',
              variantId: 'large',
              sku: 'TEAM-L',
              beforeOnHand: 8,
              afterOnHand: 8,
              reserved: 1,
            },
          ],
        },
      }))
      .mockResolvedValueOnce({ data: { ok: true } });
    selectFile(anchor.download, exported);
    expect(await screen.findByRole('status')).toHaveTextContent('2 rows parsed');
    expect(button('Apply Import')).toBeDisabled();
    fireEvent.click(button('Validate & Preview'));
    expect(await screen.findByText('LY: 7 → 0')).toBeVisible();
    expect(screen.getByText('Reserved: 0')).toBeVisible();
    const preview = rpc.mock.calls[0][1];
    expect(preview).toEqual({
      p_batch_id: expect.any(String),
      p_source_name: anchor.download,
      p_rows: [
        { warehouse_code: 'LY', sku, on_hand: '0', reorder_point: '3', row_number: 2 },
        { warehouse_code: 'TN', sku: 'TEAM-L', on_hand: '8', reorder_point: '0', row_number: 3 },
      ],
      p_dry_run: true,
    });
    fireEvent.click(button('Apply Import'));
    await waitFor(() =>
      expect(rpc).toHaveBeenLastCalledWith('staff_apply_inventory_batch', {
        ...preview,
        p_dry_run: false,
      }),
    );
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it.each(['success', 'failure'])(
    'discards a delayed read %s when the selection is cleared',
    async (outcome) => {
      const { run, selectFile, clear } = inventoryPanel(null);
      expect(button('Export Inventory CSV')).toBeDisabled();
      const read = Promise.withResolvers();
      selectFile('old.csv', read.promise);
      clear();
      await act(async () => {
        if (outcome === 'success') read.resolve(csv);
        else read.reject(new Error('old_file_unavailable'));
      });
      expect(screen.queryByRole('status')).toBeNull();
      expect(button('Validate & Preview')).toBeDisabled();
      expect(button('Apply Import')).toBeDisabled();
      expect(run).not.toHaveBeenCalled();
    },
  );

  it('surfaces an unreadable file, rejects malformed quotes, and recovers with a clean selection', async () => {
    const { run, selectFile } = inventoryPanel({ warehouseInventory: [] });
    expect(button('Export Inventory CSV')).toBeDisabled();
    const read = Promise.withResolvers();
    selectFile('unreadable.csv', read.promise);
    await act(async () => read.reject('Read failed'));
    expect(screen.getByRole('status')).toHaveTextContent('Read failed');
    selectFile('malformed.csv', 'warehouse_code,sku,on_hand\nLY,"TEAM-M,9');
    expect(await screen.findByText('invalid_inventory_csv_quotes')).toBeVisible();
    expect(button('Validate & Preview')).toBeDisabled();
    expect(run).not.toHaveBeenCalled();
    selectFile('valid.csv', csv);
    expect(await screen.findByRole('status')).toHaveTextContent('1 rows parsed');
    expect(button('Validate & Preview')).toBeEnabled();
    expect(button('Apply Import')).toBeDisabled();
  });

  it('withdraws an approved preview when a subsequent validation returns no data', async () => {
    const { selectFile, rpc, run } = inventoryPanel({});
    rpc
      .mockResolvedValueOnce({ data: { ok: true, batchId: 'first' } })
      .mockResolvedValueOnce({ data: null });
    selectFile('review.csv', csv);
    await screen.findByText(/1 rows parsed/);
    fireEvent.click(button('Validate & Preview'));
    await waitFor(() => expect(button('Apply Import')).toBeEnabled());
    fireEvent.click(button('Validate & Preview'));
    await act(async () => {
      await run.mock.results[1].value;
    });
    expect(button('Apply Import')).toBeDisabled();
    expect(rpc.mock.calls.map(([, args]) => args.p_dry_run)).toEqual([true, true]);
  });

  it('keeps a replacement file blocked even if the previous preview arrives late', async () => {
    const { selectFile, rpc, run } = inventoryPanel({});
    const prior = Promise.withResolvers();
    rpc.mockReturnValueOnce(prior.promise).mockResolvedValueOnce({
      data: {
        ok: false,
        batchId: 'review',
        errors: [{ row: 2, sku: 'MISSING', error: 'sku_not_found' }],
        preview: [
          { sku: 'TEAM-M', warehouseCode: 'LY', beforeOnHand: 11, afterOnHand: 9, reserved: 4 },
        ],
      },
    });
    selectFile('old.csv', csv);
    await screen.findByText(/1 rows parsed/);
    fireEvent.click(button('Validate & Preview'));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(1));
    selectFile('replacement.csv', csv + '\nLY,MISSING,8');
    await screen.findByText(/2 rows parsed/);
    fireEvent.click(button('Validate & Preview'));
    expect(await screen.findByText('MISSING · sku_not_found')).toBeVisible();
    await act(async () => {
      prior.resolve({ data: { ok: true, batchId: 'old' } });
      await run.mock.results[0].value;
    });
    expect(screen.getByText('Row 2')).toBeVisible();
    expect(screen.getByText('MISSING · sku_not_found')).toBeVisible();
    expect(screen.getByText('LY: 11 → 9')).toBeVisible();
    expect(button('Apply Import')).toBeDisabled();
  });

  it('shows partial provider diagnostics without authorizing an incomplete batch', async () => {
    const { selectFile, rpc } = inventoryPanel({});
    rpc.mockResolvedValue({
      data: {
        ok: false,
        errors: [{ error: 'inventory_unavailable' }],
        preview: [{ sku: 'TEAM-M' }],
      },
    });
    selectFile('partial.csv', csv);
    await screen.findByText(/1 rows parsed/);
    fireEvent.click(button('Validate & Preview'));
    expect(await screen.findByText(/inventory_unavailable/)).toBeVisible();
    expect(screen.getByText('TEAM-M')).toBeVisible();
    expect(screen.queryByText(/undefined|null|NaN/)).toBeNull();
    expect(button('Apply Import')).toBeDisabled();
    expect(rpc).toHaveBeenCalledTimes(1);
  });

  it('identifies unnamed imports by ID and offers rollback only for applied batches', async () => {
    const { rpc } = inventoryPanel({
      inventoryImports: [
        { id: 'failed', source_name: 'failed.csv', status: 'failed', row_count: 2, error_count: 1 },
        {
          id: 'approved-import',
          source_name: null,
          status: 'applied',
          row_count: 5,
          error_count: 0,
        },
      ],
    });
    rpc.mockResolvedValue({ data: { ok: true } });
    fireEvent.click(screen.getByText('Recent inventory imports'));
    expect(screen.getByText('failed · 2 rows · 1 errors')).toBeVisible();
    expect(screen.getByText('approved-import')).toBeVisible();
    const rollback = button('Rollback');
    expect(rollback.closest('article')).toHaveTextContent('approved-import');
    fireEvent.click(rollback);
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('staff_rollback_inventory_batch', {
        p_batch_id: 'approved-import',
      }),
    );
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});
