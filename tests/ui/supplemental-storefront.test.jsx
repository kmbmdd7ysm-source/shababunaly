import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { SiteContext, readEdition } from '../../src/context/SiteContent';
import { CommerceProvider, useCommerce } from '../../src/context/CommerceContext';
import { CompareProvider } from '../../src/context/CompareContext';
import { UserDataProvider } from '../../src/context/UserDataContext';
import { STORAGE_KEYS } from '../../src/config';
import {
  writeCountryPreference,
  readCountryPreference,
  readCurrencyPreference,
  writeCurrencyPreference,
} from '../../src/services/commercePreferences';
import { writeScoped } from '../../src/services/sync/storage';
import { announcementBar } from '../../src/data/announcements';
import { ColorSelector, SizeSelector } from '../../src/components/shop/VariantSelector';
import AnnouncementBar from '../../src/components/layout/AnnouncementBar';
import CurrencyWelcome from '../../src/components/common/CurrencyWelcome';
import Modal from '../../src/components/common/Modal';
import CinematicHero from '../../src/components/experience/CinematicHero';
import CustomJerseyShowcase from '../../src/components/custom/CustomJerseyShowcase';
import ProductPage from '../../src/pages/ProductPage';

// Exercise guest shopping against an isolated catalogue, with no browser model
// downloads, account session, external exchange-rate requests or cart writes.
const fixture = vi.hoisted(() => ({ catalog: {}, cart: { items: [], addItem: vi.fn() } }));
vi.mock('@google/model-viewer', () => ({}));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ loading: false, user: null }),
}));
vi.mock('../../src/context/CatalogContext', () => ({ useCatalog: () => fixture.catalog }));
vi.mock('../../src/context/CartContext', async (original) => ({
  ...(await original()),
  useCart: () => fixture.cart,
}));
vi.mock('../../src/services/commerceSettings', async (original) => ({
  ...(await original()),
  fetchUsdToLydRate: async () => 9,
  fetchPublicShippingRates: async () => ({}),
}));

