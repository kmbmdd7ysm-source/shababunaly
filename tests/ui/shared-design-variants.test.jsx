import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STORAGE_KEYS } from '../../src/config';
import { LanguageProvider } from '../../src/context/LanguageContext';
import ProductionDesignEditor from '../../src/components/custom/ProductionDesignEditor';
import DesignPreview from '../../src/components/custom/DesignPreview';
import DesignSharePage from '../../src/pages/DesignSharePage';
import AdvancedCustomizePage from '../../src/pages/AdvancedCustomizePage';
import SavedSection from '../../src/pages/account/SavedSection';

const boundary = vi.hoisted(() => {
  vi.stubEnv('VITE_TURNSTILE_SITE_KEY', 'local-widget-fixture');
  return { user: null, fetch: vi.fn() };
});
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => ({ user: boundary.user }) }));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ capabilities: { inbox: true, artwork: false } }),
}));
vi.mock('../../src/services/supabase', () => ({ getSupabase: async () => null }));

const nativeId = 'native-73b89b02-188b-43aa-ac16-6bb723256cde';
const nativeToken = 'shv1_' + '13'.repeat(32);
const reviewToken = '47'.repeat(32);
const response = (value, status = 200) => new Response(JSON.stringify(value), { status });
const proof = {
  id: 'preview',
  name: 'Travel kit',
  version: 3,
  status: 'proof',
  permissions: 'view',
  productType: 'game-jersey',
  designData: {
    productType: 'game-jersey',
    studio: {
      activeView: 'back',
      layers: [
        { view: 'front', type: 'text', content: 'Hawks', x: 50, y: 30, width: 40 },
        { view: 'back', type: 'number', content: '21', x: 50, y: 50, width: 35 },
      ],
    },
  },
};

