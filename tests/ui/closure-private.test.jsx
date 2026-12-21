import { Buffer, File } from 'node:buffer';
import { useRef, useState } from 'react';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SITE, STORAGE_KEYS } from '../../src/config';
import Seo, { organizationSchema } from '../../src/components/common/Seo';
import CookieBanner from '../../src/components/layout/CookieBanner';
import SearchOverlay from '../../src/components/layout/SearchOverlay';
import { CompareProvider, useCompare } from '../../src/context/CompareContext';
import { CookieProvider, useCookies } from '../../src/context/CookieContext';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { SiteContext, readEdition } from '../../src/context/SiteContent';
import { hasRealProductMedia } from '../../src/utils/productEligibility';
import {
  createProfileImageDataUrl,
  PROFILE_IMAGE_MAX_BYTES,
  profileImageSource,
  validateProfileImage,
} from '../../src/utils/profileImage';

const fixtures = vi.hoisted(() => ({
  auth: { user: null, loading: false },
  products: [],
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => fixtures.auth }));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ products: fixtures.products }),
}));
vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({ format: (amount) => 'USD ' + amount }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  fixtures.auth = { loading: false, user: null };
  fixtures.products = [];
});

describe('Profile image input and browser decoding', () => {
  const webp = 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';
  const photo = new File([Buffer.from(webp, 'base64')], 'avatar.webp', { type: 'image/webp' });

  it('accepts a WebP upload and round-trips the corresponding raster data URL', async () => {
    await expect(validateProfileImage(photo)).resolves.toEqual({ valid: true });
    const data = 'data:image/webp;base64,' + webp;
    expect(profileImageSource(data)).toBe(data);
  });

  it.each([
    ['jpeg', '/9j/4AAQSkZJRgABAQAAAQABAAD/'],
    ['png', 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'],
  ])('recognizes matching %s file and metadata headers', async (format, header) => {
    const type = 'image/' + format;
    const file = new File([Buffer.from(header, 'base64')], 'avatar.' + format, { type });
    await expect(validateProfileImage(file)).resolves.toEqual({ valid: true });
    const source = 'data:' + type + ';base64,' + header;
    expect(profileImageSource(source)).toBe(source);
  });

  it('canonicalizes anonymous HTTPS photo URLs', () => {
    expect(profileImageSource('https://EXAMPLE.test:443/photos/user.png')).toBe(
      'https://example.test/photos/user.png',
    );
  });

  it('checks both WebP signatures and rejects missing types, oversize files and mismatches', async () => {
    const invalid = [
      [new File([photo], 'unknown'), 'type'],
      [new File(['GIF89a'], 'animated.gif', { type: 'image/gif' }), 'type'],
      [
        new File([new Uint8Array(PROFILE_IMAGE_MAX_BYTES + 1)], 'large.jpg', {
          type: 'image/jpeg',
        }),
        'size',
      ],
      [new File(['RIFF1234WAVE'], 'audio.webp', { type: 'image/webp' }), 'signature'],
      [new File(['xxxx1234WEBP'], 'broken.webp', { type: 'image/webp' }), 'signature'],
      [new File([photo], 'photo.png', { type: 'image/png' }), 'signature'],
    ];
    for (const [file, reason] of invalid) {
      await expect(validateProfileImage(file)).resolves.toEqual({ valid: false, reason });
    }
  });

  it.each([
    '',
    'data:;base64,AA==',
    'data:image/webp;base64,',
    'data:image/webp;base64,*invalid*',
    'data:image/webp;base64,UklGRjEyMzRXQVZF',
    'data:image/png;base64,A',
    'data:image/jpeg,' + webp,
    'data:image/svg+xml;base64,AA==',
    '//example.test/avatar.png',
    'http://example.test/avatar.png',
    'https://guest@example.test/avatar.png',
  ])('drops an invalid or unsupported stored source (%s)', (source) => {
    expect(profileImageSource(source)).toBe('');
  });

  function imageElement({ decode }) {
    const createObjectURL = vi.fn(() => 'blob:local-avatar');
    const revokeObjectURL = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = createObjectURL;
        static revokeObjectURL = revokeObjectURL;
      },
    );
    vi.stubGlobal(
      'Image',
      class {
        naturalWidth = 640;
        naturalHeight = 1280;
        set src(url) {
          this.url = url;
          queueMicrotask(() => (decode ? this.onload() : this.onerror()));
        }
      },
    );
    return { createObjectURL, revokeObjectURL };
  }

  function canvas() {
    const context = { fillRect: vi.fn(), drawImage: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context);
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL');
    return { context, encode };
  }

  it('falls back after a bitmap rejection, preserving aspect ratio and releasing the blob URL', async () => {
    const bitmap = vi.fn().mockRejectedValue(new DOMException('Unsupported orientation'));
    vi.stubGlobal('createImageBitmap', bitmap);
    const { createObjectURL, revokeObjectURL } = imageElement({ decode: true });
    const { context, encode } = canvas();
    const jpeg = 'data:image/jpeg;base64,/9j/';
    encode.mockReturnValue(jpeg);
    await expect(createProfileImageDataUrl(photo)).resolves.toBe(jpeg);
    expect(bitmap).toHaveBeenCalledWith(photo, { imageOrientation: 'from-image' });
    expect(createObjectURL).toHaveBeenCalledWith(photo);
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:local-avatar');
    expect(context.fillStyle).toBe('#ffffff');
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 128, 256);
    expect(context.drawImage).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'blob:local-avatar' }),
      0,
      0,
      128,
      256,
    );
    expect(encode).toHaveBeenCalledExactlyOnceWith('image/jpeg', 0.76);
  });

  it('releases the blob URL on decode failure in a browser without bitmap support', async () => {
    vi.stubGlobal('createImageBitmap', undefined);
    const { revokeObjectURL } = imageElement({ decode: false });
    await expect(createProfileImageDataUrl(photo)).rejects.toThrow('invalid_profile_image');
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:local-avatar');
  });

  it('closes the bitmap when no 2D graphics context is available', async () => {
    const close = vi.fn();
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 10, height: 20, close }));
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(createProfileImageDataUrl(photo)).rejects.toThrow(
      'profile_image_processing_unavailable',
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it('returns the last attempt and closes the bitmap if every JPEG exceeds the target', async () => {
    const bitmap = { width: 1024, height: 512, close: vi.fn() };
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue(bitmap));
    const { context, encode } = canvas();
    const outputs = [300000, 280000, 264000, 248000].map(
      (size) => 'data:image/jpeg;base64,/9j/' + 'A'.repeat(size),
    );
    for (const output of outputs) encode.mockReturnValueOnce(output);
    await expect(createProfileImageDataUrl(photo)).resolves.toBe(outputs[3]);
    expect(encode.mock.calls.map(([, quality]) => quality)).toEqual([0.76, 0.7, 0.64, 0.58]);
    expect(context.drawImage.mock.calls.map((args) => args.slice(-2))).toEqual([
      [256, 128],
      [240, 120],
      [224, 112],
      [192, 96],
    ]);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });
});

