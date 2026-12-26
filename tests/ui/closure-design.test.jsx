import { webcrypto } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { STORAGE_KEYS } from '../../src/config';
import { DEFAULT_CUSTOM_DESIGN } from '../../src/data/customization';
import AdvancedCustomizePage from '../../src/pages/AdvancedCustomizePage';
import ProductionDesignEditor from '../../src/components/custom/ProductionDesignEditor';
import { unzipEntries } from '../../src/utils/rosterSpreadsheet';

// Exercise the configured verification widget using only its browser API.
const fixtures = vi.hoisted(() => {
  vi.stubEnv('VITE_TURNSTILE_SITE_KEY', 'local-widget-fixture');
  return { user: null, artwork: false, web: vi.fn(), provider: null };
});
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => ({ user: fixtures.user }) }));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ capabilities: { artwork: fixtures.artwork, inbox: fixtures.artwork } }),
}));
vi.mock('../../src/services/supabase', () => ({ getSupabase: async () => fixtures.provider }));

let widget;
let script;
beforeEach(() => {
  localStorage.clear();
  fixtures.user = null;
  fixtures.artwork = false;
  fixtures.provider = null;
  widget = undefined;
  script = document.createElement('script');
  script.dataset.shababunaTurnstile = '1';
  document.head.appendChild(script);
  vi.stubGlobal('turnstile', {
    render(_host, options) {
      widget = options;
      return 'local-widget';
    },
    remove() {},
  });
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('fetch', fixtures.web);
  vi.stubGlobal('XMLHttpRequest', undefined);
  vi.stubGlobal('matchMedia', (media) => ({
    media,
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  script.remove();
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('dir');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  localStorage.clear();
});

const button = (name, scope = screen) => scope.getByRole('button', { name });
const click = (name, scope) => fireEvent.click(button(name, scope));
const tab = (name) => fireEvent.click(screen.getByRole('tab', { name }));
const change = (name, value) =>
  fireEvent.change(screen.getByLabelText(name, { selector: 'input,textarea,select' }), {
    target: { value },
  });
const choose = (name, ...files) =>
  fireEvent.change(screen.getByLabelText(name, { selector: 'input[type=file]' }), {
    target: { files },
  });
const canvas = () => screen.getByRole('application');
const step = (name) =>
  click(new RegExp(name + '$'), within(screen.getByRole('navigation', { name: 'Design steps' })));
const backFrom = (name) => click('Back', within(screen.getByRole('region', { name })));

function studio(query = '') {
  return render(
    <MemoryRouter initialEntries={['/customize/advanced' + query]}>
      <LanguageProvider>
        <AdvancedCustomizePage />
      </LanguageProvider>
    </MemoryRouter>,
  );
}

function editor(design = DEFAULT_CUSTOM_DESIGN, props = {}) {
  const onChange = vi.fn();
  const onCanvasPoint = vi.fn();
  const view = (artwork) => (
    <LanguageProvider>
      <ProductionDesignEditor
        design={artwork}
        onChange={onChange}
        onCanvasPoint={onCanvasPoint}
        {...props}
      />
    </LanguageProvider>
  );
  const { rerender } = render(view(design));
  return {
    latest: () => onChange.mock.lastCall[0],
    onCanvasPoint,
    refresh: (artwork) => rerender(view(artwork)),
  };
}

describe('Production layer controls', () => {
  it('reorders side artwork in the SVG and preserves hidden layers in the list for restoration', () => {
    const { latest } = editor({ ...DEFAULT_CUSTOM_DESIGN, number: '08', sponsorName: 'RIVERS' });
    tab('side');
    click('+ #');
    expect(screen.getByLabelText('Content')).toHaveValue('08');
    click('+ Sponsor');
    expect(screen.getByLabelText('Content')).toHaveValue('RIVERS');
    const order = () =>
      within(canvas())
        .getAllByRole('button')
        .map((el) => el.getAttribute('aria-label'));
    expect(order()).toEqual(['Number', 'Sponsor']);
    click('Move down');
    expect(order()).toEqual(['Sponsor', 'Number']);
    click('Move up');
    expect(order()).toEqual(['Number', 'Sponsor']);
    click(/^●\s*Number\s*number$/);
    fireEvent.keyDown(button('Sponsor'), { key: 'Tab' });
    expect(screen.getByLabelText('Content')).toHaveValue('08');
    click('Hide');
    expect(order()).toEqual(['Sponsor']);
    expect(
      latest().layers.find((layer) => layer.view === 'side' && layer.type === 'number'),
    ).toMatchObject({ content: '08', visible: false });
    tab('front');
    expect(button('Front number')).toHaveTextContent('08');
    tab('side');
    click(/^○\s*Number\s*number$/);
    click('Show');
    expect(order()).toEqual(['Number', 'Sponsor']);
    expect(button('Number')).toHaveTextContent('08');
  });

  it('retains the layer sponsor when the design field is cleared and synchronizes a later replacement', () => {
    const { refresh } = editor({ ...DEFAULT_CUSTOM_DESIGN, sponsorName: 'NORTH' });
    expect(button('Sponsor')).toHaveTextContent('NORTH');
    refresh({ ...DEFAULT_CUSTOM_DESIGN, sponsorName: '', accent: '#aabbcc' });
    expect(button('Sponsor')).toHaveTextContent('NORTH');
    expect(button('Sponsor').querySelector('text')).toHaveAttribute('fill', '#aabbcc');
    refresh({ ...DEFAULT_CUSTOM_DESIGN, sponsorName: 'EAST' });
    expect(button('Sponsor')).toHaveTextContent('EAST');
  });

  it('starts an editable uniform with readable defaults when no draft was supplied', () => {
    const { latest } = editor(null);
    expect(canvas()).toHaveTextContent('FULL GAME SET · FRONT');
    expect(button('Team name')).toHaveTextContent('SHABABUNA');
    tab('side');
    click('+ Sponsor');
    click('+ #');
    click('+ Text');
    expect(
      latest()
        .layers.filter((layer) => layer.view === 'side')
        .map((layer) => layer.content),
    ).toEqual(['SPONSOR', '00', 'TEAM']);
    expect(button('Custom text')).toHaveTextContent('TEAM');
  });

  it('updates safe and bleed overlays independently and restores them in undo order', () => {
    const { latest } = editor();
    const guides = () =>
      ['safe', 'bleed'].map((kind) =>
        Boolean(canvas().querySelector('.production-' + kind + '-area')),
      );
    expect(guides()).toEqual([true, false]);
    fireEvent.click(screen.getByLabelText('Bleed area'));
    expect(guides()).toEqual([true, true]);
    fireEvent.click(screen.getByLabelText('Safe area'));
    expect(guides()).toEqual([false, true]);
    expect(latest()).toMatchObject({ showSafeArea: false, showBleedArea: true });
    click('Undo');
    expect(guides()).toEqual([true, true]);
    click('Undo');
    expect(guides()).toEqual([true, false]);
  });

  it.each([
    ['hoodie', 'TEAM HOODIE', 1],
    ['team-pants', 'TEAM PANTS', 1],
    ['tracksuit', 'TEAM TRACKSUIT', 2],
    ['team-bag', 'TEAM BAG', 1],
    ['sleeve', 'PLAYER SLEEVE', 1],
    ['basketball', 'CUSTOM BASKETBALL', 1],
  ])(
    'switches every %s panel to the side profile with a view-specific pattern',
    (productType, label, panels) => {
      editor({ ...DEFAULT_CUSTOM_DESIGN, productType, pattern: 'gradient' });
      const garment = () => canvas().querySelector('svg[aria-hidden="true"]');
      const transforms = () =>
        Array.from(garment().querySelectorAll('g'), (group) => group.getAttribute('transform'));
      const front = transforms();
      expect(front).toHaveLength(panels);
      tab('side');
      expect(garment()).toHaveTextContent(label + ' · SIDE');
      expect(transforms()).toHaveLength(panels);
      transforms().forEach((transform, i) => expect(transform).not.toEqual(front[i]));
      expect(
        garment().querySelectorAll('[fill="url(#prod-gradient-' + productType + '-side)"]'),
      ).toHaveLength(panels);
      expect(
        garment().querySelector('#prod-gradient-' + productType + '-side'),
      ).toBeInTheDocument();
      tab('front');
      expect(transforms()).toEqual(front);
    },
  );

  it('ignores pointer motion on an unmeasured canvas and after the drag is cancelled', () => {
    vi.stubGlobal('PointerEvent', MouseEvent);
    const { latest, onCanvasPoint } = editor();
    const layer = button('Team name');
    const position = () => latest().layers.find((entry) => entry.label === 'Team name');
    const original = position();
    fireEvent.pointerDown(layer, { clientX: 6, clientY: 12 });
    fireEvent.pointerMove(layer, { clientX: 200, clientY: 70 });
    fireEvent.click(canvas(), { clientX: 55, clientY: 15 });
    expect(onCanvasPoint).not.toHaveBeenCalled();
    expect(position()).toEqual(original);
    fireEvent.pointerCancel(layer);
    layer.ownerSVGElement.getBoundingClientRect = () => ({ width: 600, height: 720 });
    fireEvent.pointerMove(layer, { clientX: 300, clientY: 260 });
    expect(position()).toEqual(original);
  });
});

describe('Canvas comment pins', () => {
  function withPin(readOnly) {
    const result = editor(DEFAULT_CUSTOM_DESIGN, {
      readOnly,
      value: {
        activeView: 'front',
        layers: [],
        comments: [{ id: 'pin', text: 'Check trim', x: 10, y: 20, view: 'front' }],
      },
    });
    const pin = within(canvas()).getByText('Check trim', { selector: 'title' }).closest('g');
    return { ...result, pin };
  }

  it.each(['click', 'Enter', ' '])(
    'resolves with %j directly on the pin and restores the comment on undo',
    (action) => {
      const { latest, onCanvasPoint, pin } = withPin(false);
      fireEvent.keyDown(pin, { key: 'Tab' });
      expect(latest().comments[0].resolved).toBe(false);
      if (action === 'click') fireEvent.click(pin);
      else fireEvent.keyDown(pin, { key: action });
      expect(latest().comments[0].resolved).toBe(true);
      expect(pin).not.toBeInTheDocument();
      expect(onCanvasPoint).not.toHaveBeenCalled();
      expect(screen.getByText('Check trim')).toBeVisible();
      click('Undo');
      expect(within(canvas()).getByText('Check trim', { selector: 'title' })).toBeInTheDocument();
      expect(latest().comments[0].resolved).toBe(false);
    },
  );

  it('keeps a shared pin open for both keyboard and pointer viewers', () => {
    const { latest, onCanvasPoint, pin } = withPin(true);
    fireEvent.click(pin);
    fireEvent.keyDown(pin, { key: 'Enter' });
    expect(latest().comments[0]).toMatchObject({ resolved: false, x: 10, y: 20 });
    expect(pin).toBeInTheDocument();
    expect(onCanvasPoint).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: '✓' })).not.toBeInTheDocument();
  });
});

