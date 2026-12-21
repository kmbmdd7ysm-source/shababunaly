import { webcrypto } from 'node:crypto';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LanguageProvider } from '../../src/context/LanguageContext';
import SpecialRequestPage from '../../src/pages/SpecialRequestPage';
import CustomizePage from '../../src/pages/CustomizePage';
import { uploadCustomDesignAsset, validateCustomLogo } from '../../src/services/customDesignAssets';
import {
  CUSTOM_PRODUCT_TYPES,
  getCustomProductType,
  normalizeRoster,
  parseRosterCsv,
} from '../../src/data/customization';
import {
  addDesignLayer,
  autosaveDesignStudio,
  buildProductionMetadata,
  createDefaultStudio,
  createHistory,
  createSecureDesignShare,
  normalizeStudio,
  pushHistory,
  redoHistory,
  undoHistory,
} from '../../src/services/designStudio';
import {
  buildColorSpecifications,
  buildColorSpecificationsCsv,
  readRasterDimensions,
  runProductionPreflight,
} from '../../src/services/productionPreflight';
import {
  buildDesignViewSvg,
  buildProductionPackage,
  createStoreZip,
} from '../../src/utils/designExports';
import {
  columnIndex,
  decodeXml,
  parseRosterXlsxBuffer,
  parseSharedStrings,
  parseWorksheet,
  unzipEntries,
} from '../../src/utils/rosterSpreadsheet';
import { downloadDesignDocuments, tablePages } from '../../src/utils/simplePdf';

const boundary = vi.hoisted(() => ({
  client: null,
  capabilities: {},
  fetch: vi.fn(),
}));
vi.mock('../../src/services/supabase', () => ({ getSupabase: async () => boundary.client }));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: null, session: null }),
}));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ capabilities: boundary.capabilities, getProduct: () => null }),
}));

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const photo = (name = 'team.png') =>
  new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], name, { type: 'image/png' });
const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
const key = 'db177684-b97f-4078-b8f9-ec581120565d';
const upload = (file = photo(), idempotencyKey = key) =>
  uploadCustomDesignAsset({ file, idempotencyKey });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  boundary.client = null;
  boundary.capabilities = { inbox: true, artwork: true };
  boundary.fetch.mockReset().mockResolvedValue(response({ error: 'unavailable' }, 503));
  vi.stubGlobal('fetch', boundary.fetch);
  vi.stubGlobal('crypto', webcrypto);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  localStorage.clear();
});

