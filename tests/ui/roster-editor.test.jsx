import { test, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import CustomizePage from '../../src/pages/AdvancedCustomizePage';

vi.mock('../../src/context/LanguageContext', () => ({
  useLanguage: () => ({ lang: 'en', pick: (item) => item.en ?? item, t: {} }),
}));
vi.mock('../../src/context/AuthContext', () => ({ useAuth: () => ({ user: null }) }));
vi.mock('../../src/context/CatalogContext', () => ({ useCatalog: () => ({ capabilities: {} }) }));
vi.mock('../../src/components/common/Seo', () => ({ default: () => null }));
vi.mock('../../src/components/custom/StudioStage', () => ({ default: () => null }));

function roster() {
  render(
    <MemoryRouter initialEntries={['/customize/advanced?type=game-set']}>
      <CustomizePage />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: /Roster/ }));
}
function fill(label, value) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
const review = () => screen.getByRole('button', { name: 'Continue to Review' });
const add = () => fireEvent.click(screen.getByRole('button', { name: /Add Player/ }));

test('empty draft rows stay editable without becoming submitted players', () => {
  roster();
  add();
  expect(screen.getAllByLabelText(/^Player name [0-9]/)).toHaveLength(2);
  expect(screen.getByText(/0 players/)).toBeVisible();
  fill('Player number 2', '07');
  expect(screen.getByLabelText('Player number 2')).toHaveValue('07');
  expect(screen.getByLabelText('Player name 2').closest('tr')).toHaveClass('invalid');
  expect(screen.getByLabelText('Player name 1').closest('tr')).not.toHaveClass('invalid');
  expect(review()).toBeDisabled();
  fill('Jersey size 2', 'M');
  fill('Player name 2', 'Sam');
  expect(review()).toBeEnabled();
  expect(screen.getByText(/1 players/)).toBeVisible();
  fireEvent.click(screen.getByLabelText('Remove player 1'));
  expect(screen.getByLabelText('Player name 1')).toHaveValue('Sam');
  add();
  fill('Player number 2', '07');
  fill('Player name 2', 'Jo');
  fill('Jersey size 2', 'L');
  expect(review()).toBeDisabled();
  fill('Player number 2', '08');
  expect(review()).toBeEnabled();
  fireEvent.click(review());
  fireEvent.click(screen.getByRole('button', { name: /Roster/ }));
  expect(screen.getByLabelText('Player name 2')).toHaveValue('Jo');
});

test.each([
  ['Print name', 'nova', 'NOVA'],
  ['Jersey size', 'L', 'L'],
  ['Shorts size', 'M', 'M'],
  ['Player number', '4x', '4'],
])('starting with %s keeps focus and partial data', (field, value, expected) => {
  roster();
  const label = field + ' 1';
  const input = screen.getByLabelText(label);
  input.focus();
  fill(label, value);
  expect(input).toHaveFocus();
  expect(screen.getByLabelText(label)).toHaveValue(expected);
  expect(review()).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Remove player 1'));
  expect(screen.getByLabelText(label)).toHaveValue('');
  expect(review()).toBeEnabled();
});