const json = (value, status = 200) => new Response(JSON.stringify(value), { status });
const account = { id: 'member-18', email: 'member@example.invalid' };
const request = (index) => JSON.parse(fixtures.web.mock.calls[index][1].body);
const success = () =>
  json({
    quote: { id: 'local-quote', quote_number: 'Q-77' },
    provider: 'center_vision',
    artworkSaved: true,
  });
async function openDesign(saved) {
  fixtures.user = account;
  fixtures.web.mockResolvedValueOnce(json({ ok: true, designs: [saved] }));
  studio('?design=' + saved.id);
  await screen.findByText('Saved design loaded.');
}
function review() {
  step('Review');
  change('Name', 'Sam');
  change('Organization', 'School Team');
  change('Email', 'studio@example.invalid');
  change('Phone / WhatsApp', '000000000');
}
const verify = () => act(() => widget.callback('fixture-check'));
const send = () => click('Send Production Review');

// The file list renders before the picker finishes preparing an upload.
// Wait for the user action to be available and never retry the click.
async function sendWithArtwork() {
  const submit = button('Send Production Review');
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
}

describe('Design workflow navigation', () => {
  it('keeps the current family, print colors, and roster while going back through the garment picker', () => {
    studio();
    click('Gamewear');
    click(/^Min 10\s*Game Jersey$/);
    click('Continue to Design');
    change('Secondary', '#fafa12');
    change('Pattern', 'split');
    change('Neckline', 'v-neck');
    expect(button('Team name').querySelector('text')).toHaveAttribute('fill', '#fafa12');
    click('Continue to Roster');
    change('Player name 1', 'Salma');
    backFrom('Player names and numbers');
    expect(screen.getByLabelText('Secondary')).toHaveValue('#fafa12');
    backFrom('Build the visual direction');
    backFrom('Concept 3D stage');
    expect(button(/^Min 10\s*Game Jersey$/)).toHaveClass('is-active');
    click('All families');
    click('Training');
    click(/Practice Set/);
    click('Continue to Design');
    expect(screen.getByLabelText('Product')).toHaveValue('practice-set');
    expect(screen.getByLabelText('Pattern')).toHaveValue('split');
    click('Continue to Roster');
    expect(screen.getByLabelText('Player name 1')).toHaveValue('Salma');
  });

  it('skips the roster for equipment when advancing from the design', () => {
    studio('?type=basketball');
    step('Design');
    expect(screen.queryByLabelText('Neckline')).toBeNull();
    change(/Order quantity/, '');
    expect(screen.getByLabelText(/Order quantity/)).toHaveValue(0);
    change('Product', 'hoop-padding');
    expect(screen.getByLabelText(/Order quantity/)).toHaveValue(1);
    click('Continue to Review');
    expect(button('Send Production Review')).toBeEnabled();
    expect(screen.queryByText('Import CSV/XLSX')).toBeNull();
  });

  it('loads the optional concept stage on demand and keeps artwork when switching back to flat mode', async () => {
    vi.stubEnv('VITE_SHABABUNA_3D_PREVIEW', 'true');
    studio('?type=game-shorts');
    step('Model');
    expect(button('View 3D concept')).toHaveAttribute('aria-pressed', 'false');
    click('View 3D concept');
    const stage = await screen.findByRole('group', { name: 'Concept 3D WebGL stage' });
    expect(stage).toHaveTextContent('Game Shorts');
    expect(screen.queryByLabelText('Design artboard')).toBeNull();
    click('detail', within(stage));
    expect(button('detail', within(stage))).toHaveClass('is-active');
    click('Continue to Design');
    change('Number', '17');
    expect(button('Use flat preview')).toHaveAttribute('aria-pressed', 'true');
    click('Use flat preview');
    expect(stage).not.toBeInTheDocument();
    expect(screen.getByLabelText('Design artboard')).toBeVisible();
    expect(button('Front number')).toHaveTextContent('17');
  });

  it('retains the current player after cancelled, empty, and oversized roster imports', async () => {
    studio();
    step('Roster');
    change('Player name 1', 'Jordan');
    const label = 'Import CSV/XLSX';
    choose(label);
    expect(screen.getByLabelText('Player name 1')).toHaveValue('Jordan');
    const empty = new File(['Name,Number,Size'], 'empty.csv', { type: 'text/csv' });
    empty.text = async () => 'Name,Number,Size';
    choose(label, empty);
    await screen.findByText('No roster rows were found in the file.');
    expect(screen.getByLabelText('Player name 1')).toHaveValue('Jordan');
    choose(label, new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'huge.xlsx'));
    await screen.findByText('Roster file must be under 8 MB.');
    expect(screen.getByLabelText('Player name 1')).toHaveValue('Jordan');
    expect(button('Continue to Review')).toBeDisabled();
  });
});