describe('Custom logo intake', () => {
  it.each([
    ['empty.png', 'image/png', 0, 'invalid_logo_size'],
    ['oversize.png', 'image/png', 2097153, 'invalid_logo_size'],
    ['logo.svg', 'image/svg+xml', 1, 'unsupported_logo_type'],
    ['photo.png', 'image/jpeg', 1, 'logo_extension_mismatch'],
    ['photo.jpg', 'image/webp', 1, 'logo_extension_mismatch'],
    ['', 'image/png', 1, 'logo_extension_mismatch'],
  ])('rejects %s before sending file data', async (name, type, size, reason) => {
    await expect(upload(new File([new Uint8Array(size)], name, { type }))).rejects.toThrow(reason);
    expect(boundary.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ['crest.JPEG', 'image/jpeg'],
    ['mark.jpg', 'image/jpeg'],
    ['team.WeBp', 'image/webp'],
  ])('accepts the documented 2 MiB limit for %s', (name, type) => {
    expect(() =>
      validateCustomLogo(new File([new Uint8Array(2097152)], name, { type })),
    ).not.toThrow();
  });

  it('stops before reading bytes for a missing operation key and reports a device read failure separately', async () => {
    const read = vi
      .spyOn(FileReader.prototype, 'readAsDataURL')
      .mockImplementationOnce(function () {
        this.dispatchEvent(new ProgressEvent('error'));
      });
    await expect(upload(photo(), '')).rejects.toThrow('invalid_idempotency_key');
    expect(read).not.toHaveBeenCalled();
    await expect(upload()).rejects.toThrow('logo_file_read_failed');
    expect(read).toHaveBeenCalledTimes(1);
    expect(boundary.fetch).not.toHaveBeenCalled();
  });

  it('sends one same-origin guest logo without an authorization header and defaults to quarantine', async () => {
    boundary.fetch.mockResolvedValueOnce(response({ asset: { id: 'queued' } }));
    await expect(upload()).resolves.toEqual({
      id: 'queued',
      name: 'team.png',
      scanStatus: 'quarantined',
    });
    expect(boundary.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = boundary.fetch.mock.calls[0];
    expect(url).toBe('/api/custom-design-asset');
    expect(init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(init.headers).not.toHaveProperty('Authorization');
    expect(JSON.parse(init.body)).toEqual({
      idempotencyKey: key,
      files: [{ base64: png, name: 'team.png', mime: 'image/png', role: 'additional_file' }],
    });
  });

  it('keeps a signed-out session anonymous and refuses a missing asset, server rejection or unreadable response', async () => {
    boundary.client = { auth: { getSession: async () => ({ data: { session: null } }) } };
    boundary.fetch
      .mockResolvedValueOnce(response({ asset: { scan_status: 'clean' } }))
      .mockResolvedValueOnce(response({ error: 'upload_closed' }, 403))
      .mockResolvedValueOnce(new Response('offline', { status: 502 }));
    await expect(upload()).rejects.toThrow('custom_logo_upload_failed');
    await expect(upload()).rejects.toThrow('upload_closed');
    await expect(upload()).rejects.toThrow('custom_logo_upload_failed');
    for (const [, init] of boundary.fetch.mock.calls) {
      expect(init.headers).not.toHaveProperty('Authorization');
    }
  });
});

function openPage(Page) {
  vi.stubGlobal('matchMedia', (media) => ({
    media,
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  return render(
    <MemoryRouter>
      <LanguageProvider>
        <Page />
      </LanguageProvider>
    </MemoryRouter>,
  );
}
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const fill = (label, value) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const drop = (label, file) => fireEvent.drop(button(label), { dataTransfer: { files: [file] } });
const consent = () => fireEvent.click(screen.getByRole('checkbox'));
function guestRequest() {
  openPage(SpecialRequestPage);
  fill('Customer name', 'Test Customer');
  fill('Email', 'guest@example.invalid');
  consent();
}
function privateTransfer() {
  const sent = [];
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} });
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 1;
      naturalHeight = 1;
      async decode() {}
    },
  );
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL() {
        return 'blob:fixture';
      }
      static revokeObjectURL() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
    'data:image/png;base64,' + png,
  );
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      upload = {};
      headers = {};
      open(method, path) {
        this.method = method;
        this.path = path;
      }
      setRequestHeader(key, value) {
        this.headers[key] = value;
      }
      send(body) {
        this.body = JSON.parse(body);
        sent.push(this);
        this.upload.onprogress({ lengthComputable: true, loaded: 5, total: 10 });
      }
      abort() {
        this.onabort();
        this.onloadend();
      }
      reply(data) {
        this.status = 200;
        this.responseText = JSON.stringify(data);
        this.onload();
        this.onloadend();
      }
    },
  );
  return sent;
}