function PrivacyControls() {
  const { analyticsAllowed, openPreferences } = useCookies();
  return (
    <>
      <button onClick={openPreferences}>Cookie settings</button>
      <output>{analyticsAllowed ? 'Analytics enabled' : 'Analytics off'}</output>
      <CookieBanner />
    </>
  );
}

function mountCookies() {
  render(
    <MemoryRouter>
      <LanguageProvider>
        <CookieProvider>
          <PrivacyControls />
        </CookieProvider>
      </LanguageProvider>
    </MemoryRouter>,
  );
  return userEvent.setup();
}

const storedConsent = () => JSON.parse(localStorage.getItem(STORAGE_KEYS.consent));
const button = (name) => screen.getByRole('button', { name });

describe('Cookie preferences', () => {
  it('recovers from malformed storage and requires an explicit choice before dismissal', async () => {
    localStorage.setItem(STORAGE_KEYS.consent, '{');
    const user = mountCookies();
    const dialog = screen.getByRole('dialog', { name: 'Cookie preferences dialog' });
    expect(dialog).toHaveFocus();
    expect(within(dialog).getByRole('link')).toHaveAttribute('href', '/cookies');
    await user.keyboard('{Escape}');
    expect(dialog).toBeInTheDocument();
    await user.click(button('Manage Preferences'));
    const required = screen.getByRole('checkbox', { name: /Necessary storage/ });
    expect(required).toBeChecked();
    expect(required).toBeDisabled();
    const analytics = screen.getByRole('checkbox', { name: /Analytics/ });
    expect(analytics).not.toBeChecked();
    await user.click(analytics);
    await user.click(button('Save Preferences'));
    expect(dialog).not.toBeInTheDocument();
    expect(storedConsent()).toEqual({
      necessary: true,
      analytics: true,
      updatedAt: expect.any(String),
    });
    expect(new Date(storedConsent().updatedAt).toISOString()).toBe(storedConsent().updatedAt);
    expect(screen.getByRole('status')).toHaveTextContent('Analytics enabled');
  });

  it('restores focus and discards unsaved changes on Escape or Close after consent', async () => {
    const user = mountCookies();
    await user.click(button('Accept All'));
    const saved = storedConsent();
    expect(saved.analytics).toBe(true);
    const settings = button('Cookie settings');
    await user.click(settings);
    const analytics = screen.getByRole('checkbox', { name: /Analytics/ });
    expect(analytics).toBeChecked();
    await user.click(analytics);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(settings).toHaveFocus();
    await user.click(settings);
    expect(screen.getByRole('checkbox', { name: /Analytics/ })).toBeChecked();
    await user.click(button('Close'));
    expect(settings).toHaveFocus();
    expect(storedConsent()).toEqual(saved);
  });

  it('revokes saved consent and removes only analytics and heatmap scripts', async () => {
    localStorage.setItem(
      STORAGE_KEYS.consent,
      JSON.stringify({ necessary: true, analytics: true }),
    );
    const clarity = vi.fn();
    vi.stubGlobal('clarity', clarity);
    const user = mountCookies();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const scripts = ['analytics', 'heatmap', 'unrelated'].map((name) => {
      const node = document.createElement('script');
      node.type = 'application/json';
      node.setAttribute('data-shababuna-' + name, 'true');
      document.body.appendChild(node);
      return node;
    });
    try {
      await user.click(button('Cookie settings'));
      await user.click(button('Reject Non-Essential'));
      expect(storedConsent()).toMatchObject({ necessary: true, analytics: false });
      expect(screen.getByRole('status')).toHaveTextContent('Analytics off');
      expect(clarity).toHaveBeenCalledWith('consent', false);
      expect(scripts.map((node) => node.isConnected)).toEqual([false, false, true]);
    } finally {
      scripts.forEach((node) => node.remove());
    }
  });

  it('allows dismissal when focus was on a keyboard-accessible SVG before the banner mounted', async () => {
    render(
      <svg role="img" aria-label="Size guide" tabIndex={0}>
        <title>Size guide</title>
      </svg>,
    );
    const guide = screen.getByRole('img', { name: 'Size guide' });
    guide.focus();
    expect(guide).toHaveFocus();
    const user = mountCookies();
    expect(screen.getByRole('dialog')).toHaveFocus();
    await user.click(button('Reject Non-Essential'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(storedConsent()).toMatchObject({ necessary: true, analytics: false });
  });

  it('keeps the policy link available without language or consent providers', () => {
    render(
      <MemoryRouter>
        <CookieBanner />
      </MemoryRouter>,
    );
    expect(screen.getByRole('link')).toHaveAttribute('href', '/cookies');
    const { result } = renderHook(useCookies);
    act(() => {
      result.current.openPreferences();
      result.current.save(true);
      result.current.closePreferences();
    });
    expect(result.current).toMatchObject({
      analyticsAllowed: false,
      consent: null,
      preferencesOpen: false,
    });
    expect(storedConsent()).toBeNull();
  });
});

describe('Comparison ownership and tab synchronization', () => {
  const guestKey = STORAGE_KEYS.compare + ':guest';
  const accountKey = STORAGE_KEYS.compare + ':user:shopper';
  const compareHook = () => renderHook(useCompare, { wrapper: CompareProvider });

  beforeEach(() => {
    // Exercise the storage event transport, keeping all notifications in this DOM.
    vi.stubGlobal('BroadcastChannel', undefined);
  });

  function notify({ type = 'compare', scope, messageId }) {
    const newValue = JSON.stringify({ type, scope, messageId, originTabId: 'other-tab' });
    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: '__bc__:shababuna-compare-channel',
          newValue,
        }),
      );
    });
  }

  it.each([
    [null, 'guest', guestKey],
    [{ id: 'shopper' }, 'shopper', accountKey],
  ])('rereads only the active scope on new compare messages for %j', (user, scope, key) => {
    fixtures.auth.user = user;
    localStorage.setItem(key, '["previous"]');
    const { result } = compareHook();
    localStorage.setItem(key, '["one","one"," ",null,"two","three","four","five"]');
    notify({ type: 'cart', scope, messageId: 'unrelated' });
    notify({ scope: 'different-owner', messageId: 'foreign' });
    expect(result.current.ids).toEqual(['previous']);
    notify({ scope, messageId: 'current' });
    expect(result.current.ids).toEqual(['one', 'two', 'three', 'four']);
    expect(result.current.count).toBe(result.current.max);
    expect(JSON.parse(localStorage.getItem(key))).toEqual(result.current.ids);
    localStorage.setItem(key, '[]');
    notify({ scope, messageId: 'current' });
    expect(result.current.count).toBe(4);
    notify({ scope, messageId: 'clear' });
    expect(result.current.count).toBe(0);
  });

  it('recovers from a valid JSON object stored in place of a comparison list', () => {
    localStorage.setItem(guestKey, '{"ids":["stale"]}');
    const { result } = compareHook();
    expect(result.current.ids).toEqual([]);
    expect(localStorage.getItem(guestKey)).toBe('[]');
  });

  it('enforces the comparison limit until a selection is removed', () => {
    const { result } = compareHook();
    act(() => result.current.replace(['a', 'b', 'c', 'd']));
    act(() => result.current.toggle('e'));
    expect(result.current.has('e')).toBe(false);
    act(() => result.current.toggle('b'));
    act(() => result.current.toggle('e'));
    expect(result.current.ids).toEqual(['a', 'c', 'd', 'e']);
    act(() => result.current.remove('a'));
    expect(JSON.parse(localStorage.getItem(guestKey))).toEqual(['c', 'd', 'e']);
    act(() => result.current.clear());
    expect(localStorage.getItem(guestKey)).toBe('[]');
  });

  it('does not reuse guest choices or write while a new account is loading', () => {
    localStorage.setItem(guestKey, '["guest-item"]');
    const { result, rerender } = compareHook();
    fixtures.auth = { user: { id: 'shopper' }, loading: true };
    rerender();
    expect(result.current.ids).toEqual([]);
    act(() => result.current.toggle('new-item'));
    expect(result.current.ids).toEqual(['new-item']);
    expect(localStorage.getItem(guestKey)).toBe('["guest-item"]');
    expect(localStorage.getItem(accountKey)).toBeNull();
  });

  it('keeps a change in memory without broadcasting it if storage is full', () => {
    const { result } = compareHook();
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage full', 'QuotaExceededError');
    });
    act(() => result.current.toggle('local'));
    expect(result.current.has('local')).toBe(true);
    expect(write).toHaveBeenCalledExactlyOnceWith(guestKey, '["local"]');
    expect(localStorage.getItem(guestKey)).toBeNull();
  });

  it('is inert outside the provider', () => {
    const { result } = renderHook(useCompare);
    act(() => {
      result.current.toggle('first');
      result.current.replace(['other']);
      result.current.remove('first');
      result.current.clear();
    });
    expect(result.current.has('other')).toBe(false);
    expect(result.current).toMatchObject({ count: 0, ids: [], max: 4 });
    expect(localStorage.getItem(guestKey)).toBeNull();
  });
});