function readBytes(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.readAsArrayBuffer(file);
  });
}

function captureDownloads() {
  const blobs = new Map();
  const downloads = new Map();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL(blob) {
        const url = 'blob:local-' + (downloads.size + 1);
        blobs.set(url, blob);
        return url;
      }
      static revokeObjectURL(url) {
        blobs.delete(url);
      }
    },
  );
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
    downloads.set(this.download, blobs.get(this.href));
  });
  return { downloads, blobs };
}

describe('Production document downloads', () => {
  it.each(['draft', 'native-12'])(
    'exports matching %s references and player print data in both PDFs, concept and artwork ZIP',
    async (id) => {
      const { downloads, blobs } = captureDownloads();
      if (id === 'draft') {
        studio('?type=game-jersey');
        step('Design');
      } else {
        await openDesign({
          id,
          version: 3,
          status: 'approved',
          design_data: { productType: 'game-jersey' },
        });
      }
      const reference = id === 'draft' ? 'DRAFT' : id;
      change('Team name', 'Eagles');
      change('Secondary', '#ccddff');
      change('Production notes', 'Stitch collar');
      step('Roster');
      change('Player name 1', 'Player One');
      change('Print name 1', 'Solo');
      change('Player number 1', '23');
      change('Jersey size 1', 'M');
      backFrom('Player names and numbers');
      click('Download Proof PDF');
      click('Download Tech Pack');
      click('Production Artwork ZIP');
      step('Proof');
      click('Download concept pack');
      expect(downloads.size).toBe(4);
      expect(blobs.size).toBe(0);
      expect(document.querySelector('a[download]')).toBeNull();
      for (const [prefix, title] of [
        ['design-proof', 'Design Proof'],
        ['tech-pack', 'Tech Pack'],
        ['concept', 'Design Proof'],
      ]) {
        const file = downloads.get('shababuna-' + prefix + '-' + id + '.pdf');
        expect(file.type).toEqual('application/pdf');
        const pdf = new TextDecoder().decode(await readBytes(file));
        expect(pdf).toMatch(/^%PDF-/);
        expect(pdf).toContain('SHABABUNA ' + title + ' ' + reference);
        expect(pdf).toContain('1. SOLO');
        expect(pdf).toContain('#23 | Jersey M');
        expect(pdf).toContain('EAGLES');
        expect(pdf).toContain('#ccddff');
        expect(pdf).toMatch(/%%EOF$/);
      }
      const zip = downloads.get('shababuna-production-' + id + '.zip');
      expect(zip.type).toBe('application/zip');
      const files = await unzipEntries(await readBytes(zip));
      const decode = (key) => new TextDecoder().decode(files.get(key));
      expect(JSON.parse(decode('manifest.json'))).toMatchObject({
        reference,
        product: 'Game Jersey',
        rosterCount: 1,
        design: { secondary: '#ccddff', notes: 'Stitch collar' },
      });
      expect(decode('roster.csv')).toContain('"Player One","SOLO","23","M"');
      expect(decode('artwork/front.svg')).toContain('EAGLES');
      expect(decode('artwork/back.svg')).not.toContain('EAGLES');
      expect(JSON.parse(decode('preflight.json'))).toMatchObject({
        readyForQuote: true,
        readyForManufacturing: false,
      });
      expect(fixtures.web).toHaveBeenCalledTimes(id === 'draft' ? 0 : 1);
    },
  );
});

