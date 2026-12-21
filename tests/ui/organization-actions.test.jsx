import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react';
import { expect, it, vi, beforeEach, afterEach } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import OrganizationWorkspace from '../../src/components/account/OrganizationWorkspace';
import { LanguageProvider } from '../../src/context/LanguageContext';
import * as api from '../../src/services/b2b';
import { downloadBlob } from '../../src/utils/simplePdf';

const shared = vi.hoisted(() => ({ auth: {}, configured: vi.fn() }));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => shared.auth }));
vi.mock('../../src/utils/payments', () => ({ isPaymentMethodConfigured: shared.configured }));
vi.mock('../../src/utils/simplePdf', async (original) => ({
  ...(await original()),
  downloadBlob: vi.fn(),
}));
vi.mock('../../src/services/b2b', () => ({
  ensureOrganization: vi.fn(),
  listSavedDesigns: vi.fn(),
  listRosters: vi.fn(),
  listProductionUpdates: vi.fn(),
  listQuoteRequests: vi.fn(),
  loadEnterpriseWorkspace: vi.fn(),
  respondToDesign: vi.fn(),
  respondToQuote: vi.fn(),
  startQuotePayment: vi.fn(),
  submitPaymentProof: vi.fn(),
  signOrganizationContract: vi.fn(),
  startExternalContractSignature: vi.fn(),
  createReorderRequest: vi.fn(),
  createProjectMessage: vi.fn(),
}));
const user = (id = 'one') => ({
  id,
  email: id + '@example.invalid',
  user_metadata: {
    account_type: 'organization',
    organization_name: 'Club ' + id,
    full_name: 'Test coach',
  },
});
const ui = () => (
  <MemoryRouter>
    <LanguageProvider>
      <OrganizationWorkspace />
    </LanguageProvider>
  </MemoryRouter>
);
const change = (el, value) => fireEvent.change(el, { target: { value } });
const button = (name) => screen.getByRole('button', { name });
const click = (name) => fireEvent.click(button(name));
const quote = {
  id: 'quote:2',
  quote_number: 'Q-2',
  status: 'quote_sent',
  total: 900,
  currency: 'LYD',
  request_data: { customerEmail: 'team@example.invalid' },
  amount_paid: 120,
  amount_due_now: 330,
  outstanding_balance: 780,
};
const design = {
  id: 'd:1',
  name: 'Shirt A',
  status: 'proof_ready',
  proof_data: { urls: ['https://example.invalid/proof', 'ftp://example.invalid/old', null] },
};
const invoice = {
  id: 'i1',
  invoice_number: 'I-1',
  status: 'sent',
  created_at: '2026-04-10',
  currency: 'LYD',
  amount_paid: 2,
  total: 36,
};
const contract = {
  id: 'c1',
  status: 'sent',
  terms_version: '2026-08',
  valid_until: '2027-02-20',
  title: 'Terms',
};
const enter = async (tab) => {
  render(ui());
  await screen.findByRole('button', { name: 'Refresh' });
  if (tab) click(tab);
};
beforeEach(() => {
  shared.auth = { user: user(), session: { access_token: 'local-sample' } };
  api.listSavedDesigns.mockResolvedValue([]);
  api.listRosters.mockResolvedValue([]);
  api.listProductionUpdates.mockResolvedValue([]);
  api.listQuoteRequests.mockResolvedValue([]);
  api.loadEnterpriseWorkspace.mockResolvedValue({ organizations: ['club'] });
});
afterEach(() => {
  localStorage.clear();
  vi.unstubAllEnvs();
});

