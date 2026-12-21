// @vitest-environment-options { "url": "https://store.example.invalid/" }
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../src/config';
import { BRAND } from '../../src/config/brand';
import { getDepartmentArt } from '../../src/data/departmentArtDirection';
import { EDITORIAL } from '../../src/data/editorialAssets';
import { LanguageProvider, useLanguage } from '../../src/context/LanguageContext';
import { CommerceProvider, useCommerce } from '../../src/context/CommerceContext';
import { ReadinessProvider } from '../../src/context/ReadinessContext';
import {
  writeCountryPreference,
  writeCurrencyPreference,
} from '../../src/services/commercePreferences';
import Dossier from '../../src/components/composition/Dossier';
import RouteMasthead from '../../src/components/composition/RouteMasthead';
import StudioShell from '../../src/components/custom/studio/StudioShell';
import AnnouncementStack from '../../src/components/layout/AnnouncementStack';
import ReadinessBanner from '../../src/components/layout/ReadinessBanner';
import PerformanceProfile from '../../src/components/product/PerformanceProfile';
import ProductPlinth from '../../src/components/shop/ProductPlinth';
import PurchaseActions from '../../src/components/shop/PurchaseActions';

// The guest provider still handles conversion, storage and Arabic formatting.
// Keep the two remote commerce settings requests local to this fixture.
vi.mock('../../src/services/commerceSettings', () => ({
  fetchUsdToLydRate: async () => 9,
  fetchPublicShippingRates: async () => ({}),
}));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('dir');
});

function renderComponent(content, lang = 'en') {
  localStorage.setItem(STORAGE_KEYS.language, lang);
  const view = (children) => (
    <MemoryRouter>
      <LanguageProvider>{children}</LanguageProvider>
    </MemoryRouter>
  );
  const { rerender, ...rest } = render(view(content));
  return { ...rest, replace: (children) => rerender(view(children)) };
}

const button = (name, root = screen) => root.getByRole('button', { name });
const click = (name, root) => fireEvent.click(button(name, root));
const link = (name, root = screen) => root.getByRole('link', { name });

describe('indexed help documents', () => {
  it('matches each accessible contents link to the corresponding heading and body', () => {
    const chapters = [
      { id: 'timing', title: 'Delivery times', body: <p>Check the estimate on your order.</p> },
      { title: 'Returns', body: <p>Keep the delivery receipt.</p> },
    ];
    renderComponent(
      <Dossier
        chapters={chapters}
        meta="Updated in July"
        lede="Before you order"
        aside={<a href="/help">Contact support</a>}
      />,
    );
    const contents = within(screen.getByRole('navigation', { name: 'Contents' }));
    expect(contents.getAllByRole('listitem')).toHaveLength(2);
    expect(link('Contact support', contents)).toHaveAttribute('href', '/help');
    expect(link('Delivery times', contents)).toHaveAttribute('href', '#timing');
    for (const [index, { title }] of chapters.entries()) {
      const destination = link(title, contents).hash.slice(1);
      const section = document.getElementById(destination);
      expect(section).toContainElement(screen.getByRole('heading', { level: 2, name: title }));
      expect(section).toHaveTextContent(
        index === 0 ? 'Check the estimate' : 'Keep the delivery receipt',
      );
      const number = String(index + 1).padStart(2, '0');
      expect(within(section).getByText(number)).toHaveAttribute('aria-hidden', 'true');
      expect(within(link(title, contents)).getByText(number)).toHaveAttribute(
        'aria-hidden',
        'true',
      );
    }
    expect(screen.getByText('Updated in July')).toBeVisible();
    expect(screen.getByText('Before you order')).toBeVisible();
  });

  it('isolates generated anchors for two Arabic guides with the same chapter titles', () => {
    const guide = (text) => <Dossier chapters={[{ title: 'القياس', body: <p>{text}</p> }]} />;
    renderComponent(
      <>
        {guide('طول القميص')}
        {guide('عرض الصدر')}
      </>,
      'ar',
    );
    const indexes = screen.getAllByRole('navigation', { name: 'المحتويات' });
    const links = indexes.map((index) => link('القياس', within(index)));
    expect(links).toHaveLength(2);
    expect(links[0].hash).not.toBe(links[1].hash);
    expect(document.getElementById(links[0].hash.slice(1))).toHaveTextContent('طول القميص');
    expect(document.getElementById(links[1].hash.slice(1))).toHaveTextContent('عرض الصدر');
    expect(document.documentElement.dir).toBe('rtl');
  });

  it('does not leave stale navigation or optional copy when the chapter list is cleared', () => {
    const { replace } = renderComponent(
      <Dossier chapters={[{ title: 'Tracking', body: 'Delivery status' }]} lede="Shipping" />,
    );
    expect(link('Tracking')).toBeVisible();
    replace(<Dossier />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.queryByText('Shipping')).toBeNull();
    expect(screen.queryByText('Delivery status')).toBeNull();
  });
});