describe('Verification and submission', () => {
  it('issues a fresh request key after a file correction and handles a delivery receipt lacking a quote number', async () => {
    fixtures.artwork = true;
    fixtures.web
      .mockResolvedValueOnce(json({ error: 'invalid_artwork' }, 422))
      .mockResolvedValueOnce(json({ quote: { id: 'receipt-17' }, persisted: false }, 202));
    studio();
    review();
    verify();
    const upload = 'Logos, references or size sheets';
    choose(upload, new File(['Bad header'], 'old.csv', { type: 'text/csv' }));
    await screen.findByText('old.csv');
    await sendWithArtwork();
    await waitFor(() => expect(fixtures.web).toHaveBeenCalledTimes(1));
    await screen.findByText(/Could not verify a file/);
    click('Replace');
    choose(upload, new File(['Size,Count\nM,10'], 'fixed.csv', { type: 'text/csv' }));
    await screen.findByText('fixed.csv');
    await sendWithArtwork();
    await waitFor(() => expect(fixtures.web).toHaveBeenCalledTimes(2));
    const notice = await screen.findByText(/was delivered by email/);
    expect(notice).not.toHaveTextContent(/undefined|null/);
    expect(notice).toHaveTextContent(/do not create a duplicate/);
    expect(request(0).artwork[0].originalName).toBe('old.csv');
    expect(request(1).artwork[0].originalName).toBe('fixed.csv');
    expect(request(1).idempotencyKey).toBeTruthy();
    expect(request(1).idempotencyKey).not.toBe(request(0).idempotencyKey);
    expect(fixtures.web).toHaveBeenCalledTimes(2);
  });

  it('keeps the submitted roster CSV tied to its quote ID when retrying a notification without a public number', async () => {
    vi.stubGlobal(
      'File',
      class extends File {
        async arrayBuffer() {
          return (await readBytes(this)).buffer;
        }
      },
    );
    fixtures.web
      .mockResolvedValueOnce(json({ quote: { id: 'quote-36' } }))
      .mockResolvedValueOnce(json({ ok: false }, 503))
      .mockResolvedValueOnce(json({ ok: false }, 503))
      .mockResolvedValueOnce(json({ ok: true }));
    studio();
    step('Roster');
    change('Player name 1', 'Jade');
    change('Player number 1', '09');
    change('Jersey size 1', 'M');
    review();
    verify();
    send();
    await screen.findByText(/Email delivery is queued/);
    step('Roster');
    change('Player number 1', '11');
    click('Retry email notification');
    const retained = await screen.findByText(/remains saved/);
    expect(retained).not.toHaveTextContent(/undefined|null/);
    click('Retry email notification');
    const delivered = await screen.findByText(/Email delivery confirmed/);
    expect(delivered).not.toHaveTextContent(/undefined|null/);
    for (const index of [1, 2, 3]) {
      const message = request(index);
      expect(message.quoteId).toBe('quote-36');
      expect(message.files).toHaveLength(1);
      expect(message.files[0]).toMatchObject({
        name: 'shababuna-team-roster.csv',
        mime: 'text/csv',
      });
      expect(atob(message.files[0].base64)).toContain('"Jade","JADE","09","M"');
    }
    expect(
      fixtures.web.mock.calls.filter(([url]) => url === '/api/public-quote-request'),
    ).toHaveLength(1);
    expect(screen.getByLabelText('Player number 1')).toHaveValue('11');
  });

  it('stops an expired security check and accepts a refreshed token without losing contact fields', async () => {
    fixtures.web.mockResolvedValueOnce(success());
    studio();
    review();
    verify();
    act(() => widget['expired-callback']());
    send();
    expect(screen.getByText('Complete the security check before submitting.')).toBeVisible();
    expect(fixtures.web).not.toHaveBeenCalled();
    act(() => widget.callback('new-check'));
    send();
    await screen.findByText('Request Q-77 saved for review.');
    expect(request(0)).toMatchObject({
      turnstileToken: 'new-check',
      payload: { customerEmail: 'studio@example.invalid' },
    });
    expect(fixtures.web).toHaveBeenCalledTimes(1);
  });
});

