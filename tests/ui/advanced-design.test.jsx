import { webcrypto } from 'node:crypto';
import { render, screen, fireEvent, within, act } from '@testing-library/react';
import { expect, it, beforeEach, afterEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { LanguageProvider } from '../../src/context/LanguageContext';
import AdvancedCustomizePage from '../../src/pages/AdvancedCustomizePage';
import ProductionDesignEditor from '../../src/components/custom/ProductionDesignEditor';
import { DEFAULT_CUSTOM_DESIGN } from '../../src/data/customization';
import { createDefaultStudio } from '../../src/services/designStudio';
const api = vi.hoisted(() => ({
  user: null,
  catalog: {},
  capabilities: {},
  supplied: true,
  web: vi.fn(),
  rows: vi.fn(),
  save: vi.fn(),
  update: vi.fn(),
  rpc: vi.fn(),
}));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: api.user }),
}));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({
    getProduct: (slug) => api.catalog[slug],
    capabilities: api.capabilities,
  }),
}));
vi.mock('../../src/services/supabase', () => ({
  getSupabase: async () =>
    api.supplied
      ? {
          auth: { getSession: async () => ({ data: { session: null } }) },
          rpc: api.rpc,
          from: (table) => ({
            select: () => ({
              eq: (column, id) => ({
                limit: () => ({ data: [] }),
                order: () => ({ limit: () => api.rows(table, column, id) }),
              }),
            }),
            upsert: (row) => ({
              select: () => ({ single: () => api.save(table, row) }),
            }),
            update: (row) => ({
              eq: (key, id) => ({
                select: () => ({
                  single: () => api.update(table, key, id, row),
                }),
              }),
            }),
          }),
        }
      : null,
}));
const club = {
  id: 'member',
  email: 'club@example.invalid',
  user_metadata: {
    account_type: 'organization',
    organization_name: 'Club',
    organization_type: 'school',
  },
};
const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
const quote = (overrides = {}) =>
  response({ quote: { id: 'quote', quote_number: 'Q-50' }, ...overrides });
