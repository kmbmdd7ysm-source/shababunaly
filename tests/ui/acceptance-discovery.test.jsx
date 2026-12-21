import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ShareButtons from '../../src/components/common/ShareButtons';
import Recommendations from '../../src/components/recommendations/Recommendations';
import CoachesPage from '../../src/pages/CoachesPage';
import EventsPage from '../../src/pages/EventsPage';
import ProgramsPage from '../../src/pages/ProgramsPage';
import OnlineTrainingPage from '../../src/pages/OnlineTrainingPage';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';

const fixture = vi.hoisted(() => ({
  share: vi.fn(),
  native: vi.fn(),
  write: vi.fn(),
  open: vi.fn(),
  request: vi.fn(),
  addItem: vi.fn(),
  toggle: vi.fn(),
  products: [],
  recent: [],
  saved: [],
  bag: [],
}));

// Observe the component's handoff. These cases never send or copy a link.
vi.mock('../../src/utils/sharing.ts', () => ({ share: fixture.share }));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({
    products: fixture.products,
    capabilities: { cart: false },
    isLowStock: () => false,
  }),
}));
vi.mock('../../src/context/CartContext', () => ({
  useCart: () => ({ items: fixture.bag, addItem: fixture.addItem }),
}));
vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({ countryCode: 'LY', format: (value) => String(value) }),
}));
vi.mock('../../src/hooks/useRecentlyViewed', () => ({
  useRecentlyViewed: () => ({ ids: fixture.recent }),
}));
vi.mock('../../src/hooks/useWishlist', () => ({
  useWishlist: () => ({
    ids: fixture.saved,
    has: (id) => fixture.saved?.includes(id) ?? false,
    toggle: fixture.toggle,
  }),
}));
vi.mock('../../src/components/common/SmartImage', () => ({ default: () => null }));

const local = (child) => (
  <MemoryRouter>
    <LanguageProvider>{child}</LanguageProvider>
  </MemoryRouter>
);
const selectLanguage = (lang) => localStorage.setItem(STORAGE_KEYS.language, lang);
const setSharing = (enabled) => {
  vi.stubGlobal('navigator', {
    clipboard: { writeText: fixture.write },
    ...(enabled && { share: fixture.native }),
  });
};
const click = async (name) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }));
  });
};

beforeEach(() => {
  fixture.products = [];
  fixture.recent = [];
  fixture.saved = [];
  fixture.bag = [];
  fixture.share.mockResolvedValue(true);
  fixture.request.mockRejectedValue(new Error('unexpected external request'));
  vi.stubGlobal('fetch', fixture.request);
  vi.stubGlobal('open', fixture.open);
  setSharing(false);
  history.replaceState({}, '', '/products/test-kit?color=blue#details');
  selectLanguage('en');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.removeItem(STORAGE_KEYS.language);
  history.replaceState({}, '', '/');
  expect(fixture.native).not.toHaveBeenCalled();
  expect(fixture.write).not.toHaveBeenCalled();
  expect(fixture.open).not.toHaveBeenCalled();
  expect(fixture.request).not.toHaveBeenCalled();
});