describe('Account drafts', () => {
  it('starts a fresh review with the account email when a guest signs in', () => {
    const { rerender } = studio();
    review();
    fixtures.user = account;
    rerender(
      <MemoryRouter initialEntries={['/customize/advanced']}>
        <LanguageProvider>
          <AdvancedCustomizePage />
        </LanguageProvider>
      </MemoryRouter>,
    );
    step('Review');
    expect(screen.getByLabelText('Email')).toHaveValue(account.email);
    expect(screen.getByLabelText('Organization')).toHaveValue('');
    expect(screen.getByLabelText('Phone / WhatsApp')).toHaveValue('');
    expect(fixtures.web).not.toHaveBeenCalled();
  });

  it('ignores a delayed private design response when the owner has signed out', async () => {
    const pending = Promise.withResolvers();
    fixtures.web.mockReturnValueOnce(pending.promise);
    fixtures.user = account;
    const { rerender } = studio('?design=native-18');
    await waitFor(() => expect(fixtures.web).toHaveBeenCalledTimes(1));
    fixtures.user = null;
    rerender(
      <MemoryRouter initialEntries={['/customize/advanced?design=native-18']}>
        <LanguageProvider>
          <AdvancedCustomizePage />
        </LanguageProvider>
      </MemoryRouter>,
    );
    step('Design');
    change('Team name', 'GUEST');
    await act(async () =>
      pending.resolve(
        json({ ok: true, designs: [{ id: 'native-18', design_data: { teamName: 'PRIVATE' } }] }),
      ),
    );
    expect(screen.getByLabelText('Team name', { selector: 'input' })).toHaveValue('GUEST');
    expect(screen.queryByText('Saved design loaded.')).toBeNull();
    expect(button('Secure Share Link')).toBeDisabled();
    expect(fixtures.web).toHaveBeenCalledTimes(1);
  });

  it('keeps local edits and a retryable save button after invalid account data and a failed write', async () => {
    fixtures.user = account;
    fixtures.web
      .mockResolvedValueOnce(json({ ok: true, designs: {} }))
      .mockResolvedValueOnce(json({ ok: false }, 503))
      .mockResolvedValueOnce(json({ ok: true, design: { id: 'native-14', version: 1 } }));
    studio('?design=native-11');
    await screen.findByText('Saved design could not be loaded.');
    step('Design');
    change('Team name', '');
    change('Production notes', 'Keep this trim');
    click('Save Design');
    await screen.findByText('The design could not be saved. Try again.');
    expect(button('Save Design')).toBeEnabled();
    expect(button('Secure Share Link')).toBeDisabled();
    expect(screen.getByLabelText('Production notes')).toHaveValue('Keep this trim');
    click('Save Design');
    await screen.findByText('Design saved securely to your account.');
    expect(request(2)).toMatchObject({
      action: 'save',
      name: 'Team — Full Game Set',
      design: { notes: 'Keep this trim' },
    });
    expect(request(2).id).toBeNull();
    expect(button('Secure Share Link')).toBeEnabled();
    expect(fixtures.web).toHaveBeenCalledTimes(3);
  });

  it('holds sharing while a sparse draft autosaves and preserves a visible link when revocation fails', async () => {
    await openDesign({ id: 'native-24' });
    const pending = Promise.withResolvers();
    const token = 'shv1_' + '2'.repeat(64);
    fixtures.web
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(json({ ok: true, token }))
      .mockResolvedValueOnce(json({ ok: false }, 409));
    vi.useFakeTimers();
    change('Team name', 'SOUTH');
    await act(async () => vi.advanceTimersByTimeAsync(1401));
    expect(request(1)).toMatchObject({
      id: 'native-24',
      version: 1,
      action: 'save',
      design: { teamName: 'SOUTH', roster: [] },
    });
    expect(screen.getByText('Autosaving…')).toBeVisible();
    expect(button('Secure Share Link')).toBeDisabled();
    vi.useRealTimers();
    await act(async () =>
      pending.resolve(json({ ok: true, design: { id: 'native-24', version: 2 } })),
    );
    await screen.findByText('Saved to cloud');
    click('Secure Share Link');
    const link = await screen.findByLabelText('Secure design share link');
    click('Revoke link');
    await screen.findByText('Reload this design and try again.');
    expect(request(3)).toEqual({ action: 'revoke', id: 'native-24', version: 2 });
    expect(link).toHaveValue(window.location.origin + '/design-share/' + token);
    expect(screen.queryByText('Shared link revoked.')).toBeNull();
  });

  it('turns a nullable older draft into editable controls and blocks review until invalid specifications are repaired', async () => {
    vi.stubEnv('VITE_SHABABUNA_3D_PREVIEW', 'true');
    const overrides = {
      productType: null,
      variant: null,
      quantity: null,
      pattern: null,
      neckline: null,
      font: null,
      primary: null,
      secondary: null,
      accent: null,
      teamName: null,
      playerName: null,
      number: null,
      sponsorName: null,
      notes: null,
      roster: [null, { number: '12' }],
    };
    await openDesign({ id: 'native-20', design_data: overrides });
    click('View 3D concept');
    expect(await screen.findByRole('group', { name: 'Concept 3D WebGL stage' })).toHaveTextContent(
      'Full Game Set',
    );
    click('Use flat preview');
    expect(screen.getByLabelText('Team name', { selector: 'input' })).toHaveValue('');
    expect(screen.getByLabelText('Production notes')).toHaveValue('');
    expect(screen.getByLabelText(/Order quantity/)).toHaveValue(null);
    step('Review');
    expect(button('Send Production Review')).toBeDisabled();
    expect(screen.getByText('invalid_color: primary')).toBeVisible();
    expect(screen.getByText('minimum_quantity: Minimum 10')).toBeVisible();
    step('Roster');
    expect(screen.getByLabelText('Player name 1')).toHaveValue('');
    expect(screen.getByLabelText('Player number 2')).toHaveValue('12');
    expect(button('Continue to Review')).toBeDisabled();
    change('Player name 2', 'Jo');
    change('Jersey size 2', 'S');
    expect(button('Continue to Review')).toBeEnabled();
    backFrom('Player names and numbers');
    change(/Order quantity/, '15');
    change('Primary', '#101010');
    change('Secondary', '#eeeeee');
    change('Accent', '#ee0011');
    step('Review');
    expect(screen.getByText('Digital production preflight passed')).toBeVisible();
    expect(button('Send Production Review')).toBeEnabled();
  });

  it('creates a separate quote revision of an approved design and keeps the original identity out of the save', async () => {
    fixtures.artwork = true;
    await openDesign({
      id: 'native-8',
      version: 5,
      status: 'approved',
      design_data: { teamName: '', productType: 'hoodie' },
    });
    expect(screen.getByText('Approved design — locked')).toBeVisible();
    expect(screen.getByLabelText('Team logo')).toBeDisabled();
    fixtures.web
      .mockResolvedValueOnce(json({ ok: true, design: { id: 'native-9' } }))
      .mockResolvedValueOnce(success());
    change('Production notes', 'New cuffs');
    review();
    verify();
    send();
    await screen.findByText('Request Q-77 saved for review.');
    expect(request(1)).toMatchObject({
      action: 'save',
      name: 'School Team — Team Hoodie Revision',
      design: { notes: 'New cuffs' },
    });
    expect(request(1)).not.toHaveProperty('id');
    expect(request(2).payload.designId).toBe('native-9');
    expect(fixtures.web.mock.calls.map(([url]) => url)).toEqual([
      '/api/customer-designs',
      '/api/customer-designs',
      '/api/public-quote-request',
    ]);
  });
});