const body = (i = 0) => JSON.parse(api.web.mock.calls[i][1].body);
const stored = {
  id: 'legacy-1',
  version: 3,
  status: 'draft',
  design_data: {
    teamName: 'FALCONS',
    productType: 'game-jersey',
    quantity: 12,
    roster: [{ playerName: 'Nour', number: '12', printName: 'NAS', size: 'M' }],
  },
};
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  api.user = null;
  api.supplied = true;
  api.catalog = {};
  api.capabilities = { inbox: false, artwork: false };
  api.rows.mockResolvedValue({ data: [stored] });
  api.rpc.mockResolvedValue({ data: { id: 'org' } });
  api.update.mockResolvedValue({ data: {} });
  api.save.mockImplementation(async (table, row) => ({
    data: { ...row, id: table === 'team_rosters' ? 'roster' : 'fresh' },
  }));
  api.web.mockImplementation(async () => response({ error: 'unconfigured' }, 503));
  vi.stubGlobal('fetch', api.web);
  vi.stubGlobal('crypto', webcrypto);
  vi.stubGlobal('matchMedia', (q) => ({
    media: q,
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});
const page = (query = '') =>
  render(
    <MemoryRouter initialEntries={['/customize/advanced' + query]}>
      <LanguageProvider>
        <AdvancedCustomizePage />
      </LanguageProvider>
    </MemoryRouter>,
  );
const button = (name, root = screen) => root.getByRole('button', { name });
const click = (label, root) => fireEvent.click(button(label, root));
const step = (name) =>
  click(new RegExp(name + '$'), within(screen.getByRole('navigation', { name: 'Design steps' })));
const change = (el, value) => fireEvent.change(el, { target: { value } });
const set = (name, value) =>
  change(screen.getByLabelText(name, { selector: 'input,select,textarea' }), value);
function contact() {
  set('Name', 'Salma');
  set('Organization', 'North Club');
  set('Email', 'salma@example.invalid');
  set('Phone / WhatsApp', '+218900000000');
}
const send = () => click('Send Production Review');
it('routes a catalog jersey into the correct editor and passes the same product to Center Vision', async () => {
  api.catalog = { top: { productType: 'jersey' } };
  api.web.mockResolvedValueOnce(quote({ provider: 'center_vision' }));
  page('?product=top');
  step('Design');
  expect(screen.getByLabelText('Product')).toHaveValue('game-jersey');
  set('Team name', 'FALCONS');
  step('Review');
  contact();
  send();
  expect(await screen.findByText('Request Q-50 saved for review.')).toBeVisible();
  expect(body().payload).toMatchObject({
    productGroup: 'game-jersey',
    design: { teamName: 'FALCONS' },
    organization: 'North Club',
    customerEmail: 'salma@example.invalid',
  });
  expect(api.web).toHaveBeenCalledTimes(1);
});
it('restores legacy roster field names and saves a validated roster separately from the design', async () => {
  api.user = club;
  page('?design=legacy-1');
  await screen.findByText('Saved design loaded.');
  step('Roster');
  expect(screen.getByDisplayValue('NAS')).toBeVisible();
  expect(screen.getByDisplayValue('Nour')).toBeVisible();
  step('Design');
  click('Save Design');
  await screen.findByText('Design saved securely to your account.');
  expect(api.save).toHaveBeenCalledWith(
    'team_rosters',
    expect.objectContaining({
      player_count: 1,
      validation_errors: 0,
      organization_id: 'org',
    }),
  );
});

it.each([
  ['Basketball', 'basketball', 6],
  ['Game Shorts', 'game-shorts', 10],
  ['Warmup Pant', 'team-pants', 10],
  ['Team Hoodie', 'hoodie', 10],
  ['Tracksuit', 'tracksuit', 10],
  ['Club Bag', 'team-bag', 10],
  ['Arm sleeve', 'sleeve', 10],
  ['Shooting Shirt', 'shooting-shirt', 10],
  ['Practice Set', 'practice-set', 10],
  ['Hoop Padding', 'hoop-padding', 1],
  ['Bespoke', 'game-set', 10],
])(
  'maps the catalog description %s to its customizable family and production minimum',
  (subcategory, expected, minimum) => {
    api.catalog = { item: { subcategory } };
    page('?product=item');
    step('Design');
    expect(screen.getByLabelText('Product')).toHaveValue(expected);
    expect(screen.getByLabelText(/Order quantity/)).toHaveValue(minimum);
    expect(screen.getByLabelText(/Order quantity/)).toHaveAttribute('min', String(minimum));
  },
);
it('applies an explicit product override and keeps quantity high enough after changing the garment', () => {
  api.catalog = { item: { productType: 'Hoodie' } };
  page('?product=item&type=hoop-padding');
  step('Design');
  expect(screen.getByLabelText('Product')).toHaveValue('hoop-padding');
  set('Product', 'game-set');
  expect(screen.getByLabelText(/Order quantity/)).toHaveValue(10);
  set(/Order quantity/, '24');
  set('Product', 'team-bag');
  expect(screen.getByLabelText(/Order quantity/)).toHaveValue(24);
});
it('keeps the draft available after a guest save attempt', async () => {
  page('?design=unavailable');
  step('Design');
  set('Team name', 'VISITOR');
  click('Save Design');
  expect(screen.getByText(/Sign in to save designs/)).toBeVisible();
  expect(button('Secure Share Link')).toBeDisabled();
  expect(screen.getByRole('textbox', { name: 'Team name' })).toHaveValue('VISITOR');
  expect(api.rows).not.toHaveBeenCalled();
  expect(api.save).not.toHaveBeenCalled();
});
it('does not open an unrelated design when the requested design cannot be found', async () => {
  api.user = club;
  page('?design=missing');
  await screen.findByText('Saved design was not found.');
  step('Design');
  expect(screen.queryByDisplayValue('FALCONS')).toBeNull();
  expect(button('Secure Share Link')).toBeDisabled();
});
it('keeps proof originals locked and saves changes under a separate identity', async () => {
  api.user = club;
  api.rows.mockResolvedValueOnce({
    data: [{ ...stored, status: 'proof_ready' }],
  });
  page('?design=legacy-1');
  await screen.findByText(/Proof awaiting response/);
  expect(button('Undo')).toBeDisabled();
  expect(screen.queryByText('+ Text')).toBeNull();
  set('Team name', 'NEW TEAM');
  click('Save Design');
  await screen.findByText(/Design saved securely/);
  expect(api.save).toHaveBeenCalledWith(
    'custom_designs',
    expect.objectContaining({
      id: expect.not.stringMatching(/legacy-1/),
      name: expect.stringMatching(/Working Copy/),
      status: 'draft',
      design_data: expect.objectContaining({ teamName: 'NEW TEAM' }),
    }),
  );
});
it('debounces legacy artwork edits and recovers after autosave fails', async () => {
  api.user = club;
  api.update.mockResolvedValueOnce({ error: new Error('offline') });
  page('?design=legacy-1');
  await screen.findByText('Saved design loaded.');
  vi.useFakeTimers();
  set('Team name', 'TEST');
  set('Team name', 'TEAM ONE');
  await act(async () => vi.advanceTimersByTimeAsync(1390));
  expect(api.update).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(25));
  expect(api.update).toHaveBeenCalledTimes(1);
  expect(screen.getByText('Autosave unavailable')).toBeVisible();
  set('Team name', 'TEAM TWO');
  await act(async () => vi.advanceTimersByTimeAsync(1410));
  expect(screen.getByText('Saved to cloud')).toBeVisible();
  expect(api.update).toHaveBeenLastCalledWith(
    'custom_designs',
    'id',
    'legacy-1',
    expect.objectContaining({
      preview_data: expect.objectContaining({ teamName: 'TEAM TWO' }),
      design_data: expect.objectContaining({
        teamName: 'TEAM TWO',
        logoPreview: undefined,
      }),
    }),
  );
});
it('creates a comment-only expiring link and handles a refusal without claiming success', async () => {
  api.user = club;
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', Object.create(navigator, { clipboard: { value: { writeText } } }));
  api.rpc
    .mockResolvedValueOnce({ error: new Error('denied') })
    .mockResolvedValueOnce({ data: { token: 'sample/link' } });
  page('?design=legacy-1');
  await screen.findByText('Saved design loaded.');
  click('Secure Share Link');
  await screen.findByText(/Save the design and sign in/);
  expect(screen.queryByLabelText('Secure design share link')).toBeNull();
  click('Secure Share Link');
  await screen.findByText(/Secure design link copied/);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(
    window.location.origin + '/design-share/sample%2Flink',
  );
  expect(api.rpc).toHaveBeenLastCalledWith('create_design_share_link', {
    p_design_id: 'legacy-1',
    p_permissions: 'comment',
    p_hours: 168,
  });
  expect(screen.getByLabelText('Secure design share link')).toHaveValue(
    window.location.origin + '/design-share/sample%2Flink',
  );
});
it('exports a spreadsheet-compatible blank roster template and releases its temporary URL', async () => {
  const create = vi.fn(() => 'blob:template'),
    release = vi.fn();
  class BrowserURL extends URL {
    static createObjectURL = create;
    static revokeObjectURL = release;
  }
  vi.stubGlobal('URL', BrowserURL);
  let download;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
    download = { name: this.download, href: this.href };
  });
  page();
  step('Roster');
  click('Template');
  expect(download).toEqual({
    name: 'shababuna-roster-template.csv',
    href: 'blob:template',
  });
  const file = create.mock.calls[0][0];
  expect(file.type).toContain('text/csv');
  expect(file.size).toBeGreaterThan(10);
  expect(release).toHaveBeenCalledWith('blob:template');
  expect(document.querySelector('a[download]')).toBeNull();
});
it('submits a validated roster once and associates its saved record with the organization quote', async () => {
  api.user = club;
  api.web.mockResolvedValueOnce(quote({ provider: 'center_vision', quarantined: 1 }));
  page('?type=game-set');
  step('Roster');
  set('Player name 1', 'Nour');
  set('Print name 1', 'Nas');
  set('Player number 1', '12');
  set('Jersey size 1', 'M');
  set('Shorts size 1', 'S');
  step('Review');
  contact();
  set('Needed by', '2031-11-08');
  set('Final notes', 'Confirm trim');
  click('Country');
  set('Search countries', 'TN');
  fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
  send();
  await screen.findByText(/Files awaiting security review: 1/);
  expect(api.rpc).toHaveBeenCalledWith('create_or_get_my_organization', {
    p_name: 'Club',
    p_organization_type: 'school',
    p_country_code: 'TN',
  });
  expect(body()).toMatchObject({
    organizationId: 'org',
    payload: {
      designId: 'fresh',
      rosterId: 'roster',
      country: 'TN',
      deadline: '2031-11-08',
      notes: 'Confirm trim',
      roster: [
        expect.objectContaining({
          number: '12',
          name: 'Nour',
          jerseyName: 'NAS',
          shortsSize: 'S',
          jerseySize: 'M',
        }),
      ],
    },
  });
  expect(api.web).toHaveBeenCalledTimes(1);
});
it('rejects a below-minimum quantity even on direct form submission and guides the buyer back', () => {
  page('?type=game-jersey');
  step('Design');
  set(/Order quantity/, '2');
  step('Review');
  contact();
  expect(button('Send Production Review')).toBeDisabled();
  fireEvent.submit(button('Send Production Review').closest('form'));
  expect(screen.getByText('Minimum order is 10.')).toBeVisible();
  expect(api.web).not.toHaveBeenCalled();
});
it('prevents incomplete contact data and preserves a request through proof and quote navigation', () => {
  page();
  step('Review');
  fireEvent.submit(button('Send Production Review').closest('form'));
  expect(screen.getByText(/Enter your name, organization/)).toBeVisible();
  expect(api.web).not.toHaveBeenCalled();
  contact();
  fireEvent.click(
    screen
      .getAllByRole('button', { name: 'Back' })
      .find((button) => !button.hasAttribute('aria-pressed')),
  );
  expect(screen.getByText('Template')).toBeVisible();
  step('Review');
  click('Continue to Proof');
  click('Continue to Quote');
  fireEvent.click(
    screen
      .getAllByRole('button', { name: 'Back' })
      .find((button) => !button.hasAttribute('aria-pressed')),
  );
  expect(screen.getByText('Proof before production')).toBeVisible();
  click('Continue to Quote');
  click('Open Review & submit');
  expect(screen.getByLabelText('Organization')).toHaveValue('North Club');
});
it('blocks duplicate roster numbers and returns to the roster instead of sending artwork', () => {
  page('?type=game-set');
  step('Roster');
  click(/Add Player/);
  for (const i of [1, 2]) {
    set('Player name ' + i, 'Player ' + i);
    set('Player number ' + i, '14');
    set('Jersey size ' + i, 'S');
  }
  step('Review');
  contact();
  expect(button('Send Production Review')).toBeDisabled();
  fireEvent.submit(button('Send Production Review').closest('form'));
  expect(screen.getByText(/Fix the roster errors/)).toBeVisible();
  expect(screen.getByText('Template')).toBeVisible();
  expect(api.web).not.toHaveBeenCalled();
});
it('rejects a blocked artwork preflight even when the form is submitted without its button', () => {
  page();
  step('Design');
  set('Primary', '#ff0000');
  set('Team name', 'FALCONS');
  set('Content', '');
  step('Review');
  contact();
  expect(button('Send Production Review')).toBeDisabled();
  fireEvent.submit(button('Send Production Review').closest('form'));
  expect(screen.getByText(/Production preflight found/)).toBeVisible();
  expect(api.web).not.toHaveBeenCalled();
});
it('sends an email fallback without retrying the public quote', async () => {
  api.web.mockResolvedValueOnce(quote({ persisted: false }));
  page();
  step('Review');
  contact();
  send();
  expect(await screen.findByText(/was delivered by email/)).toBeVisible();
  expect(api.web).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Retry email notification')).toBeNull();
});
it('retries only the saved notification, keeping its original content and quote identity', async () => {
  api.web
    .mockResolvedValueOnce(quote())
    .mockResolvedValueOnce(response({ ok: false }, 503))
    .mockResolvedValueOnce(response({ ok: false }, 503))
    .mockResolvedValueOnce(response({ ok: true }));
  page();
  step('Review');
  contact();
  send();
  await screen.findByText(/Email delivery is queued for retry/);
  set('Organization', 'Replacement');
  click('Retry email notification');
  await screen.findByText(/remains saved/);
  click('Retry email notification');
  await screen.findByText('Email delivery confirmed for Q-50.');
  expect(screen.queryByText('Retry email notification')).toBeNull();
  expect(api.web.mock.calls.map(([url]) => url)).toEqual([
    '/api/public-quote-request',
    '/api/formspree-files',
    '/api/formspree-files',
    '/api/formspree-files',
  ]);
  expect(body(3)).toMatchObject({
    organization: 'North Club',
    quoteId: 'quote',
    quoteNumber: 'Q-50',
  });
  expect(body(3)).toEqual(body(1));
});
it('confirms delivery only after separate quote and notification successes', async () => {
  api.web.mockResolvedValueOnce(quote()).mockResolvedValueOnce(response({ ok: true }));
  page();
  step('Review');
  contact();
  send();
  expect(await screen.findByText('Request Q-50 was saved and delivered for review.')).toBeVisible();
  expect(body(1).files).toEqual([]);
  expect(api.web).toHaveBeenCalledTimes(2);
});