describe('Artwork in storefront requests', () => {
  it('clears a removed reference, cancels and safely retries a single photo-only request', async () => {
    const requests = privateTransfer();
    guestRequest();
    fill('Desired quantity', '');
    drop(/Product image/, photo('removed.png'));
    await screen.findByText('removed.png');
    click('Remove');
    click('Submit Special Request');
    expect(await screen.findByRole('alert')).toHaveTextContent('Add a valid product URL');
    expect(requests).toHaveLength(0);
    drop(/Product image/, photo('shoes.png'));
    await screen.findByText('shoes.png');
    expect(screen.queryByRole('alert')).toBeNull();
    click('Submit Special Request');
    await screen.findByText('50%');
    expect(button(/Submitting securely/)).toBeDisabled();
    expect(requests[0]).toMatchObject({
      method: 'POST',
      path: '/api/special-request',
      body: {
        description: 'Special product request',
        desiredQuantity: 1,
        targetBudget: null,
        consent: true,
        files: [
          {
            name: 'shoes.png',
            role: 'product_image',
            mime: 'image/png',
            originalName: 'shoes.png',
            base64: png,
          },
        ],
      },
    });
    click('Cancel upload');
    expect(await screen.findByRole('alert')).toHaveTextContent('Upload cancelled');
    expect(screen.getByText('shoes.png')).toBeVisible();
    click('Submit Special Request');
    await screen.findByText('50%');
    expect(requests).toHaveLength(2);
    expect(requests[1].body.idempotencyKey).toBeTruthy();
    expect(requests[1].body).toEqual(requests[0].body);
    await act(async () => requests[1].reply({ ok: true, request: { requestNumber: 'SR-43' } }));
    expect(await screen.findByText('SR-43')).toBeVisible();
    expect(screen.queryByText('shoes.png')).toBeNull();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
    expect(boundary.fetch).not.toHaveBeenCalled();
  });

  it('respects clearing the native file picker, retains an image after a failed request and handles an absent reference number', async () => {
    boundary.capabilities.artwork = false;
    boundary.fetch
      .mockResolvedValueOnce(response({ error: 'unavailable' }, 503))
      .mockResolvedValueOnce(response({ ok: true, request: { persisted: false } }, 202));
    guestRequest();
    const input = screen.getByLabelText(/Product image/);
    fireEvent.change(input, { target: { files: [photo()] } });
    expect(screen.getByText('team.png')).toBeVisible();
    fireEvent.change(input, { target: { files: [] } });
    expect(screen.queryByText('team.png')).toBeNull();
    click('Submit Special Request');
    expect(await screen.findByRole('alert')).toHaveTextContent('Add a valid product URL');
    expect(boundary.fetch).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { files: [photo('new.png')] } });
    click('Submit Special Request');
    expect(await screen.findByText(/could not be submitted safely/)).toBeVisible();
    expect(screen.getByText('new.png')).toBeVisible();
    click('Submit Special Request');
    expect(await screen.findByText(/reached our team by email/)).toBeVisible();
    expect(screen.getByText('Request received').parentElement).not.toHaveTextContent(
      /null|undefined/,
    );
    expect(JSON.parse(boundary.fetch.mock.calls[1][1].body).files).toEqual([
      {
        name: 'new.png',
        mime: 'image/png',
        originalName: 'new.png',
        role: 'product_image',
        base64: png,
      },
    ]);
    expect(screen.queryByText('new.png')).toBeNull();
  });

  it('links the preview and uploaded bytes to the current logo and recalculates the minimum for the new product', async () => {
    const requests = privateTransfer();
    vi.stubGlobal('crypto', { subtle: webcrypto.subtle });
    openPage(CustomizePage);
    fill(/Full name/, 'Test Customer');
    fill('Email', 'guest@example.invalid');
    fill(/Team \/ Organization/, 'Youth club');
    fill('Team name', '');
    fill('Number', '');
    fill('Estimated quantity', '');
    click('Send complete request');
    expect(screen.getByLabelText('Estimated quantity')).toBeInvalid();
    expect(requests).toHaveLength(0);
    click(/Custom Basketball/);
    expect(screen.getByLabelText('Estimated quantity')).toHaveValue(6);
    drop(/Team logo/, photo('first.png'));
    await screen.findByRole('button', { name: 'Remove' });
    const selections = screen.getByLabelText('Current customization selections');
    expect(selections.querySelector('img')).toHaveAttribute('src', 'data:image/png;base64,' + png);
    click('Remove');
    expect(selections.querySelector('img')).toBeNull();
    expect(screen.getByText('No logo uploaded')).toBeVisible();
    drop(/Team logo/, photo('final.png'));
    await screen.findByRole('button', { name: 'Remove' });
    click('Send complete request');
    await screen.findByText('50%');
    expect(button('Remove')).toBeDisabled();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'POST',
      path: '/api/public-quote-request',
      body: {
        idempotencyKey: expect.stringMatching(/^00000000-0000-4000-8000-[\da-f]{12}$/),
        artwork: [{ name: 'final.png', mime: 'image/png', base64: png, originalName: 'final.png' }],
        payload: {
          quantity: 6,
          organization: 'Youth club',
          design: {
            logoFileName: 'final.png',
            productType: 'basketball',
            quantity: 6,
            teamName: '',
            playerNumber: '',
          },
        },
      },
    });
    const lines = requests[0].body.payload.requirements.split('\n');
    expect(lines).toEqual(
      expect.arrayContaining(['Team name: —', 'Player number: —', 'Logo file: final.png']),
    );
    await act(async () => requests[0].reply({ quote: { id: 'accepted' }, persisted: true }));
    expect(await screen.findByText(/received with your full customization/)).not.toHaveTextContent(
      /undefined|null/,
    );
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(boundary.fetch).not.toHaveBeenCalled();
  });
});