function imageFile(name, suffix) {
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, suffix]);
  const file = new File([bytes], name, { type: 'image/png' });
  file.arrayBuffer = async () => bytes.buffer;
  return file;
}

function privateImages() {
  fixtures.artwork = true;
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 2400;
      naturalHeight = 1800;
      async decode() {}
    },
  );
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = () => 'blob:preview';
      static revokeObjectURL = vi.fn();
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ({
    drawImage() {},
  }));
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL')
    .mockReturnValueOnce('data:image/webp;base64,Zmlyc3Q=')
    .mockReturnValue('data:image/webp;base64,c2Vjb25k');
}

describe('Artwork in the design and review steps', () => {
  it('keeps a cancelled logo selection, SVG, and oversized photo from creating a logo layer', async () => {
    studio();
    step('Design');
    const label = /Upload team logo/;
    await act(async () => {
      choose(label);
    });
    expect(screen.queryByText(/SVG files are not accepted/)).toBeNull();
    await act(async () => {
      choose(label, new File(['<svg/>'], 'badge.svg', { type: 'image/svg+xml' }));
    });
    expect(screen.getByText(/SVG files are not accepted/)).toBeVisible();
    step('Product');
    click('Gamewear');
    click(/^Min 10\s*Game Jersey$/);
    click('Continue to Design');
    expect(screen.queryByText(/SVG files are not accepted/)).toBeNull();
    await act(async () => {
      choose(label, new File([new Uint8Array(2097153)], 'large.png', { type: 'image/png' }));
    });
    expect(screen.getByText(/Choose a PNG, JPG or WebP logo under 2 MB/)).toBeVisible();
    expect(button('+ Logo')).toBeDisabled();
    expect(canvas().querySelector('image')).toBeNull();
    expect(fixtures.web).not.toHaveBeenCalled();
  });

  it('replaces all placements of a private logo, then prevents undo from restoring a removed file', async () => {
    privateImages();
    studio();
    step('Design');
    choose('Team logo', imageFile('one.png', 1));
    await screen.findByText('one.png');
    await waitFor(() => expect(button('Replace')).toBeEnabled());
    expect(canvas()).toHaveAttribute('data-view', 'front');
    expect(canvas().querySelector('image')).toHaveAttribute(
      'href',
      'data:image/webp;base64,Zmlyc3Q=',
    );
    tab('back');
    expect(canvas()).toHaveAttribute('data-view', 'back');
    expect(canvas().querySelector('image')).toBeNull();
    click('+ Logo');
    change('X', '34');
    click('Replace');
    choose('Team logo', imageFile('two.png', 2));
    await screen.findByText('two.png');
    await waitFor(() => expect(button('Remove')).toBeEnabled());
    expect(canvas()).toHaveAttribute('data-view', 'back');
    expect(screen.queryByText('one.png')).toBeNull();
    expect(canvas().querySelector('image')).toHaveAttribute(
      'href',
      'data:image/webp;base64,c2Vjb25k',
    );
    click('Team logo', within(canvas()));
    expect(screen.getByLabelText('X')).toHaveValue(34);
    tab('front');
    expect(canvas().querySelector('image')).toHaveAttribute(
      'href',
      'data:image/webp;base64,c2Vjb25k',
    );
    click('Remove');
    expect(screen.queryByText('two.png')).toBeNull();
    expect(button('+ Logo')).toBeDisabled();
    expect(canvas().querySelector('image')).toBeNull();
    tab('back');
    expect(canvas().querySelector('image')).toBeNull();
    click('Undo');
    expect(canvas().querySelector('image')).toBeNull();
    expect(button('+ Logo')).toBeDisabled();
    expect(fixtures.web).not.toHaveBeenCalled();
  });

  it('keeps artwork on cancellation, retries the same request once, and submits the original files with validated dimensions', async () => {
    privateImages();
    const requests = [];
    vi.stubGlobal(
      'XMLHttpRequest',
      class {
        upload = {};
        open(method, url) {
          this.method = method;
          this.url = url;
        }
        setRequestHeader() {}
        send(body) {
          this.body = JSON.parse(body);
          requests.push(this);
        }
        abort() {
          this.onabort();
          this.onloadend();
        }
      },
    );
    studio();
    step('Design');
    choose('Team logo', imageFile('badge.png', 3));
    await screen.findByText('badge.png');
    review();
    expect(screen.getByText('badge.png')).toBeVisible();
    choose(
      'Logos, references or size sheets',
      new File(['Size,Count\nM,4'], 'sizes.csv', { type: 'text/csv' }),
    );
    await screen.findByText('sizes.csv');
    verify();
    const form = button('Send Production Review').closest('form');
    await sendWithArtwork();
    await waitFor(() => expect(requests).toHaveLength(1));
    expect(requests[0]).toMatchObject({ method: 'POST', url: '/api/public-quote-request' });
    act(() => requests[0].upload.onprogress({ lengthComputable: true, total: 10, loaded: 4 }));
    expect(screen.getByRole('progressbar', { name: 'Upload progress' })).toHaveValue(40);
    expect(button('Sending…')).toBeDisabled();
    fireEvent.submit(form);
    click('Cancel upload');
    await screen.findByText(/Upload cancelled/);
    expect(requests).toHaveLength(1);
    expect(screen.getByText('badge.png')).toBeVisible();
    expect(screen.getByText('sizes.csv')).toBeVisible();
    await sendWithArtwork();
    await waitFor(() => expect(requests).toHaveLength(2));
    const { body } = requests[1];
    expect(body.idempotencyKey).toBeTruthy();
    expect(body.idempotencyKey).toBe(requests[0].body.idempotencyKey);
    expect(body.artwork.map((file) => file.originalName)).toEqual(['badge.png', 'sizes.csv']);
    expect(atob(body.artwork[1].base64)).toEqual('Size,Count\nM,4');
    expect(body.payload.design).not.toHaveProperty('logoPreview');
    expect(body.payload.productionPreflight.rasterAssets).toEqual([
      expect.objectContaining({
        status: 'passed',
        dimensionSource: 'attached_image',
        pixelWidth: 2400,
        pixelHeight: 1800,
        sourceFileName: 'badge.png',
        sourceSha256: expect.stringMatching(/^[0-9a-f]{64}$/),
      }),
    ]);
    act(() => requests[1].upload.onprogress({ lengthComputable: true, total: 10, loaded: 10 }));
    expect(screen.getByText('Verifying files…')).toBeVisible();
    await act(async () => {
      requests[1].status = 201;
      requests[1].responseText = await success().text();
      requests[1].onload();
      requests[1].onloadend();
    });
    await screen.findByText('Request Q-77 saved for review.');
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(requests).toHaveLength(2);
    expect(fixtures.web).not.toHaveBeenCalled();
  });
});