function editor(design = {}, options = {}) {
  const change = vi.fn(),
    point = vi.fn();
  const full = { ...DEFAULT_CUSTOM_DESIGN, ...design };
  const props = {
    design: full,
    value: createDefaultStudio(full),
    onChange: change,
    onCanvasPoint: point,
    ...options,
  };
  const wrap = (next) => (
    <LanguageProvider>
      <ProductionDesignEditor {...next} />
    </LanguageProvider>
  );
  const result = render(wrap(props));
  return {
    ...result,
    point,
    change,
    latest: () => change.mock.lastCall[0],
    refresh: (patch) => result.rerender(wrap({ ...props, ...patch })),
  };
}
function drag(node) {
  vi.stubGlobal('PointerEvent', MouseEvent);
  node.ownerSVGElement.getBoundingClientRect = () => ({
    width: 600,
    height: 720,
    left: 0,
    top: 0,
  });
  fireEvent.pointerDown(node, { clientX: 60, clientY: 72 });
  fireEvent.pointerMove(node, { clientX: 120, clientY: 144 });
  fireEvent.pointerUp(node);
}
it('prevents read-only proof layers from moving when dragged', () => {
  const { latest } = editor({}, { readOnly: true });
  const original = latest().layers.find((layer) => layer.label === 'Team name');
  const node = button('Team name');
  drag(node);
  const after = latest().layers.find((layer) => layer.id === original.id);
  expect([after.x, after.y]).toEqual([original.x, original.y]);
});