describe('Studio defaults and edits', () => {
  it('adds a default text layer without changing the original four placements', () => {
    const original = createDefaultStudio();
    expect(original.layers.map((layer) => layer.content)).toEqual([
      'SHABABUNA',
      '00',
      'PLAYER',
      '00',
    ]);
    const normalized = normalizeStudio(original);
    const edited = addDesignLayer(normalized);
    expect(edited.layers.slice(0, 4)).toEqual(normalized.layers);
    expect(edited.layers[4]).toMatchObject({
      type: 'text',
      content: 'TEXT',
      view: 'front',
      x: 50,
      y: 50,
      visible: true,
    });
    expect(original.layers).toHaveLength(4);
    const metadata = buildProductionMetadata();
    expect(metadata).toMatchObject({ views: { front: [], back: [], side: [] }, notes: '' });
    expect(buildProductionMetadata({}, edited).views.front).toHaveLength(3);
  });

  it('keeps a valid selection when either adjacent history state is undefined', () => {
    const selection = { layerId: 'title' };
    const created = pushHistory(createHistory(undefined), selection);
    expect(undoHistory(created)).toBe(created);
    const restored = undoHistory(pushHistory(createHistory(selection), undefined));
    expect(restored.present).toEqual(selection);
    expect(redoHistory(restored)).toBe(restored);
  });

  it('omits the local preview from an autosave and refuses an incomplete share response', async () => {
    const single = vi.fn().mockResolvedValue({ data: null, error: null });
    const select = vi.fn(() => ({ single }));
    const eq = vi.fn(() => ({ select }));
    const update = vi.fn(() => ({ eq }));
    const rpc = vi.fn().mockResolvedValue({ data: { token: null }, error: null });
    boundary.client = { from: vi.fn(() => ({ update })), rpc };
    const design = { teamName: 'Blue', logoPreview: 'data:image/png;base64,' + png };
    await expect(autosaveDesignStudio('demo', design, { layers: [] })).resolves.toEqual({});
    expect(boundary.client.from).toHaveBeenCalledWith('custom_designs');
    expect(eq).toHaveBeenCalledWith('id', 'demo');
    expect(select).toHaveBeenCalledWith('*');
    const [record] = update.mock.calls[0];
    expect(record.preview_data.teamName).toBe('Blue');
    expect(JSON.stringify(record.design_data)).not.toContain(png);
    await expect(createSecureDesignShare('demo', 'comment', 24)).rejects.toThrow(
      'share_token_unavailable',
    );
    expect(rpc).toHaveBeenCalledWith('create_design_share_link', {
      p_design_id: 'demo',
      p_permissions: 'comment',
      p_hours: 24,
    });
  });
});

function bytesOf(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(new Uint8Array(reader.result));
    reader.readAsArrayBuffer(blob);
  });
}
const decode = (bytes) => new TextDecoder().decode(bytes);

describe('Roster import', () => {
  it('keeps a blank workbook blank and preserves empty string positions in inline and shared entries', () => {
    expect(normalizeRoster()).toEqual([]);
    expect(parseRosterCsv()).toEqual([]);
    expect(columnIndex()).toBe(0);
    expect(decodeXml()).toBe('');
    const strings = parseSharedStrings(
      '<sst><si></si><si><t></t></si><si><t>Blue &amp; Gold</t></si></sst>',
    );
    expect(strings).toEqual(['', '', 'Blue & Gold']);
    const matrix = parseWorksheet(
      '<sheetData><row></row><row><c r="A2"></c><c r="B2" t="inlineStr"><is><t></t></is></c><c r="C2" t="s"><v>2</v></c></row></sheetData>',
      strings,
    );
    expect(matrix).toEqual([[], ['', '', 'Blue & Gold']]);
  });

  it.each([
    ['missing relationship ID', '<sheet name="Players" sheetId="2"/>'],
    ['missing relationship target file', '<sheet name="Players" sheetId="2" r:id="rId2"/>'],
  ])('recovers a worksheet from an XLSX archive with a %s', async (_reason, sheet) => {
    const workbook = createStoreZip([
      { name: 'xl/workbook.xml', data: '<workbook><sheets>' + sheet + '</sheets></workbook>' },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: '<Relationships><Relationship Id="rId2" Target="worksheets/deleted.xml"/></Relationships>',
      },
      {
        name: 'xl/worksheets/sheet2.xml',
        data: '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Sam</t></is></c><c r="B1"><v>7</v></c><c r="C1" t="inlineStr"><is><t>XL</t></is></c></row></sheetData></worksheet>',
      },
    ]);
    const result = await parseRosterXlsxBuffer(await bytesOf(workbook));
    expect(result).toEqual([
      expect.objectContaining({
        name: 'Sam',
        jerseyName: 'SAM',
        jerseySize: 'XL',
        shortsSize: 'XL',
        number: '7',
        errors: [],
      }),
    ]);
  });
});