describe('Legacy artwork and account metadata', () => {
  it('lets an owner place an older preview on another face without manufacturing source metadata', () => {
    const { refresh, latest } = editor();
    const logoPreview = 'data:image/png;base64,YmFkZ2U=';
    refresh({ ...DEFAULT_CUSTOM_DESIGN, logoPreview });
    expect(button('Team logo').querySelector('image')).toHaveAttribute('href', logoPreview);
    tab('back');
    click('+ Logo');
    expect(latest().layers.filter((layer) => layer.type === 'logo')).toMatchObject([
      { content: logoPreview, view: 'front', sourceSha256: '', sourceBytes: 0 },
      { content: logoPreview, view: 'back', sourceSha256: '', sourceBytes: 0 },
    ]);
    expect(button('Team logo').querySelector('image')).toHaveAttribute('href', logoPreview);
  });

  it('uses contact details for an unnamed organization and scopes the quote and roster to the resolved club', async () => {
    const save = vi.fn((table, row) => ({
      data: { ...row, id: table === 'team_rosters' ? 'roster-45' : 'design-45' },
    }));
    const rpc = vi.fn(async () => ({ data: { id: 'club-45' } }));
    fixtures.provider = {
      auth: { getSession: async () => ({ data: { session: null } }) },
      rpc,
      from: (table) => ({
        upsert: (row) => ({ select: () => ({ single: () => save(table, row) }) }),
        update: () => ({ eq: () => ({ select: () => ({ single: async () => ({ data: {} }) }) }) }),
      }),
    };
    fixtures.user = { ...account, user_metadata: { account_type: 'organization' } };
    fixtures.web.mockResolvedValueOnce(success());
    studio();
    step('Design');
    change('Team name', '');
    step('Roster');
    change('Player name 1', 'Ali');
    change('Player number 1', '12');
    change('Jersey size 1', 'L');
    backFrom('Player names and numbers');
    click('Save Design');
    await screen.findByText('Design saved securely to your account.');
    expect(rpc).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledWith(
      'team_rosters',
      expect.objectContaining({ name: 'Team roster', organization_id: null }),
    );
    review();
    verify();
    send();
    await screen.findByText('Request Q-77 saved for review.');
    expect(rpc).toHaveBeenCalledWith('create_or_get_my_organization', {
      p_name: 'School Team',
      p_organization_type: 'club',
      p_country_code: 'LY',
    });
    expect(save).toHaveBeenCalledWith(
      'team_rosters',
      expect.objectContaining({
        name: 'School Team roster',
        organization_id: 'club-45',
        player_count: 1,
        validation_errors: 0,
      }),
    );
    expect(request(0)).toMatchObject({
      organizationId: 'club-45',
      payload: { designId: 'design-45', rosterId: 'roster-45' },
    });
  });

  it('keeps an older color scheme and blank identity editable when the concept preview is enabled', async () => {
    vi.stubEnv('VITE_SHABABUNA_3D_PREVIEW', 'true');
    await openDesign({
      id: 'native-63',
      status: 'draft',
      design_data: {
        primary: '',
        secondary: '',
        accent: '',
        primaryColor: '#758385',
        accentColor: '#331115',
        number: '',
        teamName: '',
        playerName: '',
        pattern: '',
      },
    });
    click('View 3D concept');
    const preview = await screen.findByRole('group', { name: 'Concept 3D WebGL stage' });
    expect(preview).toHaveTextContent('Full Game Set');
    expect(button('Front number')).toHaveTextContent('00');
    change('Team name', 'Raiders');
    change('Number', '37');
    step('Roster');
    expect(preview).not.toBeInTheDocument();
    backFrom('Player names and numbers');
    expect(button('Use flat preview')).toHaveAttribute('aria-pressed', 'true');
    click('Use flat preview');
    expect(button('Team name')).toHaveTextContent('RAIDERS');
    expect(button('Front number')).toHaveTextContent('37');
    step('Review');
    expect(button('Send Production Review')).toBeDisabled();
    expect(screen.getByText('invalid_color: accent')).toBeVisible();
  });
});