it('moves unlocked artwork by normalized canvas distance, respects locked layers and supports undo', () => {
  const { latest } = editor();
  const node = button('Team name');
  const position = () => {
    const layer = latest().layers.find((l) => l.label === 'Team name');
    return [layer.x, layer.y];
  };
  const [x, y] = position();
  drag(node);
  expect(position()).toEqual([x + 10, y + 10]);
  click('Undo');
  expect(position()).toEqual([x, y]);
  click('Redo');
  expect(position()).toEqual([x + 10, y + 10]);
  click('Lock');
  drag(node);
  expect(position()).toEqual([x + 10, y + 10]);
  expect(screen.getByLabelText('Content')).toBeDisabled();
  click('Unlock');
  expect(screen.getByLabelText('Content')).toBeEnabled();
});
it('synchronizes a newly supplied team logo and makes additional logo placements undoable', () => {
  const { refresh, latest } = editor();
  expect(button('+ Logo')).toBeDisabled();
  const logo = {
    ...DEFAULT_CUSTOM_DESIGN,
    logoPreview: 'data:image/png;base64,aGVsbG8=',
    logoMetadata: {
      sourceFileName: 'crest.png',
      pixelWidth: 1200,
      pixelHeight: 1200,
    },
  };
  refresh({ design: logo });
  const logos = () => latest().layers.filter((l) => l.type === 'logo');
  expect(logos()).toHaveLength(1);
  expect(logos()[0]).toMatchObject({
    content: logo.logoPreview,
    sourceFileName: 'crest.png',
  });
  click('+ Logo');
  expect(logos()).toHaveLength(2);
  expect(logos()[1].id).not.toBe(logos()[0].id);
  expect(screen.getByText('Uploaded artwork')).toBeVisible();
  click('Undo');
  expect(logos()).toHaveLength(1);
});
it('pins keyboard and pointer comments to their active face without changing a layer on click', () => {
  const { point, latest } = editor();
  const canvas = screen.getByRole('application');
  canvas.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 600,
    height: 720,
  });
  const layer = button('Team name');
  fireEvent.click(layer);
  expect(point).not.toHaveBeenCalled();
  fireEvent.keyDown(canvas, { key: 'Enter' });
  expect(point).toHaveBeenCalledWith({ view: 'front', x: 50, y: 50 });
  fireEvent.click(screen.getByRole('tab', { name: 'side' }));
  fireEvent.click(canvas, { clientX: 420, clientY: 180 });
  expect(point).toHaveBeenLastCalledWith({ view: 'side', x: 70, y: 25 });
  change(screen.getByPlaceholderText(/Select a point/), 'Check trim');
  click('Pin Comment');
  expect(latest().comments).toContainEqual(
    expect.objectContaining({
      text: 'Check trim',
      view: 'side',
      x: 70,
      y: 25,
      resolved: false,
    }),
  );
  click('✓');
  expect(latest().comments[0].resolved).toBe(true);
});
it('preserves shared review permissions while letting the reviewer inspect other views', () => {
  const { latest } = editor(
    { productType: 'hoop-padding', pattern: 'gradient' },
    { readOnly: true },
  );
  expect(screen.getByLabelText('Safe area')).toBeDisabled();
  expect(screen.queryByText('+ Text')).toBeNull();
  expect(button('Undo')).toBeDisabled();
  fireEvent.click(screen.getByRole('tab', { name: 'side' }));
  expect(latest().activeView).toEqual('side');
  fireEvent.click(screen.getByRole('tab', { name: 'back' }));
  expect(latest().activeView).toEqual('back');
  expect(screen.queryByText('Pin Comment')).toBeNull();
});
it('keeps private roster names and drafts scoped to their owner on an account change', async () => {
  api.user = club;
  const { rerender } = page('?design=legacy-1');
  await screen.findByText('Saved design loaded.');
  step('Roster');
  expect(screen.getByDisplayValue('Nour')).toBeVisible();
  api.user = null;
  rerender(
    <MemoryRouter initialEntries={['/customize/advanced?design=legacy-1']}>
      <LanguageProvider>
        <AdvancedCustomizePage />
      </LanguageProvider>
    </MemoryRouter>,
  );
  step('Roster');
  expect(screen.queryByDisplayValue('Nour')).toBeNull();
  expect(screen.getByLabelText('Player name 1')).toHaveValue('');
  expect(api.update).not.toHaveBeenCalled();
});
it('links native sharing to the newest successful autosave, then removes the URL on revocation', async () => {
  api.user = club;
  api.supplied = false;
  const token = 'shv1_' + 'b'.repeat(64);
  api.web
    .mockResolvedValueOnce(response({ ok: true, designs: [{ ...stored, id: 'native-1' }] }))
    .mockResolvedValueOnce(response({ ok: true, design: { id: 'native-1', version: 4 } }))
    .mockResolvedValueOnce(response({ ok: true, token }))
    .mockResolvedValueOnce(response({ ok: true }));
  page('?design=native-1');
  await screen.findByText('Saved design loaded.');
  vi.useFakeTimers();
  set('Team name', 'LATEST');
  expect(button('Secure Share Link')).toBeDisabled();
  await act(async () => vi.advanceTimersByTimeAsync(1450));
  expect(screen.getByText('Saved to cloud')).toBeVisible();
  expect(body(1)).toMatchObject({
    id: 'native-1',
    version: 3,
    action: 'save',
    design: { teamName: 'LATEST' },
  });
  vi.useRealTimers();
  click('Secure Share Link');
  await screen.findByLabelText('Secure design share link');
  expect(body(2)).toMatchObject({
    id: 'native-1',
    action: 'share',
    version: 4,
  });
  click('Revoke link');
  await screen.findByText('Shared link revoked.');
  expect(screen.queryByLabelText('Secure design share link')).toBeNull();
  expect(body(3)).toMatchObject({
    id: 'native-1',
    action: 'revoke',
    version: 4,
  });
});
it('keeps native sharing disabled if the latest version could not be saved', async () => {
  api.user = club;
  api.supplied = false;
  api.web
    .mockResolvedValueOnce(response({ ok: true, designs: [{ ...stored, id: 'native-1' }] }))
    .mockResolvedValueOnce(response({ ok: false, error: 'stale' }, 409));
  page('?design=native-1');
  await screen.findByText('Saved design loaded.');
  vi.useFakeTimers();
  set('Team name', 'RETRY');
  await act(async () => vi.advanceTimersByTimeAsync(1450));
  expect(screen.getByText('Autosave unavailable')).toBeVisible();
  expect(button('Secure Share Link')).toBeDisabled();
  expect(api.web).toHaveBeenCalledTimes(2);
});
function logoUpload() {
  class BrowserImage {
    naturalWidth = 2200;
    naturalHeight = 2200;
    set src(_value) {
      queueMicrotask(() => this.onload());
    }
  }
  vi.stubGlobal('Image', BrowserImage);
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const logo = new File([bytes], 'badge.png', { type: 'image/png' });
  logo.arrayBuffer = async () => bytes.buffer;
  fireEvent.change(screen.getByLabelText(/Upload team logo/), {
    target: { files: [logo] },
  });
}
it.each(['read', 'decode', 'abort', 'digest'])(
  'preserves the previous badge and permits retry after a %s failure',
  async (stage) => {
    page();
    step('Design');
    logoUpload();
    await screen.findByText('badge.png');
    const input = screen.getByLabelText(/Upload team logo/);
    const originalReader = globalThis.FileReader;
    const candidate = new File(['partial'], 'broken.png', { type: 'image/png' });
    candidate.arrayBuffer = async () => {
      throw new Error('simulated read error');
    };
    if (stage === 'read' || stage === 'abort') {
      vi.stubGlobal(
        'FileReader',
        class {
          readAsDataURL() {
            queueMicrotask(() => (stage === 'abort' ? this.onabort?.() : this.onerror()));
          }
        },
      );
    }
    if (stage === 'decode') {
      vi.stubGlobal(
        'Image',
        class {
          set src(_value) {
            queueMicrotask(() => this.onerror());
          }
        },
      );
    }
    fireEvent.change(input, { target: { files: [candidate] } });
    expect(input).toBeDisabled();
    expect(await screen.findByText('This file is not a valid image.')).toBeVisible();
    expect(input).toBeEnabled();
    expect(screen.getByText('badge.png')).toBeVisible();
    expect(screen.queryByText('broken.png')).toBeNull();
    vi.stubGlobal('FileReader', originalReader);
    logoUpload();
    await vi.waitFor(() => expect(input).toBeEnabled());
    expect(screen.queryByText('This file is not a valid image.')).toBeNull();
    expect(api.web).not.toHaveBeenCalled();
  },
);
it('prevents a locally previewed badge from being silently discarded when uploads are disabled', async () => {
  api.capabilities = { inbox: true, artwork: false };
  page();
  step('Design');
  logoUpload();
  await screen.findByText('badge.png');
  step('Review');
  contact();
  send();
  expect(screen.getByText(/Upload is temporarily unavailable/)).toBeVisible();
  expect(api.web).not.toHaveBeenCalled();
  click(/Remove logo/);
  expect(screen.queryByText(/badge.png/)).toBeNull();
});
it('counts the team logo toward the attachment limit, supports removing one file and reports missing uploads', async () => {
  api.web.mockResolvedValueOnce(quote({ provider: 'center_vision', artworkSaved: false }));
  page();
  step('Design');
  logoUpload();
  await screen.findByText('badge.png');
  step('Review');
  contact();
  const files = Array.from(
    { length: 5 },
    (_, i) => new File(['Item,Size'], 'sizes' + i + '.csv', { type: 'text/csv' }),
  );
  fireEvent.change(screen.getByLabelText(/Additional logos/), {
    target: { files },
  });
  send();
  expect(screen.getByText(/Choose up to five files/)).toBeVisible();
  expect(api.web).not.toHaveBeenCalled();
  click('Remove sizes2.csv');
  send();
  await screen.findByText(/Files were not uploaded/);
  expect(body().artwork).toEqual([]);
  expect(body().payload.design.logoPreview).toBeUndefined();
});