it('avoids organization creation for individual customers', async () => {
  shared.auth.user = { id: 'buyer' };
  render(ui());
  expect(screen.getByRole('link', { name: 'Apply for organization access' })).toHaveAttribute(
    'href',
    '/teams-wholesale#team-quote',
  );
  expect(api.ensureOrganization).not.toHaveBeenCalled();
  expect(api.loadEnterpriseWorkspace).not.toHaveBeenCalled();
});
it('discards a late response from a previous club on an account switch', async () => {
  let release;
  api.listSavedDesigns
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValueOnce([{ id: 'current', name: 'Current uniform' }]);
  const v = render(ui());
  await waitFor(() => expect(release).toBeTypeOf('function'));
  shared.auth.user = user('two');
  v.rerender(ui());
  await screen.findByText('Current uniform');
  await act(async () => {
    release([design]);
  });
  expect(screen.queryByText('Shirt A')).toBeNull();
  expect(screen.getByText('Current uniform')).toBeVisible();
});
it('recovers a failed refresh and provides helpful empty states', async () => {
  api.loadEnterpriseWorkspace.mockRejectedValueOnce(new Error('offline'));
  await enter();
  expect(screen.getByText('Workspace data could not be refreshed.')).toBeVisible();
  click('Refresh');
  await screen.findByText('No designs yet');
  expect(screen.getByRole('link', { name: 'Open Design Studio' }).getAttribute('href')).toMatch(
    /^\/customize/,
  );
  click(/Rosters/);
  expect(screen.getByText(/Rosters are saved/)).toBeVisible();
  click(/Quotes/);
  expect(screen.getByText('No quotes yet')).toBeVisible();
  click(/Messages/);
  expect(button('Send Message')).toBeDisabled();
});
it.each([
  ['Approve Proof', 'approved'],
  ['Request Changes', 'changes_requested'],
])(
  'locks design actions while saving %s, preserves a rejected note and retries',
  async (label, decision) => {
    let release;
    api.listSavedDesigns.mockResolvedValue([
      design,
      { id: 'd/2', name: 'Signed', status: 'approved' },
    ]);
    api.respondToDesign
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            release = reject;
          }),
      )
      .mockResolvedValueOnce({});
    await enter();
    expect(screen.getByRole('link', { name: 'Proof 1' })).toHaveAttribute(
      'href',
      'https://example.invalid/proof',
    );
    expect(screen.queryByRole('link', { name: 'Proof 2' })).toBeNull();
    expect(screen.getByRole('link', { name: /View/ })).toHaveAttribute(
      'href',
      '/customize?design=d%2F2',
    );
    const input = screen.getByPlaceholderText('Optional approval or change note');
    change(input, 'Keep first version');
    click(label);
    expect(button('Request Changes')).toBeDisabled();
    await act(async () => {
      release(new Error('private provider diagnostic'));
    });
    expect(screen.getByRole('alert')).toHaveTextContent('could not be saved');
    expect(screen.queryByText('private provider diagnostic')).toBeNull();
    expect(input).toHaveValue('Keep first version');
    click(label);
    expect(api.respondToDesign).toHaveBeenLastCalledWith({
      designId: 'd:1',
      decision,
      note: 'Keep first version',
    });
    await waitFor(() => expect(api.listSavedDesigns).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('alert')).toBeNull();
  },
);
it('keeps Libyan and US quote installments separate, clamps the balance and exports the correct record', async () => {
  api.listQuoteRequests.mockResolvedValue([
    quote,
    { id: 'q3', status: 'draft', remaining_balance: 1, amount_due_now: 2 },
  ]);
  await enter(/Quotes/);
  const article = within(screen.getByText('Q-2').closest('article'));
  expect(article.getByText('Paid: 120.00 LYD')).toBeVisible();
  expect(article.getByText('Due now: 330.00 LYD')).toBeVisible();
  expect(article.getByText('Later: 450.00 LYD')).toBeVisible();
  expect(screen.getByText('Later: $0.00')).toBeVisible();
  expect(screen.getByText('Due now: $2.00')).toBeVisible();
  for (const kind of ['Quote', 'Invoice']) {
    fireEvent.click(article.getByRole('button', { name: 'Download ' + kind + ' PDF' }));
    const [blob, filename] = downloadBlob.mock.calls.at(-1);
    expect(filename).toBe(kind.toLowerCase() + '-Q-2.pdf');
    expect(blob.type).toBe('application/pdf');
    expect(blob.size).toBeGreaterThan(500);
  }
});
it.each([
  ['Accept Quote', 'accepted'],
  ['Request Changes', 'changes_requested'],
])('binds %s to one quote and reports a failed save', async (label, decision) => {
  api.listQuoteRequests.mockResolvedValue([{ ...quote, status: 'awaiting_approval' }]);
  api.respondToQuote.mockRejectedValueOnce(new Error('Review expired'));
  await enter(/Quotes/);
  change(screen.getByPlaceholderText('Optional note'), 'First team kit');
  click(label);
  expect(await screen.findByText('Review expired')).toBeVisible();
  expect(api.respondToQuote).toHaveBeenCalledWith({
    quoteId: quote.id,
    decision,
    note: 'First team kit',
  });
  click(label);
  await waitFor(() => expect(api.listQuoteRequests).toHaveBeenCalledTimes(2));
});
it.each([
  ['online_card', 'Pay by Card'],
  ['libyan_bank_card', 'Libyan Bank Card'],
])('starts only enabled %s sessions with a current balance', async (method, label) => {
  shared.configured.mockImplementation((m) => m === method);
  api.listQuoteRequests.mockResolvedValue([
    { ...quote, status: 'deposit_required' },
    { id: 'settled', status: 'final_payment_required', amount_due_now: 0 },
  ]);
  api.startQuotePayment.mockRejectedValueOnce(new Error('temporary'));
  await enter(/Quotes/);
  click(label);
  expect(
    await screen.findByText(/selected payment method is temporarily unavailable/),
  ).toBeVisible();
  expect(api.startQuotePayment).toHaveBeenCalledWith({
    quoteNumber: 'Q-2',
    paymentMethod: method,
    customerEmail: 'team@example.invalid',
  });
  expect(button(label)).toBeEnabled();
});
it('binds bank evidence to the selected invoice, tolerates denial and retains the prior document history', async () => {
  api.listQuoteRequests.mockResolvedValue([quote]);
  api.loadEnterpriseWorkspace.mockResolvedValue({
    invoices: [invoice, { id: 'i2', invoice_number: 'I-2', total: 21 }],
    paymentProofs: [{ id: 'p1', status: 'rejected', created_at: '2026-04-12', amount: 35 }],
  });
  api.submitPaymentProof.mockRejectedValueOnce(new Error('Document pending review'));
  await enter(/Documents/);
  expect(screen.getByText(/Payment proof · rejected/)).toBeVisible();
  expect(button('Upload Proof')).toBeDisabled();
  change(screen.getByLabelText(/Document type/), 'invoice');
  const doc = screen.getByLabelText(/Reference document/);
  expect(doc).toHaveValue('i1');
  change(doc, 'i2');
  change(screen.getByLabelText('Amount'), '21');
  change(screen.getByLabelText('Transfer reference'), 'Ref 109');
  const file = new File(['demo'], 'sample.png', { type: 'image/png' });
  fireEvent.change(screen.getByLabelText('Proof image or PDF'), { target: { files: [file] } });
  expect(button('Upload Proof')).toBeEnabled();
  fireEvent.submit(doc.closest('form'));
  await screen.findByText('Document pending review');
  expect(api.submitPaymentProof).toHaveBeenCalledWith({
    entityType: 'invoice',
    entityId: 'i2',
    file,
    amount: '21',
    reference: 'Ref 109',
    accessToken: 'local-sample',
  });
  expect(doc).toHaveValue('i2');
  fireEvent.submit(doc.closest('form'));
  await waitFor(() => expect(api.loadEnterpriseWorkspace).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole('button', { name: 'Upload Proof' })).toBeDisabled();
  fireEvent.click(screen.getAllByRole('button', { name: 'Download PDF' })[0]);
  expect(downloadBlob).toHaveBeenCalledWith(expect.any(Blob), 'invoice-I-1.pdf');
});
it('requires signature, name and consent before recording the selected terms version', async () => {
  api.loadEnterpriseWorkspace.mockResolvedValue({ contracts: [contract] });
  api.signOrganizationContract.mockRejectedValueOnce(new Error('Terms changed'));
  await enter(/Documents/);
  const submit = button('Record Acceptance');
  expect(submit).toBeDisabled();
  change(screen.getByPlaceholderText('Authorized signer name'), 'Coach B');
  change(screen.getByPlaceholderText('Type your full legal name as signature'), 'Coach B');
  expect(submit).toBeDisabled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(submit);
  await screen.findByText('Terms changed');
  expect(api.signOrganizationContract).toHaveBeenCalledWith({
    accessToken: 'local-sample',
    contractId: 'c1',
    signerName: 'Coach B',
    signerEmail: 'one@example.invalid',
    signatureValue: 'Coach B',
    signatureType: 'typed',
    consentVersion: '2026-08',
  });
  fireEvent.click(submit);
  await waitFor(() => expect(api.loadEnterpriseWorkspace).toHaveBeenCalledTimes(2));
});
it.each([false, true])(
  'never downgrades a required external signature, provider available %s',
  async (configured) => {
    vi.stubEnv('VITE_SIGNATURE_PROVIDER', configured ? 'test' : '');
    api.loadEnterpriseWorkspace.mockResolvedValue({
      contracts: [{ ...contract, signature_mode: 'external_required' }],
    });
    await enter(/Documents/);
    fireEvent.click(screen.getByRole('checkbox'));
    const submit = button('Open Verified Signature');
    if (configured) {
      fireEvent.click(submit);
      await waitFor(() =>
        expect(api.startExternalContractSignature).toHaveBeenCalledWith({
          contractId: 'c1',
          signerEmail: 'one@example.invalid',
          signerName: 'Test coach',
          accessToken: 'local-sample',
        }),
      );
    } else expect(submit).toBeDisabled();
    expect(api.signOrganizationContract).not.toHaveBeenCalled();
  },
);
it('does not mix the shipment, active locker, roster or update records in Arabic', async () => {
  localStorage.setItem('shababuna-language', 'ar');
  api.listRosters.mockResolvedValue([
    { id: 'bad', players: [{}, {}], validation_errors: 2, updated_at: 'bad-date' },
    { id: 'good', player_count: 11 },
  ]);
  api.listProductionUpdates.mockResolvedValue([
    { id: 'prod', title_ar: 'جاهز غداً', message: 'قميص' },
    { id: 'review', status: 'quality_control', created_at: '2026-12-11' },
  ]);
  api.loadEnterpriseWorkspace.mockResolvedValue({
    shipments: [
      {
        id: '1',
        tracking_number: 'X / 2',
        carrier: { tracking_url_template: 'https://example.invalid/{trackingNumber}' },
      },
      { id: '2', shipment_number: 's2' },
    ],
    lockers: [
      { id: 'one', slug: 'new/team', status: 'active', opens_at: '2026-09-01' },
      { id: 'two', slug: 'other', status: 'disabled' },
    ],
  });
  render(ui());
  await screen.findByRole('button', { name: 'تحديث' });
  click(/قوائم الفريق/);
  expect(screen.getByText(/2 ملاحظات/)).toBeVisible();
  expect(screen.getByText(/تم التحقق/)).toBeVisible();
  click(/التصنيع/);
  expect(screen.getByText('جاهز غداً')).toBeVisible();
  expect(screen.getByText('مراقبة الجودة')).toBeVisible();
  click(/الشحن/);
  expect(screen.getByRole('link', { name: 'تتبع' })).toHaveAttribute(
    'href',
    'https://example.invalid/X%20%2F%202',
  );
  click(/متجر الفريق/);
  expect(screen.getByRole('link', { name: /فتح المتجر/ })).toHaveAttribute(
    'href',
    '/team-locker/new%2Fteam',
  );
});
it('records a single-player change against the selected design and keeps failed notes', async () => {
  api.listSavedDesigns.mockResolvedValue([design]);
  api.listQuoteRequests.mockResolvedValue([quote]);
  api.loadEnterpriseWorkspace.mockResolvedValue({
    organizations: ['club'],
    reorders: [{ id: 'x', request_number: 'R-1', request_type: 'replacement', status: 'received' }],
  });
  api.createReorderRequest.mockRejectedValueOnce(new Error('Choose size'));
  await enter(/Reorders/);
  expect(screen.getByText('R-1')).toBeVisible();
  change(screen.getByLabelText('Source'), 'design:d:1');
  change(screen.getByLabelText('Request type'), 'single_player');
  for (const [p, v] of [
    ['Player name', 'Player'],
    ['Number', '42'],
    ['Size', 'XL'],
    ['Quantities or changes needed', 'Only one'],
  ])
    change(screen.getByPlaceholderText(p), v);
  click('Submit Reorder');
  await screen.findByText('Choose size');
  expect(api.createReorderRequest).toHaveBeenCalledWith({
    organizationId: 'club',
    sourceQuoteId: null,
    sourceDesignId: 'd:1',
    requestType: 'single_player',
    note: 'Only one',
    playerDetails: { name: 'Player', number: '42', size: 'XL' },
  });
  expect(screen.getByPlaceholderText('Player name')).toHaveValue('Player');
});
it('filters messages by chosen club after a failed submission', async () => {
  api.loadEnterpriseWorkspace.mockResolvedValue({
    organizations: ['north', 'south'],
    messages: [
      { id: 'm1', organization_id: 'north', sender_id: 'me', body: 'First' },
      { id: 'm2', organization_id: 'south', body: 'Second' },
      { id: 'm3', body: 'Unknown' },
    ],
  });
  api.createProjectMessage.mockRejectedValueOnce(new Error('Try later'));
  await enter(/Messages/);
  expect(screen.queryByText('Unknown')).toBeNull();
  change(screen.getByLabelText('Organization'), 'north');
  expect(screen.getByText('First')).toBeVisible();
  change(screen.getByRole('textbox'), 'Draft');
  click('Send Message');
  await screen.findByText('Try later');
  change(screen.getByLabelText('Organization'), 'south');
  expect(screen.getByText('Second')).toBeVisible();
  expect(screen.getByRole('textbox')).toHaveValue('');
  expect(screen.queryByText('First')).toBeNull();
});