describe('Arabic design previews', () => {
  it('keeps localized product labels, blank team defaults, and variant descriptions in the artboard across garment changes', () => {
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    studio();
    click(/التصميم$/, within(screen.getByRole('navigation', { name: 'خطوات التصميم' })));
    const artboard = within(screen.getByLabelText('لوحة التصميم'));
    expect(document.documentElement.dir).toBe('rtl');
    change('النسخة', 'third');
    change('اسم الفريق', '');
    change('النمط', 'gradient');
    for (const [key, label, hasTagline] of [
      ['game-jersey', 'معاينة القميص المخصص', true],
      ['team-pants', 'معاينة بنطال الفريق المخصص', false],
      ['hoodie', 'معاينة ملابس الفريق المخصصة', true],
      ['team-bag', 'معاينة الحقيبة المخصصة', true],
      ['sleeve', 'معاينة الكم المخصص', false],
      ['basketball', 'معاينة كرة السلة المخصصة', true],
      ['hoop-padding', 'معاينة واقي عمود السلة المخصص', true],
    ]) {
      change('المنتج', key);
      const preview = artboard.getByRole('img', { name: label });
      expect(preview).toHaveTextContent('شبابنا');
      if (hasTagline) expect(preview).toHaveTextContent('مختلفون');
      expect(artboard.getByText('الثالث')).toBeVisible();
      const gradient = preview.querySelector('linearGradient');
      expect(gradient).toBeInTheDocument();
      const fills = Array.from(preview.querySelectorAll('[fill]'), (node) =>
        node.getAttribute('fill'),
      );
      expect(fills).toContain('url(#' + gradient.id + ')');
    }
  });

  it('labels both sides of the split shorts in Arabic and preserves a leading zero in both numbers', () => {
    localStorage.setItem(STORAGE_KEYS.language, 'ar');
    studio('?type=game-shorts');
    click(/التصميم$/, within(screen.getByRole('navigation', { name: 'خطوات التصميم' })));
    change('النمط', 'split');
    change('الرقم', '07');
    const preview = screen.getByRole('img', { name: 'معاينة شورت كرة السلة المخصص' });
    expect(preview).toHaveTextContent('أمامي');
    expect(preview).toHaveTextContent('خلفي');
    expect(within(preview).getAllByText('07')).toHaveLength(2);
    expect(preview.querySelectorAll('path[opacity=".33"]')).toHaveLength(2);
  });
});
