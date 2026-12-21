import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import OrganizationWorkspace from '../../src/components/account/OrganizationWorkspace';

const actions = vi.hoisted(() => ({ members: [], send: vi.fn(), reorder: vi.fn() }));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'member', user_metadata: { account_type: 'organization' } } }),
}));
vi.mock('../../src/context/LanguageContext', () => {
  const pick = (v) => v.en;
  return { useLanguage: () => ({ pick, lang: 'en' }) };
});
vi.mock('../../src/services/b2b', () => ({
  ensureOrganization: async () => ({}),
  listSavedDesigns: async () => [],
  listRosters: async () => [],
  listProductionUpdates: async () => [],
  listQuoteRequests: async () =>
    ['club1', 'club2'].map((id) => ({ id: 'q-' + id, organization_id: id })),
  loadEnterpriseWorkspace: async () => ({ organizations: actions.members }),
  createProjectMessage: actions.send,
  createReorderRequest: actions.reorder,
}));
it.each([
  ['single', ['club1']],
  ['multiple', ['club2', 'club1']],
])('routes replies and reorders to the chosen membership (%s)', async (_label, ids) => {
  actions.members = ids;
  render(
    <MemoryRouter>
      <OrganizationWorkspace />
    </MemoryRouter>,
  );
  await screen.findByRole('button', { name: 'Refresh' });
  fireEvent.click(screen.getByRole('button', { name: /Messages/ }));
  const send = () => screen.getByRole('button', { name: 'Send Message' });
  if (ids.length > 1) {
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'unassigned' } });
    expect(send()).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Organization'), { target: { value: 'club1' } });
    expect(screen.getByRole('textbox')).toHaveValue('');
  }
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'size change' } });
  expect(send()).toBeEnabled();
  fireEvent.click(send());
  await waitFor(() =>
    expect(actions.send).toHaveBeenCalledWith({ organizationId: 'club1', body: 'size change' }),
  );
  await screen.findByRole('button', { name: 'Refresh' });
  fireEvent.click(screen.getByRole('button', { name: /Reorders/ }));
  const source = screen.getByLabelText('Source');
  expect(source).toHaveValue('quote:q-club1');
  expect(screen.queryByRole('option', { name: 'q-club2' })).not.toBeInTheDocument();
  fireEvent.submit(source.closest('form'));
  await waitFor(() =>
    expect(actions.reorder).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'club1', sourceQuoteId: 'q-club1' }),
    ),
  );
  await screen.findByRole('button', { name: 'Refresh' });
});
