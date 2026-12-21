import { Activity } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../src/context/AuthContext';
import { LanguageProvider } from '../../src/context/LanguageContext';
import AdvancedCustomizePage from '../../src/pages/AdvancedCustomizePage';

// Keep authentication events, design loading, roster normalization and saving on the real paths.
const adapter = vi.hoisted(() => ({ client: null, changed: null, writes: vi.fn() }));
vi.mock('../../src/services/supabase', async (original) => ({
  ...(await original()),
  getSupabase: async () => adapter.client,
}));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ capabilities: {} }),
}));

const account = { id: 'member-21', phone: '+12025550110' };
const verified = {
  ...account,
  email: 'coach@example.invalid',
  email_confirmed_at: '2026-01-05T12:00:00Z',
};
const proof = {
  id: 'design-71',
  status: 'proof_ready',
  version: 4,
  design_data: {
    productType: 'game-set',
    teamName: 'NORTH',
    roster: [
      {
        name: null,
        playerName: 'Salma',
        number: '07',
        printName: 'SAM',
        jerseySize: 'S',
        size: 'M',
      },
      {
        name: 'Idris',
        playerName: 'Previous',
        number: '00',
        jerseyName: 'ID',
        printName: 'Old',
        size: 'L',
        shortsSize: 'XL',
      },
    ],
  },
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('matchMedia', (media) => ({
    media,
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  adapter.changed = null;
  adapter.client = {
    auth: {
      getSession: async () => ({ data: { session: { user: account } } }),
      onAuthStateChange(callback) {
        adapter.changed = callback;
        return { data: { subscription: { unsubscribe() {} } } };
      },
    },
    from: (table) => ({
      select: () => ({
        eq: (field, value) => ({
          limit: () => ({ data: [] }),
          order: () => ({
            limit: () => ({
              data:
                table === 'custom_designs' && field === 'user_id' && value === account.id
                  ? [proof]
                  : [],
            }),
          }),
        }),
      }),
      upsert: (row) => ({
        select: () => ({
          single: async () => {
            adapter.writes(table, row);
            return { data: row };
          },
        }),
      }),
    }),
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.removeAttribute('lang');
  document.documentElement.removeAttribute('dir');
  document.body.removeAttribute('dir');
});

const field = (name) => screen.getByLabelText(name, { selector: 'input,select' });
const fill = (name, value) => fireEvent.change(field(name), { target: { value } });
const step = (name) =>
  fireEvent.click(
    within(screen.getByRole('navigation', { name: 'Design steps' })).getByRole('button', {
      name: new RegExp(name + '$'),
    }),
  );

// Exercise the workspace as a retained React tab while the account remains subscribed.
async function workspace(query = '') {
  const host = (mode) => (
    <MemoryRouter initialEntries={['/customize/advanced' + query]}>
      <LanguageProvider>
        <AuthProvider>
          <Activity mode={mode}>
            <AdvancedCustomizePage />
          </Activity>
        </AuthProvider>
      </LanguageProvider>
    </MemoryRouter>
  );
  const { rerender } = render(host('visible'));
  fireEvent(window, new Event('lha:auth-needed'));
  await waitFor(() => expect(adapter.changed).toBeTypeOf('function'));
  return async (next, event = 'USER_UPDATED') => {
    rerender(host('hidden'));
    await act(async () => adapter.changed(event, { user: next }));
    rerender(host('visible'));
  };
}

it.each([
  ['uses a newly verified address when the contact field is empty', '', verified.email],
  [
    'preserves an explicit review contact after verification',
    'manager@example.invalid',
    'manager@example.invalid',
  ],
])('%s when the same account resumes its workspace', async (_scenario, address, expected) => {
  const returnAfterUpdate = await workspace();
  step('Roster');
  fill('Player name 1', 'Ali');
  fill('Player number 1', '08');
  fill('Jersey size 1', 'XL');
  step('Review');
  expect(field('Email')).toHaveValue('');
  fill('Name', 'Coach');
  fill('Organization', 'Youth club');
  if (address) fill('Email', address);
  await returnAfterUpdate(verified);
  expect(field('Email')).toHaveValue(expected);
  expect(field('Email').form.checkValidity()).toBe(true);
  expect(field('Name')).toHaveValue('Coach');
  expect(field('Organization')).toHaveValue('Youth club');
  step('Roster');
  expect(field('Player number 1')).toHaveValue('08');
  expect(screen.getByRole('button', { name: 'Continue to Review' })).toBeEnabled();
  expect(adapter.writes).not.toHaveBeenCalled();
});

it('opens a fresh workspace when a different member signs in while the tab is hidden', async () => {
  const reopen = await workspace();
  step('Roster');
  fill('Player name 1', 'Private draft');
  step('Review');
  fill('Name', 'Original coach');
  fill('Email', 'original@example.invalid');
  const replacement = { id: 'member-22', email: 'new@example.invalid' };
  await reopen(replacement, 'SIGNED_IN');
  step('Review');
  expect(field('Email')).toHaveValue(replacement.email);
  expect(field('Name')).toHaveValue('');
  step('Roster');
  expect(field('Player name 1')).toHaveValue('');
  expect(adapter.writes).not.toHaveBeenCalled();
});

it('uses per-field roster aliases only where needed and saves a separately corrected working copy', async () => {
  await workspace('?design=' + proof.id);
  await screen.findByText(/Proof awaiting response/);
  step('Roster');
  expect(field('Player name 1')).toHaveValue('Salma');
  expect(field('Print name 1')).toHaveValue('SAM');
  expect(field('Jersey size 1')).toHaveValue('S');
  expect(field('Shorts size 1')).toHaveValue('M');
  expect(field('Player name 2')).toHaveValue('Idris');
  expect(field('Print name 2')).toHaveValue('ID');
  expect(field('Jersey size 2')).toHaveValue('L');
  expect(field('Shorts size 2')).toHaveValue('XL');
  fill('Player number 2', '07');
  const next = screen.getByRole('button', { name: 'Continue to Review' });
  expect(next).toBeDisabled();
  fill('Player number 2', '00');
  fill('Print name 1', 'sa');
  expect(next).toBeEnabled();
  step('Design');
  fireEvent.click(screen.getByRole('button', { name: 'Save Design' }));
  await screen.findByText('Design saved securely to your account.');
  expect(adapter.writes).toHaveBeenCalledTimes(2);
  const [[designTable, draft], [rosterTable, roster]] = adapter.writes.mock.calls;
  expect([designTable, rosterTable]).toEqual(['custom_designs', 'team_rosters']);
  expect(draft.id).not.toBe(proof.id);
  expect(draft.design_data.roster).toMatchObject([
    { name: 'Salma', jerseyName: 'SA', number: '07' },
    { name: 'Idris', jerseyName: 'ID', number: '00' },
  ]);
  expect(draft).toMatchObject({
    user_id: account.id,
    status: 'draft',
    name: 'NORTH — Full Game Set Working Copy',
  });
  expect(roster).toMatchObject({
    user_id: account.id,
    validation_errors: 0,
    players: [
      { name: 'Salma', jerseyName: 'SA', number: '07', jerseySize: 'S', shortsSize: 'M' },
      { name: 'Idris', jerseyName: 'ID', number: '00', jerseySize: 'L', shortsSize: 'XL' },
    ],
  });
});

it('blocks review when the new name and jersey size are removed from a historical entry', async () => {
  await workspace('?design=' + proof.id);
  await screen.findByText(/Proof awaiting response/);
  step('Roster');
  const next = screen.getByRole('button', { name: 'Continue to Review' });
  expect(next).toBeEnabled();
  for (const [label, initial] of [
    ['Player name 2', 'Idris'],
    ['Jersey size 1', 'S'],
    ['Shorts size 1', 'M'],
    ['Print name 1', 'SAM'],
  ]) {
    expect(field(label)).toHaveValue(initial);
    fill(label, '');
    expect(field(label)).toHaveValue('');
  }
  expect(next).toBeDisabled();
  step('Review');
  expect(screen.getByRole('button', { name: 'Send Production Review' })).toBeDisabled();
  step('Design');
  fireEvent.click(screen.getByRole('button', { name: 'Save Design' }));
  await screen.findByText('Design saved securely to your account.');
  const [[, draft], [, roster]] = adapter.writes.mock.calls;
  expect(draft.id).not.toBe(proof.id);
  for (const row of draft.design_data.roster) {
    for (const alias of ['playerName', 'printName', 'size']) expect(row).not.toHaveProperty(alias);
  }
  expect(draft.design_data.roster).toMatchObject([
    { name: 'Salma', jerseyName: '', jerseySize: '', shortsSize: '' },
    { name: '', jerseyName: 'ID', number: '00', shortsSize: 'XL' },
  ]);
  expect(roster).toMatchObject({
    validation_errors: 2,
    players: [
      { name: 'Salma', jerseyName: 'SALMA', jerseySize: '', shortsSize: '' },
      { name: '', jerseyName: 'ID', number: '00' },
    ],
  });
});

function chooseRoster(name, csv, pending) {
  const file = new File([csv], name, { type: 'text/csv' });
  file.text = async () => {
    await pending;
    return csv;
  };
  fireEvent.change(field('Import CSV/XLSX'), { target: { files: [file] } });
}

it.each(['completed', 'failed'])(
  'ignores an older %s import after the coach has chosen a newer roster',
  async (result) => {
    await workspace();
    step('Roster');
    const earlier = Promise.withResolvers();
    chooseRoster('first.csv', 'Idris,OLD,10,XL,XL', earlier.promise);
    chooseRoster('second.csv', 'Salma,ID,07,L,M');
    await screen.findByDisplayValue('Salma');
    const notice = await screen.findByText(/players imported/);
    await act(async () => {
      if (result === 'completed') earlier.resolve();
      else earlier.reject(new Error('unreadable file'));
    });
    expect(field('Player name 1')).toHaveValue('Salma');
    expect(field('Player number 1')).toHaveValue('07');
    expect(field('Print name 1')).toHaveValue('ID');
    expect(notice).toHaveTextContent(/players imported/);
    expect(screen.queryByText(/Choose a valid CSV/)).toBeNull();
    expect(adapter.writes).not.toHaveBeenCalled();
  },
);

it('preserves manual edits when a prior roster file finishes reading', async () => {
  await workspace();
  step('Roster');
  const earlier = Promise.withResolvers();
  chooseRoster('first.csv', 'Idris,OLD,10,XL,XL', earlier.promise);
  fill('Player name 1', 'Salma');
  fill('Player number 1', '07');
  fill('Jersey size 1', 'M');
  await act(async () => earlier.resolve());
  expect(field('Player name 1')).toHaveValue('Salma');
  expect(field('Player number 1')).toHaveValue('07');
  expect(field('Jersey size 1')).toHaveValue('M');
  expect(screen.queryByText(/players imported/)).toBeNull();
  expect(adapter.writes).not.toHaveBeenCalled();
});