function SearchScreen() {
  const [open, setOpen] = useState(false);
  const trigger = useRef(null);
  const location = useLocation();
  const navigation = useNavigationType();
  return (
    <>
      <button ref={trigger} onClick={() => setOpen(true)}>
        Open search
      </button>
      <SearchOverlay open={open} onClose={() => setOpen(false)} triggerRef={trigger} />
      <output>
        {navigation} {location.pathname}
        {location.search}
        {location.hash}
      </output>
    </>
  );
}

async function mountSearch(products = []) {
  fixtures.products = products.filter(hasRealProductMedia);
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/shop?offer=all#list']}>
      <SearchScreen />
    </MemoryRouter>,
  );
  const trigger = button('Open search');
  await user.click(trigger);
  const input = screen.getByRole('combobox', { name: 'Search Shababuna' });
  return { user, input, trigger };
}

describe('Search overlay routing and catalog selection', () => {
  const catalog = [
    {
      id: '1',
      name: { en: 'Summit' },
      slug: 'summit',
      price: 38,
      compareAt: 50,
      image: '/images/products/shoe.png',
      mediaStatus: 'verified',
    },
    {
      id: '2',
      name: { en: 'Summit Pro' },
      slug: 'summit-pro',
      quoteOnly: true,
      price: 0,
      image: '/images/products/pro.png',
      mediaStatus: 'verified',
    },
  ];

  afterEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it.each([
    ['New this week', '/discover/new-this-week'],
    ['Trending now', '/discover/trending-now'],
    ['Performance picks', '/discover/performance-picks'],
    ['Releases', '/releases'],
  ])('replaces the overlay entry when following %s', async (label, destination) => {
    const { user, trigger } = await mountSearch();
    expect(document.body).toHaveClass('scroll-locked');
    const link = screen.getByRole('link', { name: label });
    expect(link).toHaveAttribute('href', destination);
    await user.click(link);
    expect(screen.getByRole('status').textContent).toBe('REPLACE ' + destination);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.body).not.toHaveClass('scroll-locked');
    expect(trigger).toHaveFocus();
  });

  it('clears a restored overlay entry on Escape without going back a second time', async () => {
    window.history.replaceState(
      { shababunaSearchOverlay: true, context: 'catalog' },
      '',
      '/shop?offer=all#list',
    );
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const push = vi.spyOn(window.history, 'pushState');
    const { user, trigger } = await mountSearch();
    await user.keyboard('{Escape}');
    expect(push).not.toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
    expect(window.history.state.context).toBe('catalog');
    expect(window.history.state.shababunaSearchOverlay).toBeUndefined();
    expect(window.location.search + window.location.hash).toBe('?offer=all#list');
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('wraps focus in both directions and returns it to the trigger on browser Back', async () => {
    const { user, input, trigger } = await mountSearch();
    await waitFor(() => expect(input).toHaveFocus());
    const first = button('Close search');
    const last = screen.getByRole('link', { name: 'Releases' });
    await user.tab({ shift: true });
    expect(first).toHaveFocus();
    await user.tab({ shift: true });
    expect(last).toHaveFocus();
    await user.tab();
    expect(first).toHaveFocus();

    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    window.history.replaceState({ filter: 'new' }, '', '/shop?offer=all#list');
    fireEvent.popState(window, { state: window.history.state });
    expect(back).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(window.history.state).toEqual({ filter: 'new' });
  });

  it('retains unrelated history when the parent removes the overlay', async () => {
    window.history.replaceState({ filter: 'new' }, '', '/');
    await mountSearch();
    expect(window.history.state.shababunaSearchOverlay).toBe(true);
    cleanup();
    expect(window.history.state.filter).toBe('new');
    expect(window.history.state.shababunaSearchOverlay).toBeUndefined();
    expect(document.documentElement).not.toHaveClass('search-modal-open');
  });

  it('cancels a new overlay entry once and unlocks scrolling', async () => {
    const back = vi.spyOn(window.history, 'back').mockImplementation(() => {});
    const { user, trigger } = await mountSearch();
    await user.click(button('Close search'));
    expect(back).toHaveBeenCalledOnce();
    expect(trigger).toHaveFocus();
    expect(document.body).not.toHaveClass('scroll-locked');
  });

  it('clears a trending query, ignores blank input and encodes a submitted search', async () => {
    const { user, input } = await mountSearch();
    await user.click(button('Game Jerseys'));
    expect(input).toHaveValue('Game Jerseys');
    expect(input).toHaveFocus();
    await user.click(button('Clear search'));
    expect(input).toHaveValue('');
    await user.keyboard('  {Enter}');
    expect(screen.getByRole('dialog')).toBeVisible();
    await user.keyboard('shoes & socks  {Enter}');
    expect(screen.getByRole('status').textContent).toBe('REPLACE /search?q=shoes%20%26%20socks');
  });

  it('supports moving up to a previous suggestion before submitting', async () => {
    const { user, input } = await mountSearch(catalog);
    await user.type(input, 'summit');
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(within(options[0]).getByText('Summit', { selector: 'mark' })).toBeVisible();
    expect(screen.getByText('USD 38')).toBeVisible();
    expect(screen.getByText('USD 50')).toBeVisible();
    expect(screen.getByText('Price on request')).toBeVisible();
    await user.keyboard('{ArrowDown}{ArrowDown}');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowUp}');
    expect(input).toHaveAttribute('aria-activedescendant', options[0].id);
    await user.keyboard('{Enter}');
    expect(screen.getByRole('status').textContent).toBe('REPLACE /products/summit');
  });

  it('switches from a wrapped keyboard selection to a hovered suggestion before clicking', async () => {
    const { user, input } = await mountSearch(catalog);
    await user.type(input, 'summit{ArrowUp}');
    const options = screen.getAllByRole('option');
    expect(options[1]).toHaveAttribute('aria-selected', 'true');
    const first = within(options[0]).getByRole('button');
    await user.hover(first);
    expect(options[0]).toHaveAttribute('aria-selected', 'true');
    await user.click(first);
    expect(screen.getByRole('status').textContent).toBe('REPLACE /products/summit');
  });

  it('opens a regular-price product tile without showing a previous price', async () => {
    const { user, input } = await mountSearch([{ ...catalog[0], compareAt: null }]);
    await user.type(input, 'summit');
    const tile = screen.getByRole('link', { name: /Summit/ });
    expect(tile).toHaveAttribute('href', '/products/summit');
    expect(tile).toHaveTextContent('USD 38');
    expect(tile).not.toHaveTextContent('USD 50');
    await user.click(tile);
    expect(screen.getByRole('status').textContent).toBe('REPLACE /products/summit');
  });

  it('offers a request route without translations or catalog matches', async () => {
    const { user, input } = await mountSearch();
    await user.type(input, 'no-such-catalog-row');
    expect(input).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByText('No results.')).toBeVisible();
    await user.click(screen.getByRole('link', { name: 'Send a product request' }));
    expect(screen.getByRole('status').textContent).toBe('REPLACE /special-request');
  });
});