const originalBar = { ...announcementBar };
const button = (name, root = screen) => root.getByRole('button', { name });
const click = (name, root) => fireEvent.click(button(name, root));
const advance = (ms) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const language = (lang) => localStorage.setItem(STORAGE_KEYS.language, lang);
const currentDialog = () => screen.queryByRole('dialog');
const defaultScroll = Element.prototype.scrollIntoView;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('matchMedia', (query) => ({
    matches: false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  Object.assign(announcementBar, originalBar);
  document.getElementById('home-opening')?.remove();
  document.documentElement.removeAttribute('data-capability');
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('dir');
  Element.prototype.scrollIntoView = defaultScroll;
});

const design = {
  bodyColor: '#0b3d91',
  trimColor: '#F4C542',
  playerName: 'Sami',
  playerNumber: '14',
  teamName: 'Club',
};
function jersey(props = {}) {
  const view = (values) => (
    <LanguageProvider>
      <CustomJerseyShowcase {...design} {...values} />
    </LanguageProvider>
  );
  const { container, rerender, unmount } = render(view(props));
  const model = () => container.querySelector('model-viewer');
  const open = async (name = 'Open 3D preview') => {
    click(name);
    await act(async () => {
      await vi.dynamicImportSettled();
    });
    await waitFor(() => expect(model()).toBeInTheDocument());
    return model();
  };
  return { container, model, open, unmount, update: (values) => rerender(view(values)) };
}
describe('custom jersey preview', () => {
  it('keeps the GLB off the initial page while displaying initials, logo and production disclaimer', () => {
    const { container, model, update } = jersey({ teamName: '', playerNumber: '', playerName: '' });
    expect(model()).toBeNull();
    expect(screen.getByText('SHABABUNA')).toBeInTheDocument();
    expect(screen.getByText('00')).toBeInTheDocument();
    expect(screen.getByText(/final production placement is confirmed/)).toBeVisible();
    expect(container.querySelector('img')).toBeNull();
    update({ logoPreview: 'blob:crest' });
    expect(container.querySelector('img')).toHaveAttribute('src', 'blob:crest');
    expect(container.firstElementChild).toHaveAttribute('data-body-color', 'royal');
    expect(container.firstElementChild).toHaveAttribute('data-trim-color', 'gold');
    for (const text of ['Club', 'Sami', '14']) expect(screen.getByText(text)).toBeInTheDocument();
    expect(model()).toBeNull();
  });

  it('uses the correct body and trim materials on load and on each chosen colour change', async () => {
    const { open, update, unmount } = jersey();
    const node = await open();
    expect(node).toHaveAttribute('src', '/models/basketball_jersey.glb');
    expect(node).toHaveAttribute('camera-controls');
    expect(screen.getByRole('status')).toHaveTextContent('Loading 3D jersey');
    const names = [
      'primary',
      'MeshTrim',
      undefined,
      'Material3996',
      'Default_Fabric_FRONT_3574',
      'Cuff',
    ];
    const colors = names.map(() => vi.fn());
    node.model = {
      materials: names.map((name, i) => ({
        name,
        pbrMetallicRoughness: { setBaseColorFactor: colors[i] },
      })),
    };
    fireEvent.load(node);
    expect(screen.queryByRole('status')).toBeNull();
    const painted = () => colors.map((paint) => paint.mock.lastCall[0]);
    const { bodyColor: body, trimColor: trim } = design;
    expect(painted()).toEqual([body, trim, body, body, body, trim]);
    const blue = '#19a7ce',
      red = '#d71920';
    update({ bodyColor: blue, trimColor: red, playerName: 'Ali' });
    expect(screen.getByText('Ali')).toBeInTheDocument();
    expect(painted()).toEqual([blue, red, blue, blue, blue, red]);
    fireEvent.load(node);
    expect(colors[0]).toHaveBeenCalledTimes(3);
    unmount();
    fireEvent.load(node);
    expect(colors[0]).toHaveBeenCalledTimes(3);
  });

  it('keeps the approved model mounted on clients with limited material support', async () => {
    const { model, open } = jersey();
    const node = await open();
    const unsupported = vi.fn(() => {
      throw new Error('Unsupported color format');
    });
    node.model = {
      materials: [
        {},
        { pbrMetallicRoughness: {} },
        { pbrMetallicRoughness: { setBaseColorFactor: unsupported } },
      ],
    };
    fireEvent.load(node);
    expect(unsupported).toHaveBeenCalled();
    expect(model()).toBe(node);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('retains Arabic design details across a failed model request and explicit retry', async () => {
    language('ar');
    const { model, open } = jersey({ teamName: 'الفريق', logoPreview: 'blob:badge' });
    const action = 'فتح المعاينة ثلاثية الأبعاد';
    const failed = await open(action);
    fireEvent.error(failed);
    expect(model()).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('المعاينة ثلاثية الأبعاد غير متاحة');
    expect(screen.getByText('الفريق')).toBeInTheDocument();
    click('حاول مرة أخرى');
    expect(model()).toBeNull();
    const next = await open(action);
    expect(next).not.toBe(failed);
    fireEvent.load(next);
    fireEvent.error(failed);
    expect(model()).toBe(next);
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('variant selectors', () => {
  it('omits the selectors when a choice would be redundant', () => {
    const change = vi.fn();
    const { rerender } = render(
      <>
        <SizeSelector onChange={change} />
        <ColorSelector onChange={change} />
      </>,
    );
    expect(screen.queryByRole('radiogroup')).toBeNull();
    rerender(
      <LanguageProvider>
        <SizeSelector sizes={['OS']} onChange={change} />
        <ColorSelector colors={[{ key: 'black' }]} onChange={change} />
      </LanguageProvider>,
    );
    expect(screen.queryByRole('radiogroup')).toBeNull();
    rerender(
      <LanguageProvider>
        <SizeSelector sizes={[]} onChange={change} />
      </LanguageProvider>,
    );
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(change).not.toHaveBeenCalled();
  });

  it('keeps translated names, checked state and safe swatch colors in sync with the shopper selection', () => {
    language('ar');
    const options = [
      { key: 'red', hex: '#d71920', name: { ar: 'أحمر', en: 'Red' } },
      { key: 'ink', name: { ar: 'حبر', en: 'Ink' } },
      { key: 'other', name: 'Other', hex: 'invalid' },
    ];
    function Picker() {
      const [choice, select] = useState('');
      return <ColorSelector colors={options} value={choice} onChange={select} />;
    }
    render(
      <LanguageProvider>
        <Picker />
      </LanguageProvider>,
    );
    const group = within(screen.getByRole('radiogroup'));
    expect(group.queryByRole('radio', { checked: true })).toBeNull();
    const red = group.getByRole('radio', { name: 'أحمر' });
    expect(red.querySelector('circle')).toHaveAttribute('fill', '#d71920');
    fireEvent.click(red);
    expect(group.getByRole('radio', { checked: true })).toBe(red);
    expect(screen.getByText(/اللون.*أحمر/)).toBeVisible();
    const ink = group.getByRole('radio', { name: 'حبر' });
    expect(ink.querySelector('circle')).toHaveAttribute('fill', '#777777');
    expect(group.getByRole('radio', { name: 'Other' }).querySelector('circle')).toHaveAttribute(
      'fill',
      '#777777',
    );
    fireEvent.click(ink);
    expect(red).toHaveAttribute('aria-checked', 'false');
    expect(ink).toHaveAttribute('aria-checked', 'true');
  });

  it('shows standard positions, disallows absent and exhausted sizes and emits only in-stock changes', () => {
    const stock = vi.fn((size) => (size === 'M' ? 0 : 2));
    const change = vi.fn();
    render(
      <LanguageProvider>
        <SizeSelector sizes={['S', 'M', 'L']} stockFor={stock} value="L" onChange={change} />
      </LanguageProvider>,
    );
    expect(screen.getByRole('radiogroup')).toHaveAccessibleName(/select.*size/i);
    expect(screen.getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      'S',
      'M',
      'L',
      'XL',
      'XXL',
      '3XL',
    ]);
    expect(stock.mock.calls.flat()).toEqual(['S', 'M', 'L']);
    for (const name of ['M unavailable', 'XL unavailable']) {
      const radio = screen.getByRole('radio', { name });
      expect(radio).toBeDisabled();
      fireEvent.click(radio);
    }
    expect(change).not.toHaveBeenCalled();
    expect(screen.getByRole('radio', { checked: true })).toHaveTextContent('L');
    fireEvent.click(screen.getByRole('radio', { name: 'S' }));
    expect(change).toHaveBeenCalledWith('S');
  });

  it('retains supplied shoe measurements when the catalogue omits a stock callback', () => {
    const change = vi.fn();
    render(<SizeSelector sizes={['40', '41.5']} onChange={change} />);
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    fireEvent.click(screen.getByRole('radio', { name: '41.5' }));
    expect(change).toHaveBeenCalledWith('41.5');
  });
});

function CurrentPreferences() {
  const { countryCode, currency } = useCommerce();
  return (
    <span data-testid="preferences">
      {countryCode}/{currency}
    </span>
  );
}

async function store(content) {
  let view;
  await act(async () => {
    view = render(
      <MemoryRouter>
        <LanguageProvider>
          <CommerceProvider>
            <CurrentPreferences />
            {content}
          </CommerceProvider>
        </LanguageProvider>
      </MemoryRouter>,
    );
  });
  return view;
}
const prefs = () => screen.getByTestId('preferences');
function clock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
}
function locationResult(country, ok = true) {
  const lookup = vi.fn(async () => ({ ok, json: async () => ({ country }) }));
  vi.stubGlobal('fetch', lookup);
  return lookup;
}
function denyStorage(method, denied) {
  const original = Storage.prototype[method];
  vi.spyOn(Storage.prototype, method).mockImplementation(function (key, ...values) {
    if (denied(key)) throw new DOMException('Storage unavailable', 'SecurityError');
    return original.call(this, key, ...values);
  });
}

describe('currency welcome and guest preferences', () => {
  beforeEach(clock);
  it('delays geo lookup until the first visit prompt and waits for confirmation before storing Libya preferences', async () => {
    const lookup = locationResult('LY');
    const { unmount } = await store(<CurrencyWelcome />);
    await advance(14999);
    expect(currentDialog()).toBeNull();
    expect(lookup).not.toHaveBeenCalled();
    await advance(1);
    const dialog = screen.getByRole('dialog', { name: 'Choose your currency' });
    expect(dialog).toHaveTextContent('Recommended for Libya');
    expect(lookup).toHaveBeenCalledWith('/api/geo', expect.objectContaining({ cache: 'no-store' }));
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(prefs()).toHaveTextContent('US/USD');
    expect(readCountryPreference(null)).toBe('US');
    expect(button(/LYD/)).toHaveClass('recommended');
    click(/LYD/);
    expect(currentDialog()).toBeNull();
    expect(prefs()).toHaveTextContent('LY/LYD');
    expect(readCurrencyPreference(null)).toBe('LYD');
    expect(readCountryPreference(null)).toBe('LY');
    expect(localStorage.getItem(STORAGE_KEYS.welcome)).toBe('done');
    expect(lookup.mock.calls[0][1].signal.aborted).toBe(true);
    unmount();
    await store(<CurrencyWelcome />);
    await advance(16000);
    expect(currentDialog()).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(prefs()).toHaveTextContent('LY/LYD');
  });

  it('suggests USD outside Libya while allowing the shopper to choose a different currency in Arabic', async () => {
    language('ar');
    locationResult('TN');
    await store(<CurrencyWelcome />);
    await advance(15000);
    expect(screen.getByRole('dialog', { name: 'اختر العملة' })).toHaveTextContent(
      'مقترح خارج ليبيا',
    );
    expect(screen.getByRole('img', { name: 'شبابنا' })).toHaveAttribute(
      'src',
      '/brand/shababuna-wordmark-ar-black.png',
    );
    expect(button(/USD/)).toHaveClass('recommended');
    await act(async () => click(/LYD/));
    expect(prefs()).toHaveTextContent('TN/LYD');
    expect(readCountryPreference(null)).toBe('TN');
  });

  it('offers a safe USD suggestion on an unsuccessful location response', async () => {
    locationResult('LY', false);
    writeCurrencyPreference(null, 'LYD');
    await store(<CurrencyWelcome />);
    await advance(15000);
    expect(button(/USD/)).toHaveTextContent('Recommended outside Libya');
    expect(prefs()).toHaveTextContent('US/LYD');
    click(/USD/);
    expect(prefs()).toHaveTextContent('US/USD');
    expect(currentDialog()).toBeNull();
  });

  it.each([
    ['LYD', 'LY/LYD'],
    ['USD', 'TN/USD'],
  ])('keeps %s selectable after a rejected geo request', async (currency, expected) => {
    writeCountryPreference(null, 'TN');
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No connection')));
    await store(<CurrencyWelcome />);
    await advance(15000);
    expect(sessionStorage.getItem('shababuna-geo-suggest')).toBeNull();
    click(new RegExp(currency));
    expect(prefs()).toHaveTextContent(expected);
    expect(currentDialog()).toBeNull();
    expect(localStorage.getItem(STORAGE_KEYS.welcome)).toBe('done');
  });

  it.each([
    ['LYD', 'LY/LYD'],
    ['USD', 'US/USD'],
  ])(
    'does not block %s when recommendation storage is inaccessible',
    async (currency, expected) => {
      const blocked = (key) => key === 'shababuna-geo-suggest' || key === STORAGE_KEYS.welcome;
      denyStorage('getItem', blocked);
      denyStorage('setItem', blocked);
      locationResult('LY');
      await store(<CurrencyWelcome />);
      await advance(15000);
      expect(button(/LYD/)).toHaveClass('recommended');
      click(new RegExp(currency));
      expect(currentDialog()).toBeNull();
      expect(prefs()).toHaveTextContent(expected);
    },
  );

  it('cancels pending work both before the timer fires and after a request starts', async () => {
    const lookup = vi.fn(
      (_url, { signal }) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () =>
            reject(new DOMException('Cancelled', 'AbortError')),
          ),
        ),
    );
    vi.stubGlobal('fetch', lookup);
    const first = await store(<CurrencyWelcome />);
    first.unmount();
    await advance(16000);
    expect(lookup).not.toHaveBeenCalled();
    const second = await store(<CurrencyWelcome />);
    await advance(15000);
    const { signal } = lookup.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    second.unmount();
    expect(signal.aborted).toBe(true);
    expect(localStorage.getItem(STORAGE_KEYS.welcome)).toBeNull();
  });
});

describe('shipping announcement bar', () => {
  beforeEach(clock);
  it('defers rotation, cycles through the localized links and preserves dismissal on remount', async () => {
    writeCountryPreference(null, 'LY');
    const { unmount } = await store(<AnnouncementBar />);
    const region = screen.getByRole('region', { name: 'Announcements' });
    const link = () => within(region).getByRole('link');
    expect(link()).toHaveTextContent(/Libya delivery: 20 LYD.*70 USD/);
    expect(link()).toHaveAttribute('href', '/shop');
    await advance(8000 + announcementBar.rotateMs - 1);
    expect(link()).toHaveAttribute('href', '/shop');
    await advance(1);
    expect(link()).toHaveAttribute('href', '/shop/ready-to-ship');
    for (const path of ['/customize', '/teams-wholesale', '/shop']) {
      await advance(announcementBar.rotateMs);
      expect(link()).toHaveAttribute('href', path);
    }
    click('Dismiss');
    expect(region).toHaveAttribute('data-open', 'no');
    await advance(announcementBar.rotateMs * 2);
    expect(link()).toHaveAttribute('href', '/shop');
    unmount();
    await store(<AnnouncementBar />);
    expect(screen.getByRole('region', { name: 'Announcements' })).toHaveAttribute(
      'data-open',
      'no',
    );
  });

  it('displays the international shipping approval rule in Arabic even with blocked session storage', async () => {
    const blocked = (key) => key === 'shababuna-announce-dismissed-v1';
    denyStorage('setItem', blocked);
    denyStorage('getItem', blocked);
    language('ar');
    await store(<AnnouncementBar />);
    const region = screen.getByRole('region', { name: 'الإعلانات' });
    expect(region).toHaveAttribute('data-open', 'yes');
    expect(region).toHaveTextContent('يبقى الطلب قيد الانتظار');
    click('إغلاق');
    expect(region).toHaveAttribute('data-open', 'no');
  });

  it('leaves a single informational message in place without a link or rotation', async () => {
    announcementBar.messages = [{ en: 'Holiday hours', ar: 'ساعات العطلة' }];
    await store(<AnnouncementBar />);
    await advance(35000);
    const region = screen.getByRole('region', { name: 'Announcements' });
    expect(region).toHaveTextContent('Holiday hours');
    expect(within(region).queryByRole('link')).toBeNull();
  });

  it('uses the fallback interval and shows the first message if the active campaign is replaced', async () => {
    announcementBar.rotateMs = 0;
    announcementBar.messages = [{ en: 'Today' }, { en: 'Tomorrow' }];
    const { rerender } = await store(<AnnouncementBar />);
    await advance(13000);
    expect(screen.getByText('Tomorrow')).toBeVisible();
    announcementBar.messages = [{ en: 'Replacement' }];
    rerender(
      <MemoryRouter>
        <LanguageProvider>
          <CommerceProvider>
            <CurrentPreferences />
            <AnnouncementBar />
          </CommerceProvider>
        </LanguageProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByText('Tomorrow')).toBeNull();
    expect(screen.getByText('Replacement')).toBeVisible();
  });

  it.each([
    ['disabled', { enabled: false }],
    ['empty', { messages: [] }],
    ['missing', { messages: undefined }],
    ['unpopulated', { messages: [null] }],
  ])('does not reserve announcement space for a %s campaign', async (_name, settings) => {
    Object.assign(announcementBar, settings);
    await store(<AnnouncementBar />);
    expect(screen.queryByRole('region')).toBeNull();
  });
});

describe('modal keyboard navigation', () => {
  it('wraps in both directions, skips hidden and disabled controls and restores focus when closed', () => {
    function SizeDialog() {
      const [open, toggle] = useState(false);
      return (
        <>
          <button onClick={() => toggle(true)}>View sizes</button>
          <Modal open={open} onClose={() => toggle(false)} labelledBy="size-heading">
            <h2 id="size-heading">Available sizes</h2>
            <a href="/help">Measuring tips</a>
            <input aria-label="Height" />
            <button disabled>Unavailable</button>
            <button hidden>Internal</button>
          </Modal>
        </>
      );
    }
    render(<SizeDialog />);
    const opener = button('View sizes');
    opener.focus();
    fireEvent.click(opener);
    const dialog = screen.getByRole('dialog', { name: 'Available sizes' });
    expect(dialog).toHaveFocus();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(document.body).toHaveClass('scroll-locked');
    const first = button('Close');
    const last = screen.getByRole('textbox', { name: 'Height' });
    first.focus();
    expect(fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })).toBe(false);
    expect(last).toHaveFocus();
    expect(fireEvent.keyDown(last, { key: 'Tab' })).toBe(false);
    expect(first).toHaveFocus();
    const middle = screen.getByRole('link');
    middle.focus();
    expect(fireEvent.keyDown(middle, { key: 'Tab' })).toBe(true);
    expect(fireEvent.keyDown(middle, { key: 'Tab', shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(middle, { key: 'ArrowLeft' })).toBe(true);
    fireEvent.keyDown(middle, { key: 'Escape' });
    expect(currentDialog()).toBeNull();
    expect(document.body).not.toHaveClass('scroll-locked');
    expect(opener).toHaveFocus();
  });

  it('keeps content clicks inside and treats a press on the backdrop as a close request', () => {
    const close = vi.fn();
    render(
      <LanguageProvider>
        <Modal title="Order details" open onClose={close}>
          <p>Current order</p>
        </Modal>
      </LanguageProvider>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Order details' });
    fireEvent.mouseDown(screen.getByText('Current order'));
    fireEvent.mouseDown(dialog);
    expect(close).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByRole('presentation'));
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('keeps document scrolling locked until the last overlapping modal is closed', () => {
    const close = vi.fn();
    const view = (second) => (
      <>
        <Modal title="Cart" open onClose={close} />
        <Modal title="Help" open={second} onClose={close} />
      </>
    );
    const { rerender, unmount } = render(view(true));
    expect(screen.getByRole('dialog', { name: 'Help' })).toHaveFocus();
    rerender(view(false));
    expect(screen.getByRole('dialog', { name: 'Cart' })).toHaveFocus();
    expect(document.documentElement).toHaveClass('scroll-locked');
    click('Close');
    expect(close).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.documentElement).not.toHaveClass('scroll-locked');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it('handles document Escape when focus is outside the dialog', () => {
    const close = vi.fn();
    render(<Modal open onClose={close} />);
    expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(false);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

function heroEnvironment({ mobile = false, reduce = false, saver = false, media = true } = {}) {
  const queries = new Map();
  const match = (query) => {
    if (!queries.has(query)) {
      const entry = new EventTarget();
      entry.media = query;
      entry.matches = query.includes('max-width') ? mobile : reduce;
      queries.set(query, entry);
    }
    return queries.get(query);
  };
  vi.stubGlobal('navigator', {
    hardwareConcurrency: 8,
    deviceMemory: 8,
    connection: { saveData: saver },
  });
  vi.stubGlobal('matchMedia', media ? match : undefined);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const setQuery = (query, value) =>
    act(() => {
      const source = match(query);
      source.matches = value;
      source.dispatchEvent(new Event('change'));
    });
  return {
    play,
    pause,
    resize: (value) => setQuery('(max-width: 899px)', value),
    reduceMotion: (value) => setQuery('(prefers-reduced-motion: reduce)', value),
  };
}
function home(blocks = []) {
  const opening = document.createElement('div');
  opening.id = 'home-opening';
  document.body.append(opening);
  const draw = (content, revision) => (
    <MemoryRouter>
      <LanguageProvider>
        <SiteContext.Provider value={readEdition({ blocks: content, revision })}>
          <CinematicHero />
        </SiteContext.Provider>
      </LanguageProvider>
    </MemoryRouter>
  );
  const { container, rerender, unmount } = render(draw(blocks, 1));
  return {
    poster: () => container.querySelector('picture img'),
    video: () => container.querySelector('video'),
    replace: (content) => rerender(draw(content, 2)),
    unmount,
  };
}
const campaign = {
  kind: 'hero',
  path: '/',
  en: 'New arrivals',
  ar: 'وصل حديثًا',
  link: '/shop/clothing',
  poster: '/media/drop.webp',
};
describe('homepage poster and video lifecycle', () => {
  beforeEach(clock);
  it('holds autoplay until the poster has loaded, respects pause and recovers from playback errors', async () => {
    const { play, pause } = heroEnvironment();
    const { poster, video } = home();
    expect(document.getElementById('home-opening')).toBeInTheDocument();
    await advance(3000);
    expect(video()).toBeNull();
    fireEvent.load(poster());
    expect(document.getElementById('home-opening')).toBeNull();
    await advance(999);
    expect(video()).toBeNull();
    await advance(1);
    expect(video()).toHaveAttribute('src', '/media/hero-videos/home.mp4');
    expect(video().muted).toBe(true);
    expect(video().defaultMuted).toBe(true);
    expect(play).toHaveBeenCalledTimes(1);
    fireEvent.canPlay(video());
    expect(play).toHaveBeenCalledTimes(2);
    fireEvent.playing(video());
    expect(video()).toHaveClass('is-visible');
    click('Pause video');
    expect(pause).toHaveBeenCalledTimes(1);
    expect(video().autoplay).toBe(false);
    fireEvent.canPlay(video());
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(play).toHaveBeenCalledTimes(2);
    click('Play video');
    expect(play).toHaveBeenCalledTimes(3);
    fireEvent.emptied(video());
    expect(video()).not.toHaveClass('is-visible');
    fireEvent.error(video());
    expect(video()).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(poster()).toHaveAttribute('src', '/media/hero-posters/home.webp');
    expect(screen.getByRole('link', { name: 'Shop now' })).toHaveAttribute('href', '/shop');
  });

  it('retries blocked autoplay once per gesture and only when returning to a visible tab', async () => {
    const { play } = heroEnvironment();
    play.mockRejectedValueOnce(new DOMException('Activation required', 'NotAllowedError'));
    const { poster, unmount } = home();
    fireEvent.load(poster());
    await advance(1000);
    expect(play).toHaveBeenCalledTimes(1);
    for (const event of ['pointerdown', 'touchstart', 'keydown']) {
      fireEvent(window, new Event(event));
      fireEvent(window, new Event(event));
    }
    expect(play).toHaveBeenCalledTimes(4);
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    expect(play).toHaveBeenCalledTimes(4);
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    expect(play).toHaveBeenCalledTimes(5);
    unmount();
    fireEvent(document, new Event('visibilitychange'));
    expect(play).toHaveBeenCalledTimes(5);
  });

  it('switches device sources, honors motion changes and exposes Arabic playback controls', async () => {
    language('ar');
    const { resize, reduceMotion } = heroEnvironment({ mobile: true });
    const { video, poster } = home();
    fireEvent.load(poster());
    await advance(1000);
    expect(video()).toHaveAttribute('src', '/media/hero-videos/home-mobile.mp4');
    resize(false);
    expect(video()).toHaveAttribute('src', '/media/hero-videos/home.mp4');
    click('إيقاف الفيديو مؤقتًا');
    expect(button('تشغيل الفيديو')).toBeVisible();
    reduceMotion(true);
    expect(video()).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    reduceMotion(false);
    expect(video().autoplay).toBe(false);
    click('تشغيل الفيديو');
    expect(video().autoplay).toBe(true);
  });

  it.each([
    ['data saving', { saver: true }],
    ['reduced motion', { reduce: true }],
  ])('withholds video on %s clients after poster handoff', async (_reason, settings) => {
    const { play } = heroEnvironment(settings);
    const { poster, video } = home();
    fireEvent.load(poster());
    await advance(6000);
    expect(play).not.toHaveBeenCalled();
    expect(video()).toBeNull();
    expect(screen.getByRole('link', { name: 'Discover' })).toHaveAttribute('href', '/discover');
  });

  it('falls back to the bundled poster on error and applies a fresh editorial video in the next revision', async () => {
    heroEnvironment({ media: false });
    const { poster, video, replace } = home([{ ...campaign, path: '/shop' }, campaign]);
    expect(screen.getByRole('heading')).toHaveTextContent('New arrivals');
    expect(screen.getByRole('link', { name: 'Shop now' })).toHaveAttribute(
      'href',
      '/shop/clothing',
    );
    expect(poster()).toHaveAttribute('src', '/media/drop.webp');
    fireEvent.error(poster());
    expect(document.getElementById('home-opening')).toBeNull();
    expect(poster()).toHaveAttribute('src', '/media/hero-posters/home.webp');
    await advance(2000);
    expect(video()).toBeNull();
    replace([
      { ...campaign, poster: '/media/second.webp', video: '/media/hero-videos/second.webm' },
    ]);
    expect(poster()).toHaveAttribute('src', '/media/second.webp');
    fireEvent.load(poster());
    await advance(1000);
    expect(video()).toHaveAttribute('src', '/media/hero-videos/second.webm');
  });
});

const sku = {
  sku: 'KIT-M',
  size: 'M',
  color: 'navy',
  stock: 12,
  unitPrice: 35,
  inventoryTracking: true,
  readyToShip: false,
};
const item = {
  id: 'training',
  slug: 'training',
  sku: 'TRAINING',
  status: 'active',
  available: true,
  price: 35,
  image: '/images/products/training.webp',
  mediaStatus: 'verified',
  name: { en: 'Training uniform', ar: 'طقم التدريب' },
  colors: [{ key: 'navy' }],
  sizes: ['M'],
  variants: [sku],
  wholesaleAvailable: true,
  wholesalePrice: 25,
  wholesaleMin: 3,
};
async function product(overrides = {}, options = {}) {
  const selected = { ...item, ...overrides };
  fixture.catalog = {
    products: [selected],
    getProduct: (slug) => (slug === selected.slug ? selected : undefined),
    capabilities: { cart: options.cart !== false },
    isLowStock: (p) => Number(p.stock) < 3,
    relatedProducts: () => options.related || [],
  };
  writeCountryPreference(null, options.country || 'LY');
  if (options.lang) language(options.lang);
  let page;
  await act(async () => {
    page = render(
      <MemoryRouter initialEntries={['/products/training']}>
        <LanguageProvider>
          <CommerceProvider>
            <CompareProvider>
              <UserDataProvider>
                <Routes>
                  <Route path="/products/:slug" element={<ProductPage />} />
                </Routes>
              </UserDataProvider>
            </CompareProvider>
          </CommerceProvider>
        </LanguageProvider>
      </MemoryRouter>,
    );
  });
  return page;
}
const buy = () => fireEvent.click(screen.getAllByRole('button', { name: /Add to Cart/i })[0]);
describe('catalogue details and variant purchase constraints', () => {
  it('requires the selected size minimum when the buyer switches sizes after choosing wholesale', async () => {
    await product({
      sizes: ['M', 'XL'],
      variants: [sku, { ...sku, sku: 'KIT-XL', size: 'XL', wholesaleMin: 7, wholesalePrice: 20 }],
    });
    click('M');
    click(/Wholesale/);
    const quantity = screen.getByRole('spinbutton');
    expect(quantity).toHaveValue(3);
    expect(screen.getByText(/Timing and payment follow/)).toBeVisible();
    click('XL');
    expect(quantity).toHaveAttribute('min', '7');
    buy();
    expect(screen.getByRole('alert')).toHaveTextContent('Minimum wholesale quantity is 7');
    expect(fixture.cart.addItem).not.toHaveBeenCalled();
    fireEvent.change(quantity, { target: { value: '8' } });
    buy();
    expect(fixture.cart.addItem).toHaveBeenCalledWith(
      expect.objectContaining({
        sku: 'KIT-XL',
        minQuantity: 7,
        quantity: 8,
        price: 20,
        purchaseMode: 'wholesale',
        deliveryProfile: 'custom',
      }),
    );
  });

  it('keeps the product minimum enforceable even when only minimumOrder is supplied', async () => {
    await product({ wholesaleMin: undefined, minimumOrder: 6 });
    click(/Wholesale/);
    const quantity = screen.getByRole('spinbutton');
    expect(quantity).toHaveAttribute('min', '6');
    expect(quantity).toHaveValue(6);
    fireEvent.change(quantity, { target: { value: '3' } });
    buy();
    expect(fixture.cart.addItem).toHaveBeenCalledWith(
      expect.objectContaining({ quantity: 6, minQuantity: 6 }),
    );
  });

  it('applies the single-unit fallback for a wholesale item without a configured minimum or price', async () => {
    await product({ wholesaleMin: null, wholesalePrice: null });
    click(/Wholesale/);
    expect(screen.getByRole('spinbutton')).toHaveValue(1);
    buy();
    expect(fixture.cart.addItem).toHaveBeenCalledWith(
      expect.objectContaining({ price: 35, quantity: 1, minQuantity: 1 }),
    );
  });

  it('preserves a verified origin claim and records a low-stock item with no wholesale discount', async () => {
    await product({
      stock: 2,
      variants: [{ ...sku, stock: 2 }],
      wholesalePrice: 0,
      madeInUSA: true,
      claimVerified: true,
      claimEvidenceReference: 'origin-confirmed',
      features: ['Breathable', '', 'Machine washable'],
    });
    expect(screen.getByRole('button', { name: 'navy' }).querySelector('circle')).toHaveAttribute(
      'fill',
      '#777777',
    );
    expect(screen.getByText('Breathable')).toBeInTheDocument();
    expect(screen.getByText('Machine washable')).toBeInTheDocument();
    buy();
    expect(fixture.cart.addItem).toHaveBeenCalledWith(
      expect.objectContaining({ maxStock: 2, wholesalePrice: null, madeInUSA: true }),
    );
  });

  it.each([
    [false, 'origin-confirmed'],
    [true, undefined],
  ])(
    'does not record an incomplete manufacturing claim (%s, %s)',
    async (claimVerified, claimEvidenceReference) => {
      await product({ madeInUSA: true, claimVerified, claimEvidenceReference });
      buy();
      expect(fixture.cart.addItem).toHaveBeenCalledWith(
        expect.objectContaining({ madeInUSA: false }),
      );
    },
  );

  it('allows saving and removing unavailable products without cart controls or missing-media links', async () => {
    await product({
      status: 'coming_soon',
      colors: null,
      sizes: undefined,
      variants: null,
      image: null,
    });
    expect(screen.queryByRole('button', { name: 'Open product gallery' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Add to Cart/i })).toBeNull();
    expect(button('Save product')).toHaveAttribute('aria-pressed', 'false');
    click('Save for later');
    expect(button('Save product')).toHaveAttribute('aria-pressed', 'true');
    click('Remove from favorites');
    expect(button('Save product')).toHaveAttribute('aria-pressed', 'false');
    expect(fixture.cart.addItem).not.toHaveBeenCalled();
  });

  it('keeps prior comparison selections intact when the shopper opens a fifth product', async () => {
    writeScoped(STORAGE_KEYS.compare, null, ['kit-1', 'kit-2', 'kit-3', 'kit-4']);
    await product({ features: { ar: ['تهوية'] }, available: false });
    expect(button('Four products selected')).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Compare (4)' })).toHaveAttribute('href', '/compare');
    expect(screen.getByText('تهوية')).toBeInTheDocument();
    expect(screen.getByText('navy')).toBeVisible();
  });

  it('keeps the preview-only page accessible when ordering is closed and optional details are malformed', async () => {
    await product(
      { features: { en: 'Invalid feature data' }, videos: ['/media/item.mp4'] },
      { cart: false },
    );
    expect(screen.getByText(/Ordering is currently closed/)).toBeVisible();
    expect(screen.queryByText('Invalid feature data')).toBeNull();
    expect(screen.getByText('Verified supplied product video')).toBeVisible();
    expect(screen.queryByRole('button', { name: /Add to Cart/i })).toBeNull();
  });

  it('renders the Arabic product with English fallback details and an interactive supplied spin gallery', async () => {
    const spin360 = Array.from(
      { length: 24 },
      (_, index) => '/images/products/view-' + index + '.webp',
    );
    await product({ spin360, features: { en: ['Cotton lining'] } }, { lang: 'ar', country: 'TN' });
    expect(screen.getByRole('heading', { name: 'طقم التدريب' })).toBeVisible();
    expect(screen.getByText('Cotton lining')).toBeInTheDocument();
    const stage = screen.getByRole('group', { name: 'عروض المنتج' });
    fireEvent.keyDown(stage, { key: 'ArrowLeft' });
    expect(within(stage).getByRole('img').src).toContain(spin360[1]);
    expect(screen.getByText('اطلب عرض سعر للشحن عند إتمام الطلب.')).toBeVisible();
  });

  it('requests a valid color if a partially synchronized option is blank and permits the valid option afterward', async () => {
    await product({ colors: [{ key: '', name: { en: 'Pending' } }, { key: 'navy' }] });
    buy();
    expect(screen.getByRole('alert')).toHaveTextContent(/colou?r/i);
    expect(fixture.cart.addItem).not.toHaveBeenCalled();
    click('navy');
    buy();
    expect(fixture.cart.addItem).toHaveBeenCalledWith(
      expect.objectContaining({ sku: 'KIT-M', color: 'navy' }),
    );
  });
});

it('explains pending stock and keeps links to related products accessible while purchase stays disabled', async () => {
  const alternate = {
    ...item,
    id: 'alternative',
    slug: 'alternative',
    name: { en: 'Alternative jersey' },
    image: '/images/products/alternative.webp',
  };
  await product(
    { displayOnly: true, material: 'Cotton', fit: 'Slim', care: 'Cold wash' },
    { related: [alternate] },
  );
  expect(screen.getByText('Awaiting stock confirmation')).toBeVisible();
  expect(screen.getByRole('heading', { name: 'You may also like' })).toBeVisible();
  expect(screen.getByText('Alternative jersey').closest('a')).toHaveAttribute(
    'href',
    '/products/alternative',
  );
  for (const detail of ['Cotton', 'Slim', 'Cold wash'])
    expect(screen.getByText(detail).closest('details')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Add to Cart/i })).toBeNull();
});

it('offers a retry when the browser fails to import the external preview package', async () => {
  vi.resetModules();
  vi.doMock('@google/model-viewer', () => {
    throw new Error('Module download failed');
  });
  try {
    const { default: Showcase } = await import('../../src/components/custom/CustomJerseyShowcase');
    render(<Showcase {...design} />);
    click('Open 3D preview');
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('3D preview is unavailable');
    click('Try again');
    expect(button('Open 3D preview')).toBeEnabled();
  } finally {
    vi.doUnmock('@google/model-viewer');
    vi.resetModules();
  }
});

it('emits exactly one close request for Escape inside an open modal', () => {
  const close = vi.fn();
  render(<Modal open onClose={close} title="Sizes" />);
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  expect(close).toHaveBeenCalledTimes(1);
});