it('keeps an existing native draft after a rejected quote and reports the distinct unsaved state for guests', async () => {
  api.user = club;
  api.supplied = false;
  api.web
    .mockResolvedValueOnce(response({ ok: true, design: { id: 'native-9', version: 1 } }))
    .mockResolvedValueOnce(response({ ok: false }, 503));
  const native = page();
  step('Review');
  contact();
  send();
  expect(await screen.findByText(/design is saved, but no quote/)).toBeVisible();
  expect(body(1).payload.designId).toBe('native-9');
  native.unmount();
  api.user = null;
  page();
  step('Review');
  contact();
  send();
  expect(await screen.findByText(/No production quote was created/)).toBeVisible();
  expect(body(2).payload.designId).toBeNull();
});
it('keeps invalid roster files out of the editor and supports fixing a valid import', async () => {
  page('?type=game-set');
  step('Roster');
  const load = (file) =>
    fireEvent.change(screen.getByLabelText('Import CSV/XLSX'), {
      target: { files: [file] },
    });
  load(new File(['anything'], 'bad.doc'));
  expect(await screen.findByText('Choose a valid CSV or XLSX roster file.')).toBeVisible();
  const csv = new File([], 'club.csv', { type: 'text/csv' });
  csv.text = async () =>
    'Player Name,Jersey Name,Number,Jersey Size,Shorts Size\nAhmed,AHM,14,S,S\nMona,MON,14,M,L';
  load(csv);
  await screen.findByText(/2 players imported/);
  expect(screen.getByLabelText('Print name 2')).toHaveValue('MON');
  set('Player number 2', '16');
  expect(screen.getByText(/2 players.*Validated/)).toBeVisible();
  click('Remove player 1');
  expect(screen.getByLabelText('Player name 1')).toHaveValue('Mona');
  expect(screen.queryByLabelText('Player name 2')).toBeNull();
});
it('moves from the model to a custom jersey and sends the edited production specification', async () => {
  api.web.mockResolvedValueOnce(quote({ provider: 'center_vision' }));
  page('?type=game-jersey');
  step('Model');
  click('Continue to Design');
  set('Version', 'away');
  set('Pattern', 'geometric');
  set('Neckline', 'crew');
  set('Number font', 'modern');
  set('Primary', '#123456');
  set('Secondary', '#ffffff');
  set('Accent', '#456789');
  set('Player name', 'nour');
  set('Number', 'x458');
  set('Sponsor', 'club');
  set('Production notes', 'Flat seam');
  click('Continue to Roster');
  click('Continue to Review');
  contact();
  send();
  await screen.findByText('Request Q-50 saved for review.');
  expect(body().payload.design).toMatchObject({
    variant: 'away',
    pattern: 'geometric',
    neckline: 'crew',
    primary: '#123456',
    accent: '#456789',
    font: 'modern',
    playerName: 'NOUR',
    number: '45',
    sponsorName: 'CLUB',
    notes: 'Flat seam',
  });
});
it('allows a production designer to position and duplicate text without changing the source layer', () => {
  const { latest } = editor();
  const original = latest().layers.find((layer) => layer.label === 'Team name');
  click('+ Text');
  set('Content', 'CAPTAIN');
  set('X', '70');
  set('Y', '30');
  set(/^Size /, '31');
  set(/^Rotation /, '-45');
  set('Color', '#123456');
  const text = latest().layers.find((layer) => layer.content === 'CAPTAIN');
  expect(text).toMatchObject({
    color: '#123456',
    x: 70,
    y: 30,
    width: 31,
    rotation: -45,
  });
  click('Duplicate');
  expect(latest().layers.filter((layer) => layer.content === 'CAPTAIN')).toHaveLength(2);
  click('Delete');
  expect(latest().layers.filter((layer) => layer.content === 'CAPTAIN')).toHaveLength(1);
  fireEvent.keyDown(button('Team name'), { key: ' ' });
  expect(screen.getByLabelText('Content')).toHaveValue(original.content);
  expect(latest().layers.find((l) => l.id === original.id)).toEqual(original);
});