describe('Localized page metadata and organization schema', () => {
  const edition = readEdition({
    revision: 2,
    blocks: [
      { kind: 'hero', path: '/', en: 'Intro', ar: 'المقدمة' },
      { kind: 'seo', path: '/shop', en: 'Basketball gear', ar: 'معدات كرة السلة' },
      {
        kind: 'seo',
        path: '/',
        titleEn: 'Home court',
        titleAr: 'الصفحة الرئيسية',
        en: 'Discover the collection',
        ar: 'اكتشف المجموعة',
        poster: '/images/home.png',
      },
    ],
  });

  function Page(props) {
    return (
      <LanguageProvider>
        <SiteContext.Provider value={edition}>
          <Seo {...props} />
        </SiteContext.Provider>
      </LanguageProvider>
    );
  }

  function headTag(selector) {
    const nodes = document.head.querySelectorAll(selector);
    expect(nodes).toHaveLength(1);
    return nodes[0];
  }

  beforeEach(() => {
    const original = [...document.head.childNodes];
    document.head.replaceChildren();
    return () => document.head.replaceChildren(...original);
  });

  it.each([
    ['en', 'Home court', SITE.name, 'Discover the collection', 'en_US', 'ar_AR'],
    ['ar', 'الصفحة الرئيسية', SITE.nameAr, 'اكتشف المجموعة', 'ar_AR', 'en_US'],
  ])(
    'uses only the matching SEO block for %s and creates one canonical home tag',
    (lang, title, brand, description, locale, alternate) => {
      localStorage.setItem(STORAGE_KEYS.language, lang);
      render(<Page />);
      expect(document.title).toBe(title + ' | ' + brand);
      expect(headTag('meta[name="description"]').content).toBe(description);
      expect(headTag('meta[property="og:image"]').content).toBe(
        SITE.storefrontOrigin + '/images/home.png',
      );
      expect(headTag('meta[property="og:locale"]').content).toBe(locale);
      expect(headTag('meta[property="og:locale:alternate"]').content).toBe(alternate);
      expect(headTag('link[rel="canonical"]').getAttribute('href')).toBe(SITE.storefrontOrigin);
    },
  );

  it('consolidates conflicting static tags and updates them on navigation from a private route', () => {
    document.head.innerHTML = [
      '<meta name="robots" content="index"><meta name="robots" content="noindex">',
      '<meta property="og:image" content="/one"><meta property="og:image" content="/two">',
      '<link rel="canonical" href="/old"><link rel="canonical" href="/other">',
    ].join('');
    const original = document.head.querySelector('link[rel="canonical"]');
    const { rerender } = render(<Page path="/account" title={SITE.name + ' Account'} noindex />);
    expect(document.title).toBe(SITE.name + ' Account');
    expect(headTag('meta[name="robots"]').content).toBe('noindex, nofollow');
    expect(headTag('meta[property="og:image"]').content).toBe(
      SITE.storefrontOrigin + SITE.defaultOg,
    );
    expect(headTag('link[rel="canonical"]')).toBe(original);
    expect(original.href).toBe(SITE.storefrontOrigin + '/account');

    const image = 'https://images.example.test/shop.jpg';
    rerender(<Page path="/shop" title="Shop" image={image} />);
    expect(document.title).toBe('Shop | ' + SITE.name);
    expect(headTag('meta[name="robots"]').content).toBe('index, follow, max-image-preview:large');
    expect(headTag('meta[name="description"]').content).toBe('Basketball gear');
    expect(headTag('meta[property="og:image"]').content).toBe(image);
    expect(headTag('meta[name="twitter:image"]').content).toBe(image);
    expect(headTag('link[rel="canonical"]')).toBe(original);
    expect(original.href).toBe(SITE.storefrontOrigin + '/shop');
  });

  it('exposes configured public profiles and the storefront search action in structured data', () => {
    const [organization, website] = organizationSchema();
    expect(organization).toMatchObject({
      '@context': 'https://schema.org',
      '@type': ['Organization', 'OnlineStore'],
      name: SITE.name,
      url: SITE.storefrontOrigin,
      logo: SITE.storefrontOrigin + SITE.logo,
      email: SITE.email,
      sameAs: Object.values(SITE.social).filter(Boolean),
    });
    expect(organization.sameAs).not.toContain('');
    expect(website).toMatchObject({
      '@type': 'WebSite',
      url: SITE.storefrontOrigin,
      potentialAction: {
        '@type': 'SearchAction',
        target: SITE.storefrontOrigin + '/search?q={query}',
        'query-input': 'required name=query',
      },
    });
  });
});