const load = (design) => boundary.fetch.mockResolvedValueOnce(response({ ok: true, design }));
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const fill = (name, value) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
function review(token = reviewToken) {
  return render(
    <MemoryRouter initialEntries={['/design-share/' + token]}>
      <LanguageProvider>
        <Routes>
          <Route path="/design-share/:token" element={<DesignSharePage />} />
        </Routes>
      </LanguageProvider>
    </MemoryRouter>,
  );
}
let script;
let widget;
beforeEach(() => {
  localStorage.clear();
  boundary.user = null;
  boundary.fetch.mockReset();
  vi.stubGlobal('fetch', boundary.fetch);
  vi.stubGlobal('matchMedia', (media) => ({
    media,
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  script = document.createElement('script');
  script.dataset.shababunaTurnstile = '1';
  document.head.appendChild(script);
  widget = null;
  vi.stubGlobal('turnstile', {
    render(_host, options) {
      widget = options;
      return 'local-verification';
    },
    remove() {},
  });
});
afterEach(() => {
  script.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  localStorage.clear();
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('dir');
});

describe('Private proof review', () => {
  it('displays the two sides of a native proof without creating a comment or approval form', async () => {
    load(proof);
    review(nativeToken);
    await screen.findByRole('heading', { name: proof.name });
    expect(screen.getByText('Version 3 · Status: proof')).toBeVisible();
    expect(screen.getByRole('tab', { name: 'back' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('application')).toHaveTextContent('21');
    const canvas = screen.getByRole('application');
    for (const [view, text] of [
      ['front', 'Hawks'],
      ['back', '21'],
    ]) {
      const tab = screen.getByRole('tab', { name: view });
      fireEvent.click(tab);
      await waitFor(() => {
        expect(tab).toHaveAttribute('aria-selected', 'true');
        expect(canvas).toHaveAttribute('data-view', view);
        expect(canvas).toHaveTextContent(text);
      });
    }
    expect(screen.getByLabelText('Content')).toBeDisabled();
    expect(screen.queryByText('Review comments')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Submit Comment' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve Final Proof' })).toBeNull();
    expect(document.querySelector('meta[name=robots]')).toHaveAttribute(
      'content',
      'noindex, nofollow',
    );
    expect(document.querySelector('link[rel=canonical]').href).not.toContain(nativeToken);
    expect(boundary.fetch.mock.calls).toEqual([
      [
        '/api/design-share?token=' + nativeToken,
        { method: 'GET', cache: 'no-store', headers: { Accept: 'application/json' } },
      ],
    ]);
  });

  it('keeps the selected proof side and pin after a delayed jersey update', () => {
    const onPoint = vi.fn();
    const value = {
      ...proof.designData.studio,
      layers: proof.designData.studio.layers.map((layer) => ({
        ...layer,
        id: 'kit-' + layer.view,
      })),
    };
    const view = (number) => (
      <LanguageProvider>
        <ProductionDesignEditor
          design={{ productType: 'game-jersey', number }}
          value={value}
          readOnly
          onCanvasPoint={onPoint}
        />
      </LanguageProvider>
    );
    const { rerender } = render(view('21'));
    const canvas = screen.getByRole('application');
    expect(canvas).toHaveTextContent('21');
    const front = screen.getByRole('tab', { name: 'front' });
    fireEvent.click(front);
    expect(canvas).toHaveTextContent('Hawks');
    rerender(view('34'));
    expect(front).toHaveAttribute('aria-selected', 'true');
    expect(canvas).toHaveAttribute('data-view', 'front');
    expect(canvas).toHaveTextContent('Hawks');
    expect(screen.getByLabelText('Content')).toBeDisabled();
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 10,
      top: 20,
      width: 320,
      height: 400,
    });
    fireEvent.keyDown(canvas, { key: 'Enter' });
    expect(onPoint).toHaveBeenCalledWith({ view: 'front', x: 50, y: 50 });
    fireEvent.click(screen.getByRole('tab', { name: 'back' }));
    expect(canvas).toHaveTextContent('34');
    expect(canvas).not.toHaveTextContent('21');
    expect(boundary.fetch).not.toHaveBeenCalled();
  });

  it('keeps a partial review response with no permission or publication metadata read-only', async () => {
    load({ id: 'legacy-1', designData: proof.designData });
    review();
    await screen.findByText('Private expiring link');
    expect(document.title).toContain('Design Review');
    expect(document.title).not.toContain(reviewToken);
    expect(screen.getByRole('application')).toHaveTextContent('21');
    expect(screen.getByLabelText('Content')).toBeDisabled();
    expect(screen.queryByText('Proof decision')).toBeNull();
    expect(screen.queryByText('Add a pinned review comment')).toBeNull();
    expect(screen.queryByText(/undefined|null/)).toBeNull();
    expect(widget).toBeNull();
    expect(boundary.fetch).toHaveBeenCalledTimes(1);
  });

  it('uses the Arabic front label for unplaced feedback and preserves a saved custom view label', async () => {
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    const createdAt = '2025-01-12T12:00:00Z';
    load({
      ...proof,
      id: 'review-2',
      status: 'proof_ready',
      comments: [
        { id: 'unplaced', createdAt, text: 'حرّك الرقم' },
        { id: 'panel', createdAt, author: 'مريم', view: 'الكم الأيسر' },
      ],
    });
    review();
    await screen.findByRole('heading', { name: 'تعليقات المراجعة' });
    const [unplaced, panel] = screen.getAllByRole('article');
    expect(unplaced).toHaveTextContent('المراجع');
    expect(unplaced).toHaveTextContent('أمامي ·');
    expect(unplaced).toHaveTextContent('حرّك الرقم');
    expect(panel).toHaveTextContent('مريم');
    expect(panel).toHaveTextContent('الكم الأيسر ·');
    expect(panel).not.toHaveTextContent(/undefined|null/);
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.queryByRole('button', { name: 'إرسال التعليق' })).toBeNull();
  });

  it('accepts a verified first comment when the initial response omitted the discussion', async () => {
    load({ ...proof, id: 'review-3', permissions: 'comment', status: 'proof_ready' });
    const comment = {
      id: 'pin-1',
      author: 'Taylor',
      text: 'Move to the seam',
      view: 'side',
      x: 0,
      y: 30,
    };
    boundary.fetch.mockResolvedValueOnce(response({ ok: true, comment }, 201));
    review();
    await screen.findByText('Add a pinned review comment');
    expect(screen.queryByText('Review comments')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'side' }));
    const canvas = screen.getByRole('application');
    await waitFor(() => expect(canvas).toHaveAttribute('data-view', 'side'));
    vi.spyOn(canvas, 'getBoundingClientRect').mockReturnValue({
      left: 16,
      top: 30,
      width: 200,
      height: 300,
    });
    fireEvent.click(canvas, { clientX: 16, clientY: 120 });
    expect(screen.getByLabelText('X %')).toHaveValue(0);
    expect(screen.getByLabelText('Y %')).toHaveValue(30);
    expect(screen.getByLabelText('View')).toHaveValue('side');
    fill('Name', comment.author);
    fill('Comment', comment.text);
    expect(button('Submit Comment')).toBeDisabled();
    await act(async () => widget.callback('previous-check'));
    expect(button('Submit Comment')).toBeEnabled();
    await act(async () => widget['expired-callback']());
    expect(button('Submit Comment')).toBeDisabled();
    expect(screen.getByLabelText('Comment')).toHaveValue(comment.text);
    expect(boundary.fetch).toHaveBeenCalledTimes(1);
    await act(async () => widget.callback('verified-comment'));
    expect(button('Submit Comment')).toBeEnabled();
    click('Submit Comment');
    expect(await screen.findByRole('alert')).toHaveTextContent('Comment added securely');
    expect(boundary.fetch).toHaveBeenCalledTimes(2);
    const [path, init] = boundary.fetch.mock.calls[1];
    expect(path).toBe('/api/design-share');
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store' });
    expect(JSON.parse(init.body)).toEqual({
      action: 'comment',
      name: 'Taylor',
      email: '',
      text: comment.text,
      view: 'side',
      x: 0,
      y: 30,
      token: reviewToken,
      turnstileToken: 'verified-comment',
    });
    expect(screen.getByRole('article')).toHaveTextContent('Taylor');
    expect(screen.getByRole('article')).toHaveTextContent('SIDE ·');
    expect(screen.getByRole('article')).toHaveTextContent(comment.text);
    expect(screen.getByLabelText('Comment')).toHaveValue('');
    expect(button('Submit Comment')).toBeDisabled();
    expect(screen.queryByText('Proof decision')).toBeNull();
  });
});