describe('page masthead and breadcrumb navigation', () => {
  it('shows one title and no empty trail, summary, figure or action controls on a plain page', () => {
    const { container } = renderComponent(<RouteMasthead title="Order support" />);
    const heading = screen.getByRole('heading', { level: 1, name: 'Order support' });
    expect(heading.closest('section')).toHaveAttribute('data-tone', 'night');
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.querySelector('p')).toBeNull();
  });

  it('distinguishes the current page from parent links and renders an independent call to action', () => {
    renderComponent(
      <RouteMasthead
        title="Team orders"
        index="04"
        eyebrow="Bulk purchases"
        tone="chalk"
        lede="Find the right fit for your team."
        trail={[{ label: 'Support', to: '/help' }, { label: 'Team orders' }]}
        figure={{ value: '10+', label: 'Units' }}
      >
        <a href="/teams-wholesale">Request a quote</a>
      </RouteMasthead>,
    );
    const trail = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
    expect(link('Home', trail)).toHaveAttribute('href', '/');
    expect(link('Support', trail)).toHaveAttribute('href', '/help');
    expect(trail.getByText('Team orders')).toHaveAttribute('aria-current', 'page');
    expect(trail.queryByRole('link', { name: 'Team orders' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Team orders' }).closest('section')).toHaveAttribute(
      'data-tone',
      'chalk',
    );
    expect(screen.getByText('04')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByText('Bulk purchases')).toBeVisible();
    expect(screen.getByText('10+').parentElement).toHaveTextContent('Units');
    expect(screen.getByText('Find the right fit for your team.')).toBeVisible();
    expect(link('Request a quote')).toHaveAttribute('href', '/teams-wholesale');
  });

  it('keeps a numeric figure left-to-right in Arabic and hides an empty breadcrumb trail', () => {
    renderComponent(
      <RouteMasthead
        index="02"
        title="التوصيل"
        trail={[]}
        figure={{ value: '24–72', label: 'ساعة' }}
      />,
      'ar',
    );
    expect(screen.getByRole('heading', { name: 'التوصيل' })).toBeVisible();
    expect(screen.getByText('24–72')).toHaveClass('gw-isolate-ltr');
    expect(screen.getByText('ساعة')).toBeVisible();
    expect(screen.getByText('02')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.queryByRole('navigation')).toBeNull();
  });
});

const steps = [
  { key: 'style', en: 'Choose style', ar: 'اختر التصميم' },
  { key: 'names', en: 'Player names', ar: 'أسماء اللاعبين' },
  { key: 'review', en: 'Review', ar: 'المراجعة' },
];
function Studio({ onStep }) {
  const { pick } = useLanguage();
  const [step, select] = useState('style');
  const active = steps.find((entry) => entry.key === step);
  return (
    <StudioShell
      pick={pick}
      steps={steps}
      step={step}
      setStep={(key) => {
        onStep(key);
        select(key);
      }}
      stage={
        <figure>
          <figcaption>Club kit</figcaption>
        </figure>
      }
    >
      <h2>{pick(active)}</h2>
    </StudioShell>
  );
}
describe('customization step controls', () => {
  it.each([
    ['en', 'Customize steps', 'Choose style', 'Player names', 'Review', 'Help'],
    ['ar', 'خطوات التخصيص', 'اختر التصميم', 'أسماء اللاعبين', 'المراجعة', 'مساعدة'],
  ])(
    'changes the active panel without replacing the preview in %s',
    (language, heading, style, names, review, help) => {
      const onStep = vi.fn();
      renderComponent(<Studio onStep={onStep} />, language);
      const nav = within(screen.getByRole('navigation', { name: heading }));
      expect(nav.getAllByRole('button')).toHaveLength(3);
      expect(button(style, nav)).toHaveAttribute('aria-current', 'step');
      const preview = screen.getByRole('figure');
      for (const target of [names, review, style]) {
        click(target, nav);
        expect(nav.getByRole('button', { current: 'step' })).toBe(button(target, nav));
        expect(screen.getByRole('heading')).toHaveTextContent(target);
        expect(screen.getByRole('figure')).toBe(preview);
      }
      expect(onStep.mock.calls.flat()).toEqual(['names', 'review', 'style']);
      expect(link(help, nav)).toHaveAttribute('href', '/help');
    },
  );
});

const fact = (name, scope = screen) => scope.getByText(name, { selector: 'dt' }).nextElementSibling;
describe('shoe performance evidence', () => {
  it('omits unverified, unstructured and non-finite scores and their associated sources', () => {
    const product = {
      performanceProfile: {
        cushioning: 9,
        traction: { value: 8, verified: false, source: 'Unconfirmed review' },
        support: { value: 'unknown', verified: true, source: 'Incomplete report' },
      },
    };
    renderComponent(<PerformanceProfile product={product} />);
    const region = screen.getByRole('region', { name: 'Performance profile' });
    expect(region).toHaveTextContent('We do not invent scores.');
    expect(screen.getByRole('note')).toHaveTextContent('Not verified');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.queryByText('Unconfirmed review')).toBeNull();
    expect(screen.queryByText('Incomplete report')).toBeNull();
    for (const label of ['Best for', 'Court', 'Play style', 'Wide-foot fit']) {
      expect(fact(label)).toHaveTextContent('Not verified');
    }
  });

  it('displays verified scores with their source and only the supplied playing attributes', () => {
    const product = {
      positions: ['Guard', 'Forward'],
      playStyles: [' Transition ', '', 'Shooting'],
      courtTypes: ['Indoor'],
      wideFoot: true,
      performanceProfile: {
        cushioning: { value: 8.25, verified: true, source: 'Lab report 42' },
        traction: { value: 7, verified: true },
        support: { value: 9, verified: false },
      },
    };
    renderComponent(<PerformanceProfile product={product} />);
    expect(screen.getByText(/Only verified product data/)).toBeVisible();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.getAllByRole('progressbar')).toHaveLength(2);
    const cushion = screen.getByRole('progressbar', { name: 'Cushioning 8.25 / 10' });
    expect(cushion.value).toBe(8.25);
    expect(cushion.max).toBe(10);
    expect(cushion.parentElement).toHaveTextContent('8.3/10');
    expect(cushion.parentElement).toHaveTextContent('Lab report 42');
    const traction = screen.getByRole('progressbar', { name: 'Traction 7 / 10' });
    expect(traction.parentElement).toHaveTextContent('7.0/10');
    expect(traction.parentElement).not.toHaveTextContent('Lab report 42');
    expect(screen.queryByText('Support')).toBeNull();
    expect(fact('Best for')).toHaveTextContent('Guard · Forward');
    expect(fact('Court')).toHaveTextContent('Indoor');
    expect(fact('Play style')).toHaveTextContent('Transition · Shooting');
    expect(fact('Wide-foot fit')).toHaveTextContent('Yes');
  });

  it('distinguishes a verified negative fit from unknown fit and bounds Arabic meters at both ends', () => {
    const product = {
      wideFoot: true,
      performanceProfile: {
        wideFoot: false,
        courtFeel: { value: 12, verified: true },
        durability: { value: -1, verified: true },
      },
    };
    const { replace } = renderComponent(<PerformanceProfile product={product} />, 'ar');
    expect(screen.getByRole('region', { name: 'ملف الأداء' })).toBeVisible();
    expect(fact('للقدم العريضة')).toHaveTextContent('لا');
    expect(screen.getByRole('progressbar', { name: 'الإحساس بالملعب 10 / 10' }).value).toBe(10);
    expect(screen.getByRole('progressbar', { name: 'المتانة 0 / 10' }).value).toBe(0);
    replace(<PerformanceProfile product={{}} />);
    expect(fact('للقدم العريضة')).toHaveTextContent('غير موثق');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent('غير موثق');
  });
});