describe('Localized sharing controls', () => {
  it('displays the supplied label and forwards the visible product link to each selected method', async () => {
    const title = 'Jersey & shorts';
    const text = 'Training kit · قميص';
    render(
      local(<ShareButtons label={<strong>Share this kit</strong>} title={title} text={text} />),
    );
    expect(screen.getByText('Share this kit')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
    const address = window.location.href;
    for (const [label, method] of [
      ['WhatsApp', 'whatsapp'],
      ['X', 'x'],
      ['Email', 'email'],
    ]) {
      await click(label);
      expect(fixture.share).toHaveBeenLastCalledWith({ method, title, text, url: address });
    }
    expect(fixture.share).toHaveBeenCalledTimes(3);
    expect(window.location.href).toBe(address);
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeInTheDocument();
  });

  it('offers native sharing only when supported and recovers from cancellation without copying', async () => {
    selectLanguage('ar');
    setSharing(true);
    fixture.share.mockRejectedValueOnce(new DOMException('cancelled', 'AbortError'));
    render(local(<ShareButtons title="حقيبة التدريب" />));
    await click('مشاركة');
    expect(fixture.share).toHaveBeenCalledExactlyOnceWith({
      method: 'native',
      title: 'حقيبة التدريب',
      url: window.location.href,
    });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'نسخ الرابط' })).toBeEnabled();
    await click('البريد');
    expect(fixture.share).toHaveBeenLastCalledWith({
      method: 'email',
      title: 'حقيبة التدريب',
      url: window.location.href,
    });
    expect(screen.getByRole('button', { name: 'واتساب' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'إكس' })).toBeEnabled();
  });

  it.each([
    ['en', 'Copy Link', 'Copied'],
    ['ar', 'نسخ الرابط', 'تم النسخ'],
  ])(
    'acknowledges successful copying in %s for 1.8 seconds only after completion',
    async (lang, copy, copied) => {
      vi.useFakeTimers();
      selectLanguage(lang);
      const pending = Promise.withResolvers();
      fixture.share.mockReturnValueOnce(pending.promise);
      render(local(<ShareButtons />));
      await click(copy);
      expect(fixture.share).toHaveBeenCalledExactlyOnceWith({
        method: 'copy',
        url: window.location.href,
      });
      expect(screen.getByRole('button', { name: copy })).toBeVisible();
      await act(async () => {
        pending.resolve(true);
      });
      expect(screen.getByRole('button', { name: copied })).toBeVisible();
      act(() => vi.advanceTimersByTime(1799));
      expect(screen.getByRole('button', { name: copied })).toBeVisible();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByRole('button', { name: copy })).toBeVisible();
      expect(screen.queryByRole('button', { name: copied })).not.toBeInTheDocument();
    },
  );

  it('keeps the copy action available after a permission denial and forwards fresh props on retry', async () => {
    vi.useFakeTimers();
    fixture.share.mockRejectedValueOnce(new DOMException('denied', 'NotAllowedError'));
    const view = render(local(<ShareButtons text="Training item" />));
    await click('Copy Link');
    expect(screen.getByRole('button', { name: 'Copy Link' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Copied' })).not.toBeInTheDocument();
    history.replaceState({}, '', '/products/new-kit');
    view.rerender(local(<ShareButtons title="New kit" />));
    await click('Copy Link');
    expect(fixture.share).toHaveBeenLastCalledWith({
      url: window.location.href,
      title: 'New kit',
      method: 'copy',
    });
    expect(screen.getByRole('button', { name: 'Copied' })).toBeVisible();
    act(() => vi.advanceTimersByTime(1800));
  });

  it('keeps the caller’s label in a standalone preview without serializing the share payload', () => {
    const markup = renderToStaticMarkup(
      <ShareButtons label="Share this preview" title="Sample draft" text="Example message" />,
    );
    expect(markup).toContain('Share this preview');
    expect(markup).not.toContain('Sample draft');
    expect(markup).not.toContain('Example message');
    expect(markup).not.toContain(window.location.href);
    expect(fixture.share).not.toHaveBeenCalled();
  });

  it('renders an inert static preview with no browser or device sharing APIs', () => {
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('navigator', undefined);
    const markup = renderToStaticMarkup(
      <LanguageProvider>
        <ShareButtons label="Available actions" />
      </LanguageProvider>,
    );
    expect(markup).toContain('Available actions');
    expect(markup).toContain('Copy Link');
    expect(markup).not.toContain('>Share<');
    expect(fixture.share).not.toHaveBeenCalled();
  });
});

const product = (id, extra = {}) => ({
  id,
  slug: 'test-' + id,
  category: 'training',
  name: { en: 'Item ' + id, ar: 'منتج ' + id },
  price: 20,
  ...extra,
});
const cards = () => screen.getAllByRole('article');
const ids = () => cards().map((card) => card.dataset.productId);

describe('Catalog recommendations', () => {
  it('limits the list to four ranked items, excludes the current and sold-out items and preserves catalog order', () => {
    const current = product('current', {
      category: 'uniforms',
      collection: 'summer',
      tags: ['court'],
    });
    fixture.products = [
      current,
      product('recent', { collection: 'summer', newArrival: true }),
      product('other', { category: 'uniforms' }),
      product('sold', { ...current, id: 'sold', availability: 'sold-out', bestSeller: true }),
      product('saved', { category: 'uniforms', newArrival: true }),
      product('bag', { collection: 'summer', bestSeller: true }),
      product('match', { category: 'uniforms', collection: 'summer', tags: ['court'] }),
    ];
    const before = fixture.products.map((item) => item.id);
    fixture.saved = ['saved'];
    fixture.recent = ['recent'];
    fixture.bag = [{ id: 'bag' }];
    render(local(<Recommendations current={current} />));
    expect(screen.getByText('PERSONALIZED')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Recommended for you' })).toBeVisible();
    expect(ids()).toEqual(['match', 'saved', 'bag', 'recent']);
    expect(fixture.products.map((item) => item.id)).toEqual(before);
    for (const card of cards()) {
      const id = card.dataset.productId;
      expect(within(card).getByText('Item ' + id)).toHaveAttribute('href', '/products/test-' + id);
    }
    expect(fixture.addItem).not.toHaveBeenCalled();
    expect(fixture.toggle).not.toHaveBeenCalled();
  });

  it('responds to changed saved, recent and bag contents without carrying another shopper’s preferences forward', () => {
    fixture.products = ['z', 'a', 'c', 'b'].map((id) => product(id));
    fixture.saved = ['z'];
    fixture.bag = [{ id: 'z' }];
    fixture.recent = ['c'];
    const view = render(local(<Recommendations />));
    expect(ids()).toEqual(['c', 'z', 'a', 'b']);
    fixture.saved = [];
    fixture.bag = [{ id: 'b' }];
    fixture.recent = [];
    view.rerender(local(<Recommendations />));
    expect(ids()).toEqual(['b', 'a', 'c', 'z']);
    fixture.saved = undefined;
    fixture.bag = undefined;
    view.rerender(local(<Recommendations />));
    expect(ids()).toEqual(['a', 'b', 'c', 'z']);
  });

  it('uses Arabic labels and keeps the matching product destination in a right-to-left layout', () => {
    selectLanguage('ar');
    fixture.products = [product('kit', { name: { en: 'Practice shirt', ar: 'قميص التدريب' } })];
    render(local(<Recommendations current={null} />));
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getByRole('heading', { name: 'مقترحة لك' })).toBeVisible();
    expect(screen.getByText('مختارة لك')).toBeVisible();
    expect(screen.getByText('قميص التدريب')).toHaveAttribute('href', '/products/test-kit');
    expect(screen.queryByText('Practice shirt')).not.toBeInTheDocument();
  });

  it('omits the recommendations section when there is no eligible alternative', () => {
    const current = product('current');
    const view = render(local(<Recommendations current={current} />));
    expect(view.container).toBeEmptyDOMElement();
    fixture.products = [current, product('sold', { availability: 'sold-out' })];
    view.rerender(local(<Recommendations current={current} />));
    expect(view.container).toBeEmptyDOMElement();
    fixture.products.push(product('available'));
    view.rerender(local(<Recommendations current={current} />));
    expect(ids()).toEqual(['available']);
  });
});

// Render the individual Shababuna components only. No application routes are
// registered and no link is activated, including links to the existing shop.
const informationPages = [
  {
    Page: CoachesPage,
    path: '/coaches',
    en: {
      title: 'Coaches',
      notice: /profiles publish here when approved/i,
      links: [
        ['About', '/about'],
        ['Contact', '/contact'],
      ],
    },
    ar: {
      title: 'المدربون',
      notice: /عند اعتمادها/,
      links: [
        ['من نحن', '/about'],
        ['تواصل', '/contact'],
      ],
    },
  },
  {
    Page: EventsPage,
    path: '/events',
    en: {
      title: 'Events',
      notice: /appear here when confirmed/i,
      links: [['Contact', '/contact']],
    },
    ar: { title: 'الفعاليات', notice: /هنا عند تأكيدها/, links: [['تواصل', '/contact']] },
  },
  {
    Page: ProgramsPage,
    path: '/programs',
    en: {
      title: 'Programs',
      notice: /as schedules are confirmed/i,
      links: [
        ['Browse LHA Store', '/lha-store'],
        ['Contact', '/contact'],
      ],
    },
    ar: {
      title: 'البرامج',
      notice: /عند تأكيد الجداول/,
      links: [
        ['تصفح متجر LHA', '/lha-store'],
        ['تواصل', '/contact'],
      ],
    },
  },
  {
    Page: OnlineTrainingPage,
    path: '/online-training',
    en: {
      title: 'Online Training',
      notice: /digital training products and sessions/i,
      links: [['LHA Store', '/lha-store']],
    },
    ar: {
      title: 'التدريب أونلاين',
      notice: /منتجات وجلسات التدريب الرقمية/,
      links: [['متجر LHA', '/lha-store']],
    },
  },
];

describe.each(['en', 'ar'])('Unpublished Shababuna information components in %s', (lang) => {
  it.each(informationPages)(
    'identifies $path and presents its localized publication notice and internal links',
    (entry) => {
      const { Page, path } = entry;
      const { title, notice, links } = entry[lang];
      selectLanguage(lang);
      const initialAddress = window.location.href;
      const view = render(local(<Page />));
      expect(document.documentElement).toHaveAttribute('lang', lang);
      expect(document.documentElement).toHaveAttribute('dir', lang === 'ar' ? 'rtl' : 'ltr');
      expect(screen.getByRole('heading', { name: title, level: 1 })).toBeVisible();
      expect(screen.getByRole('banner')).toHaveTextContent(notice);
      expect(view.container.querySelector('.lead')).toHaveTextContent(
        lang === 'ar' ? 'قريبًا' : 'Coming soon',
      );
      expect(document.title).toContain(title);
      const canonical = document.head.querySelector('link[rel="canonical"]');
      expect(new URL(canonical.href).pathname).toBe(path);
      expect(document.head.querySelector('meta[property="og:locale"]')).toHaveAttribute(
        'content',
        lang === 'ar' ? 'ar_AR' : 'en_US',
      );
      expect(document.head.querySelector('meta[name="description"]').content).toContain(
        lang === 'ar' ? 'شبابنا' : 'Shababuna',
      );
      expect(screen.getAllByRole('link')).toHaveLength(links.length);
      for (const [name, href] of links) {
        const link = screen.getByRole('link', { name });
        expect(link).toHaveAttribute('href', href);
        expect(link).not.toHaveAttribute('target');
      }
      expect(view.container.querySelector('form,article,iframe,audio,video,img')).toBeNull();
      expect(window.location.href).toBe(initialAddress);
      expect(fixture.share).not.toHaveBeenCalled();
    },
  );
});