describe('Buyer designs', () => {
  it.each(['enabled', 'denied', 'unavailable'])(
    'rejects a truncated response and keeps a valid link when clipboard access is %s',
    async (access) => {
      boundary.user = { id: 'buyer-one', email: 'buyer@example.invalid' };
      boundary.fetch
        .mockResolvedValueOnce(
          response({ ok: true, design: { id: nativeId, version: 1, status: 'draft' } }),
        )
        .mockResolvedValueOnce(response({ ok: true, token: nativeToken.slice(0, -1) }))
        .mockResolvedValueOnce(response({ ok: true, token: nativeToken }));
      const writeText = vi.fn().mockResolvedValue(undefined);
      if (access === 'denied')
        writeText.mockRejectedValue(new DOMException('Blocked', 'NotAllowedError'));
      const clipboard = access === 'unavailable' ? undefined : { writeText };
      vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: clipboard } }));
      render(
        <MemoryRouter initialEntries={['/customize/advanced']}>
          <LanguageProvider>
            <AdvancedCustomizePage />
          </LanguageProvider>
        </MemoryRouter>,
      );
      const steps = within(screen.getByRole('navigation', { name: 'Design steps' }));
      fireEvent.click(steps.getByRole('button', { name: /Design$/ }));
      expect(button('Secure Share Link')).toBeDisabled();
      click('Save Design');
      await screen.findByText('Design saved securely to your account.');
      expect(JSON.parse(boundary.fetch.mock.calls[0][1].body)).toMatchObject({
        action: 'save',
        id: null,
      });
      expect(button('Secure Share Link')).toBeEnabled();
      click('Secure Share Link');
      const status = screen.getByText('Design saved securely to your account.');
      await waitFor(() =>
        expect(status).not.toHaveTextContent('Design saved securely to your account.'),
      );
      expect(status).toHaveTextContent('Reload this design and try again.');
      expect(status).not.toHaveTextContent(/copied|sign in/i);
      expect(writeText).not.toHaveBeenCalled();
      expect(screen.queryByLabelText('Secure design share link')).toBeNull();
      click('Secure Share Link');
      const url = window.location.origin + '/design-share/' + nativeToken;
      expect(await screen.findByLabelText('Secure design share link')).toHaveValue(url);
      if (access === 'unavailable') expect(writeText).not.toHaveBeenCalled();
      else expect(writeText).toHaveBeenCalledExactlyOnceWith(url);
      if (access === 'enabled')
        expect(await screen.findByText(/Secure design link copied/)).toBeVisible();
      else
        expect(
          screen.queryByText(
            /Secure design link copied|Save the design and sign in|Reload this design/,
          ),
        ).toBeNull();
      expect(boundary.fetch).toHaveBeenCalledTimes(3);
      for (const [path, init] of boundary.fetch.mock.calls.slice(1)) {
        expect(path).toBe('/api/customer-designs');
        expect(init).toMatchObject({
          method: 'POST',
          headers: { 'X-Shababuna-Account': 'buyer-one' },
          credentials: 'same-origin',
          cache: 'no-store',
        });
        expect(JSON.parse(init.body)).toEqual({ action: 'share', id: nativeId, version: 1 });
      }
    },
  );

  it.each(['late success', 'late failure'])(
    'ignores a previous buyer’s saved-design response after a switch (%s)',
    async (outcome) => {
      const pending = Promise.withResolvers();
      const view = () => (
        <MemoryRouter>
          <SavedSection
            key={boundary.user.id}
            pick={(label) => label.en}
            wishlistCount={0}
            recentlyViewedCount={0}
            compareCount={0}
          />
        </MemoryRouter>
      );
      boundary.fetch
        .mockReturnValueOnce(pending.promise)
        .mockResolvedValueOnce(
          response({ ok: true, designs: [{ id: nativeId, name: 'New kit', version: 2 }] }),
        );
      boundary.user = { id: 'first' };
      const { rerender } = render(view());
      await waitFor(() => expect(boundary.fetch).toHaveBeenCalledTimes(1));
      boundary.user = { id: 'second' };
      rerender(view());
      await screen.findByRole('link', { name: 'New kit · Version 2' });
      await act(async () =>
        pending.resolve(
          outcome === 'late success'
            ? response({ ok: true, designs: [{ id: 'old', name: 'Previous draft', version: 1 }] })
            : response({ ok: false, error: 'customer_session_changed' }, 409),
        ),
      );
      expect(
        boundary.fetch.mock.calls.map(([, init]) => init.headers['X-Shababuna-Account']),
      ).toEqual(['first', 'second']);
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText(/Previous draft/)).toBeNull();
      expect(screen.getByRole('link', { name: 'New kit · Version 2' })).toHaveAttribute(
        'href',
        '/customize/advanced?design=' + nativeId,
      );
    },
  );

  it('shows the team and player on the default preview and identifies it as a draft', () => {
    render(
      <LanguageProvider>
        <DesignPreview
          design={{
            productType: 'game-set',
            teamName: 'HAWKS',
            playerName: 'SAM',
            number: '21',
          }}
        />
      </LanguageProvider>,
    );
    const preview = within(
      screen.getByRole('img', { name: 'Custom uniform front and back preview' }),
    );
    expect(preview.getByText('HAWKS')).toBeVisible();
    expect(preview.getByText('SAM')).toBeVisible();
    expect(preview.getAllByText('21')).toHaveLength(4);
    expect(
      screen.getByText(/Manufacturing starts only after the final production proof/),
    ).toBeVisible();
  });
});