function Buyer({ onAdd, initial = 1, ...props }) {
  const [quantity, change] = useState(initial);
  const [favorite, toggle] = useState(false);
  return (
    <PurchaseActions
      {...props}
      quantity={quantity}
      onQuantityChange={change}
      favorite={favorite}
      onFavorite={() => toggle((active) => !active)}
      onAdd={() => onAdd(quantity)}
    />
  );
}

describe('purchase controls', () => {
  it('constrains a bulk order at both boundaries and submits the chosen quantity', () => {
    const add = vi.fn();
    renderComponent(<Buyer initial={6} min={6} max={8} onAdd={add} />);
    const controls = screen.getByRole('group', { name: 'Quantity' });
    const live = controls.querySelector('[aria-live="polite"]');
    const lower = button('Decrease quantity');
    const raise = button('Increase quantity');
    expect(lower).toBeDisabled();
    fireEvent.click(lower);
    expect(live).toHaveTextContent('6');
    fireEvent.click(raise);
    expect(lower).toBeEnabled();
    fireEvent.click(raise);
    expect(raise).toBeDisabled();
    fireEvent.click(raise);
    expect(live).toHaveTextContent('8');
    fireEvent.click(lower);
    expect(live).toHaveTextContent('7');
    expect(raise).toBeEnabled();
    expect(add).not.toHaveBeenCalled();
    click('Add to Bag');
    expect(add).toHaveBeenCalledExactlyOnceWith(7);
  });

  it('preserves the existing quantity when toggling favorites and respects the default order ceiling', () => {
    const add = vi.fn();
    renderComponent(<Buyer initial={98} onAdd={add} />);
    click('Increase quantity');
    expect(button('Increase quantity')).toBeDisabled();
    expect(button('Favorite')).toHaveAttribute('aria-pressed', 'false');
    click('Favorite');
    expect(button('Favorited')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('group', { name: 'Quantity' })).toHaveTextContent('99');
    click('Favorited');
    expect(button('Favorite')).toHaveAttribute('aria-pressed', 'false');
    expect(add).not.toHaveBeenCalled();
    click('Add to Bag');
    expect(add).toHaveBeenCalledExactlyOnceWith(99);
  });

  it('prevents duplicate or disabled purchases while retaining favorite controls and removes optional quantity UI', () => {
    const add = vi.fn();
    const { replace } = renderComponent(<Buyer onAdd={add} addDisabled showQuantity={false} />);
    expect(screen.queryByRole('group')).toBeNull();
    expect(screen.queryByText('Quantity')).toBeNull();
    expect(button('Add to Bag')).toBeDisabled();
    expect(button('Add to Bag')).toHaveAttribute('aria-busy', 'false');
    click('Add to Bag');
    click('Favorite');
    replace(<Buyer onAdd={add} adding showQuantity={false} />);
    expect(button('Adding…')).toBeDisabled();
    expect(button('Adding…')).toHaveAttribute('aria-busy', 'true');
    expect(button('Favorited')).toBeEnabled();
    click('Adding…');
    expect(add).not.toHaveBeenCalled();
    replace(<Buyer onAdd={add} />);
    expect(button('Add to Bag')).toBeEnabled();
    expect(button('Decrease quantity')).toBeDisabled();
    click('Add to Bag');
    expect(add).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('offers localized Arabic labels and preserves the selected quantity when adding starts', () => {
    const add = vi.fn();
    const { replace } = renderComponent(<Buyer onAdd={add} />, 'ar');
    expect(button('إنقاص الكمية')).toBeDisabled();
    click('زيادة الكمية');
    click('المفضلة');
    expect(button('في المفضلة')).toHaveAttribute('aria-pressed', 'true');
    click('أضف إلى الحقيبة');
    expect(add).toHaveBeenCalledExactlyOnceWith(2);
    replace(<Buyer onAdd={add} adding />);
    expect(screen.getByRole('group', { name: 'الكمية' })).toHaveTextContent('2');
    expect(button('جارٍ الإضافة…')).toBeDisabled();
  });

  it('keeps the parent quantity authoritative when a read-only owner supplies no change callback', () => {
    const onAdd = vi.fn();
    renderComponent(<PurchaseActions quantity={2} onAdd={onAdd} />);
    click('Increase quantity');
    expect(screen.getByRole('group', { name: 'Quantity' })).toHaveTextContent('2');
    expect(onAdd).not.toHaveBeenCalled();
  });
});

async function store(content, { language = 'en', country = 'LY', currency = 'USD' } = {}) {
  writeCountryPreference(null, country);
  writeCurrencyPreference(null, currency);
  let mounted;
  await act(async () => {
    mounted = renderComponent(<CommerceProvider>{content}</CommerceProvider>, language);
  });
  return mounted;
}

const shoe = {
  slug: 'guard-low',
  name: { en: 'Guard Low', ar: 'حذاء الحارس' },
  category: 'footwear',
  brand: 'Court',
  image: '/images/products/guard.webp',
  price: 45,
  readyToShip: false,
};
const frames = Array.from({ length: 24 }, (_, i) => '/images/products/turn-' + i + '.webp');
function WithCurrencySwitch() {
  const { setCurrency } = useCommerce();
  return (
    <>
      <ProductPlinth product={shoe} />
      <button type="button" onClick={() => setCurrency('LYD')}>
        Use dinars
      </button>
    </>
  );
}
describe('featured product presentation', () => {
  it('matches the title, image and action link to one product and prioritizes the first colour photograph', async () => {
    const product = {
      ...shoe,
      readyToShip: true,
      compareAt: 65,
      colors: [{ image: '/images/products/blue.webp' }, { image: '/images/products/red.webp' }],
    };
    await store(<ProductPlinth product={product} index={1} eager />);
    const article = screen.getByRole('article');
    expect(article).toHaveAttribute('data-flip', 'yes');
    const links = within(article).getAllByRole('link');
    expect(links).toHaveLength(3);
    for (const anchor of links) expect(anchor).toHaveAttribute('href', '/products/guard-low');
    expect(links[0]).toHaveAccessibleName('Guard Low');
    expect(screen.getByRole('heading', { name: 'Guard Low', level: 3 })).toContainElement(links[1]);
    expect(links[2]).toHaveAccessibleName(/Open product/);
    const image = links[0].querySelector('img');
    expect(image).toHaveAttribute('src', '/images/products/blue.webp');
    expect(image).toHaveAttribute('alt', '');
    expect(image).toHaveAttribute('loading', 'eager');
    expect(image).toHaveAttribute('fetchpriority', 'high');
    expect(screen.getByText('$45')).toHaveClass('price-now--sale');
    expect(screen.getByText('$65')).toHaveClass('price-was');
    expect(fact('Department')).toHaveTextContent('footwear');
    expect(fact('Colourways')).toHaveTextContent('2');
    expect(fact('Viewing')).toHaveTextContent('Multi-angle');
    expect(fact('Availability')).toHaveTextContent('Ready to ship');
  });

  it('uses one lazy still and updates the rendered amount when the shared currency changes', async () => {
    await store(<WithCurrencySwitch />);
    const article = screen.getByRole('article');
    expect(article).toHaveAttribute('data-flip', 'no');
    const image = article.querySelector('img');
    expect(image).toHaveAttribute('loading', 'lazy');
    expect(image).toHaveAttribute('fetchpriority', 'auto');
    expect(image).toHaveAttribute('src', shoe.image);
    expect(article).toHaveTextContent('$45');
    expect(article.querySelector('.price-was')).toBeNull();
    expect(screen.queryByText('Colourways')).toBeNull();
    expect(fact('Viewing')).toHaveTextContent('Single view');
    expect(fact('Availability')).toHaveTextContent('Made to order');
    click('Use dinars');
    expect(article).toHaveTextContent('405 LYD');
    expect(screen.queryByText('$45')).toBeNull();
  });

  it('keeps dinar pricing legible in Arabic and omits an unsubstantiated sale while showing a real model tier', async () => {
    const product = { ...shoe, model3d: '/models/guard.glb', compareAt: 0, readyToShip: true };
    await store(<ProductPlinth product={product} />, { currency: 'LYD', language: 'ar' });
    expect(screen.getByRole('heading', { name: 'حذاء الحارس' })).toBeVisible();
    expect(link(/افتح المنتج/)).toHaveAttribute('href', '/products/guard-low');
    expect(screen.getByText(/405 د\.ل/).parentElement).toHaveAttribute('dir', 'ltr');
    expect(screen.getByRole('article').querySelector('.price-was')).toBeNull();
    expect(fact('العرض')).toHaveTextContent('ثلاثي الأبعاد');
    expect(fact('التوفر')).toHaveTextContent('تسليم فوري');
  });

  it('uses a quote status instead of a phantom price for unpriced spin media', async () => {
    const product = { ...shoe, quoteOnly: true, price: null, spin360: frames };
    await store(<ProductPlinth product={product} />);
    expect(screen.getByText('Price by request')).toBeVisible();
    expect(screen.getByRole('article').querySelector('.price')).toBeNull();
    expect(screen.queryByText('Coming Soon')).toBeNull();
    expect(fact('Viewing')).toHaveTextContent('360 spinset');
  });

  it('keeps unavailable release prices off the page and does not upgrade an incomplete spin set', async () => {
    const product = { ...shoe, price: undefined, comingSoon: true, spin360: frames.slice(0, -1) };
    await store(<ProductPlinth product={product} />, { language: 'ar' });
    expect(screen.getByText('قريباً')).toBeVisible();
    expect(screen.getByRole('article').querySelector('.price')).toBeNull();
    expect(screen.queryByText('السعر عند الطلب')).toBeNull();
    expect(fact('العرض')).toHaveTextContent('صورة واحدة');
  });
});

describe('service readiness and shipping announcements', () => {
  function readinessEnvironment(configured = false) {
    vi.stubEnv('PROD', true);
    vi.stubEnv('VITE_SUPABASE_URL', 'https://identity.example.invalid');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', configured ? 'test-public' : '');
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', configured ? 'test-site' : '');
  }
  const stack = () => (
    <ReadinessProvider>
      <AnnouncementStack />
    </ReadinessProvider>
  );

  it('separates the service warning from the shipping offer, including their dismissal preferences', async () => {
    readinessEnvironment();
    const { unmount } = await store(stack());
    const system = screen.getByRole('status');
    const campaign = screen.getByRole('region', { name: 'Announcements' });
    expect(system).toHaveAttribute('data-open', 'yes');
    expect(system).toHaveTextContent('The store is available');
    expect(system).toHaveTextContent('temporarily unavailable');
    expect(system.nextElementSibling).toBe(campaign);
    expect(campaign).toHaveAttribute('data-open', 'yes');
    expect(link(/Libya delivery/, within(campaign))).toHaveAttribute('href', '/shop');
    click('Dismiss', within(system));
    expect(system).toHaveAttribute('data-open', 'no');
    expect(campaign).toHaveAttribute('data-open', 'yes');
    expect(sessionStorage.getItem('shababuna-readiness-dismissed')).toBe('1');
    expect(sessionStorage.getItem('shababuna-announce-dismissed-v1')).toBeNull();
    unmount();
    await store(stack());
    expect(screen.getByRole('status')).toHaveAttribute('data-open', 'no');
    expect(screen.getByRole('region', { name: 'Announcements' })).toHaveAttribute(
      'data-open',
      'yes',
    );
  });

  it('keeps the Arabic service warning visible when the international shipping notice is dismissed', async () => {
    readinessEnvironment();
    await store(stack(), { language: 'ar', country: 'TN' });
    const system = screen.getByRole('status');
    const campaign = screen.getByRole('region', { name: 'الإعلانات' });
    expect(system).toHaveTextContent('المتجر متاح');
    expect(campaign).toHaveTextContent('يبقى الطلب قيد الانتظار');
    click('إغلاق', within(campaign));
    expect(campaign).toHaveAttribute('data-open', 'no');
    expect(system).toHaveAttribute('data-open', 'yes');
    expect(sessionStorage.getItem('shababuna-readiness-dismissed')).toBeNull();
    click('إغلاق', within(system));
    expect(system).toHaveAttribute('data-open', 'no');
  });

  it('closes the status automatically on a healthy server response without recording a dismissal', async () => {
    readinessEnvironment(true);
    const check = Promise.withResolvers();
    const fetch = vi.fn(() => check.promise);
    vi.stubGlobal('fetch', fetch);
    await store(stack());
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      '/api/readiness',
      expect.objectContaining({ cache: 'no-store', credentials: 'same-origin' }),
    );
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('data-open', 'yes');
    await act(async () => {
      check.resolve(Response.json({ ready: true }));
    });
    expect(status).toHaveAttribute('data-open', 'no');
    expect(document.documentElement.dataset.cloudReadiness).toBe('ready');
    expect(screen.getByRole('region', { name: 'Announcements' })).toHaveAttribute(
      'data-open',
      'yes',
    );
    expect(sessionStorage.getItem('shababuna-readiness-dismissed')).toBeNull();
  });

  it('retains a standalone warning when the readiness service returns an error even with a positive payload', async () => {
    readinessEnvironment(true);
    const fetch = vi.fn().mockResolvedValue(Response.json({ ready: true }, { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    await act(async () => {
      renderComponent(
        <ReadinessProvider>
          <ReadinessBanner />
        </ReadinessProvider>,
      );
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('status')).toHaveAttribute('data-open', 'yes');
    expect(document.documentElement.dataset.cloudReadiness).toBe('degraded');
    expect(screen.queryByRole('region')).toBeNull();
  });
});

// All image checks read the existing storefront assets in place. Resolve the
// source directory first so a standalone test tree can link to the same build.
const sourceRoot = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../src'));
function localImage(path) {
  expect(path).toMatch(/^\/(?:media\/editorial|brand)\/[a-zA-Z0-9_-]+\.(?:jpeg|png|svg)$/);
  const bytes = readFileSync(resolve(sourceRoot, '../public', path.slice(1)));
  if (path.endsWith('.jpeg')) {
    expect(bytes.subarray(0, 3).toString('hex')).toBe('ffd8ff');
    expect(bytes.subarray(-2).toString('hex')).toBe('ffd9');
  } else if (path.endsWith('.png')) {
    expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(bytes.readUInt32BE(16)).toBeGreaterThan(0);
    expect(bytes.readUInt32BE(20)).toBeGreaterThan(0);
  } else {
    const svg = new DOMParser().parseFromString(bytes.toString('utf8'), 'image/svg+xml');
    expect(svg.documentElement.localName).toBe('svg');
    expect(svg.querySelector('parsererror,script')).toBeNull();
  }
}
describe('department artwork and language-specific identity files', () => {
  it.each([
    ['clothing', EDITORIAL.franceGroup, EDITORIAL.usaWomanCelebrate],
    ['footwear', EDITORIAL.curryShoeColor, EDITORIAL.jordanShoePink],
    ['accessories', EDITORIAL.dloShoes, EDITORIAL.femaleSole],
    ['basketballs', EDITORIAL.curryPortraitBall, EDITORIAL.curryWhiteHoodClose],
    ['equipment', EDITORIAL.jordanDunkEvent, EDITORIAL.jordanDunkVertical],
    ['shoeFinder', EDITORIAL.curryShoesBlue, EDITORIAL.pinkGreyShoe],
    ['custom', EDITORIAL.shanghaiPlayers, EDITORIAL.usaWomanCelebrate],
    ['teams', EDITORIAL.franceGroup, EDITORIAL.tatumKids],
  ])(
    'resolves distinct and readable desktop and mobile photographs for %s',
    (key, desktop, mobile) => {
      const art = getDepartmentArt(key);
      expect(art.desktop).toBe(desktop);
      expect(art.mobile).toBe(mobile);
      expect(art.desktop).not.toBe(art.mobile);
      localImage(art.desktop);
      localImage(art.mobile);
    },
  );

  it('supplies the clothing pair when a department has no dedicated artwork', () => {
    const clothing = getDepartmentArt('clothing');
    expect(getDepartmentArt('seasonal-release')).toEqual(clothing);
    expect(getDepartmentArt('')).toEqual(clothing);
  });

  it.each(['en', 'ar'])(
    'uses the original %s wordmark for both lockup surfaces and both contrast modes',
    (language) => {
      const variant = language === 'ar' ? '-ar' : '';
      const marks = BRAND.wordmark[language];
      expect(BRAND.fullLockup[language]).toEqual(marks);
      expect(marks.black).not.toBe(marks.white);
      for (const tone of ['black', 'white']) {
        expect(marks[tone]).toBe('/brand/shababuna-wordmark' + variant + '-' + tone + '.png');
        localImage(marks[tone]);
      }
    },
  );

  it('keeps square marks and social previews on their approved local assets', () => {
    for (const mark of Object.values(BRAND.mark)) {
      expect(mark).toBe('/brand/shababuna-monogram.svg');
      localImage(mark);
    }
    expect(BRAND.social).toBe('/brand/shababuna-social.png');
    localImage(BRAND.social);
  });
});