describe('Factory checks and production documents', () => {
  it('keeps every configured template measurable and requires manufacturer approval for every product', () => {
    expect(getCustomProductType('retired-model').key).toBe('game-set');
    for (const product of CUSTOM_PRODUCT_TYPES) {
      const check = runProductionPreflight({
        design: {
          productType: product.key,
          quantity: product.minimum,
          primary: '#ffffff',
          secondary: '#000000',
          accent: '#004466',
        },
        studio: {
          layers: [{ id: 'wordmark', type: 'text', content: 'FLASH', x: 50, y: 50, width: 15 }],
        },
      });
      expect(check.template).toMatchObject({
        productType: product.key,
        units: 'mm',
        minimumRasterDpi: 300,
      });
      expect(check.template.widthMm).toBeGreaterThan(0);
      expect(check.template.safeInsetMm).toBeGreaterThan(0);
      expect(check.readyForQuote).toBe(true);
      expect(check.readyForManufacturing).toBe(false);
      expect(check.factoryValidation.errors).toContain('approval_missing');
    }
  });

  it('leaves all three colors unassigned in a blank specification, including the exported CSV', () => {
    const colors = buildColorSpecifications();
    expect(colors.map((color) => color.role)).toEqual(['primary', 'secondary', 'accent']);
    const rows = buildColorSpecificationsCsv().split('\n');
    expect(rows).toHaveLength(4);
    colors.forEach((color, index) => {
      expect(color).toMatchObject({ hex: null, rgb: null, cmyk: null, spotColor: null });
      expect(rows[index + 1].split(',')).toEqual([
        '"' + color.role + '"',
        ...Array(8).fill('""'),
        '"manual_factory_match_required"',
      ]);
    });
  });

  it('rejects truncated raster headers before reading incomplete dimensions', () => {
    const bytes = atob(png);
    expect(readRasterDimensions('data:image/png;base64,' + png)).toMatchObject({
      pixelWidth: 1,
      pixelHeight: 1,
      format: 'png',
    });
    for (const [mime, data] of [
      ['png', bytes.slice(0, 23)],
      ['webp', 'RIFF' + '\x00'.repeat(4) + 'WEBPVP8X' + '\x00'.repeat(13)],
      ['jpeg', '\xFF\xD8\xFF\xC0' + '\x00'.repeat(7)],
    ]) {
      expect(readRasterDimensions('data:image/' + mime + ';base64,' + btoa(data))).toBeNull();
    }
  });

  it('sends a blank front view to SVG without inventing artwork or missing image references', () => {
    const parse = (text) => new DOMParser().parseFromString(text, 'image/svg+xml');
    const plain = parse(buildDesignViewSvg());
    expect(plain.querySelector('title').textContent).toBe('Full Game Set — front');
    expect(plain.querySelectorAll('image')).toHaveLength(0);
    const missing = parse(
      buildDesignViewSvg({
        studio: { layers: [{ type: 'logo' }, { type: 'text', content: 'North & South' }] },
      }),
    );
    expect(missing.querySelector('parsererror')).toBeNull();
    expect(missing.querySelectorAll('image')).toHaveLength(0);
    expect(missing.documentElement.textContent).toContain('North & South');
    expect(missing.documentElement.textContent).not.toContain('undefined');
  });

  it('ships a coherent blocked manifest, proof views, color table and roster for an undersized logo', async () => {
    const studio = {
      layers: [
        {
          id: 'crest',
          type: 'logo',
          content: 'data:image/png;base64,' + png,
          x: 50,
          y: 50,
          width: 20,
        },
      ],
    };
    const production = buildProductionPackage({
      reference: 'CLUB-8',
      design: {
        productType: 'game-jersey',
        quantity: 10,
        primary: '#112233',
        secondary: '#ffffff',
        accent: '#888888',
      },
      studio,
      roster: [{ name: 'Sam', number: '7', size: 'XL' }],
    });
    const archive = await unzipEntries(await bytesOf(production));
    const entry = (name) => decode(archive.get(name));
    const manifest = JSON.parse(entry('manifest.json'));
    const report = JSON.parse(entry('preflight.json'));
    expect(manifest).toMatchObject({
      reference: 'CLUB-8',
      product: 'Game Jersey',
      rosterCount: 1,
      production: { preflightStatus: 'blocked' },
    });
    expect(report).toMatchObject({
      readyForQuote: false,
      readyForManufacturing: false,
      status: 'blocked',
      rosterCount: 1,
    });
    expect(report.blockers.map((item) => item.code)).toContain('raster_below_minimum_dpi');
    expect(report.template).toEqual(JSON.parse(entry('factory-specification.json')));
    expect(entry('artwork/front.svg')).toContain(png);
    for (const view of ['back', 'side']) {
      expect(entry('artwork/' + view + '.svg')).toContain('Game Jersey — ' + view);
      expect(entry('artwork/' + view + '.svg')).not.toContain(png);
    }
    expect(entry('color-specifications.csv')).toContain('"primary","#112233","17","34","51"');
    expect(entry('roster.csv')).toContain('"Sam","SAM","7","XL","XL"');
  });

  it('keeps draft proof and tech PDFs legible with a blank or partial roster and missing column widths', async () => {
    const blank = downloadDesignDocuments();
    const partial = downloadDesignDocuments({ reference: 'JR-5', roster: [{ jerseySize: 'XL' }] });
    const proof = decode(await bytesOf(blank.proof));
    expect(proof).toContain('/Type /Pages /Count 6');
    expect(proof).toContain('SHABABUNA Design Proof DRAFT');
    expect(proof).toContain('No roster attached');
    expect(proof).toContain('Not authorized until approval and deposit');
    for (const document of [partial.proof, partial.tech]) {
      expect(document.type).toBe('application/pdf');
      const pdf = decode(await bytesOf(document));
      expect(pdf).toContain('JR-5');
      expect(pdf).toContain('# | Jersey XL | Shorts -');
      expect(pdf).not.toMatch(/undefined|null/);
      const offset = Number(pdf.match(/startxref\n(\d+)\n%%EOF$/)[1]);
      expect(pdf.slice(offset, offset + 4)).toBe('xref');
    }
    const table = tablePages({
      heading: 'Placements',
      columns: [],
      rows: [['Front', 'Badge', 'Center']],
    });
    expect(table[0]).toContain('150 780 Tm (Badge)');
    expect(table[0]).toContain('370 780 Tm (Center)');
  });
});

it.each(['replace', 'clear'])(
  'ignores a delayed local logo preview after the customer chooses to %s it',
  async (action) => {
    boundary.capabilities = { inbox: true, artwork: false };
    const read = FileReader.prototype.readAsDataURL;
    let finish;
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementationOnce(function (file) {
      finish = () =>
        new Promise((resolve) => {
          this.addEventListener('loadend', resolve, { once: true });
          read.call(this, file);
        });
    });
    const { container } = openPage(CustomizePage);
    const input = container.querySelector('input[type=file]');
    const selection = screen.getByLabelText('Current customization selections');
    const webp = 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';
    const next = new File([Uint8Array.from(atob(webp), (c) => c.charCodeAt(0))], 'new.webp', {
      type: 'image/webp',
    });
    fireEvent.change(input, { target: { files: [photo('old.png')] } });
    fireEvent.change(input, { target: { files: action === 'replace' ? [next] : [] } });
    if (action === 'replace')
      await waitFor(() =>
        expect(selection.querySelector('img')).toHaveAttribute(
          'src',
          'data:image/webp;base64,' + webp,
        ),
      );
    await act(async () => finish());
    if (action === 'replace') {
      expect(selection.querySelector('img')).toHaveAttribute(
        'src',
        'data:image/webp;base64,' + webp,
      );
      expect(screen.getAllByText(next.name)).toHaveLength(2);
    } else {
      expect(selection.querySelector('img')).toBeNull();
      expect(screen.getByText('No logo uploaded')).toBeVisible();
    }
    expect(boundary.fetch).not.toHaveBeenCalled();
  },
);
