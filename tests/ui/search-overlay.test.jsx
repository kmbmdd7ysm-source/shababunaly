import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, expect, test, vi } from 'vitest';
import { STORAGE_KEYS } from '../../src/config';
import { LanguageProvider } from '../../src/context/LanguageContext';
import SearchOverlay from '../../src/components/layout/SearchOverlay';

vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({
    products: ['Sky', 'Cloud'].map((color) => ({
      id: color,
      slug: 'fixture-' + color.toLowerCase(),
      name: { en: 'Kobe ' + color, ar: 'كوبي ' + color },
      quoteOnly: true,
      category: 'footwear',
      image: '/fixture.png',
    })),
  }),
}));
vi.mock('../../src/utils/analytics', () => ({ trackEvent: vi.fn() }));

function SearchScreen() {
  const location = useLocation();
  const [open, setOpen] = useState(true);
  return (
    <>
      <SearchOverlay open={open} onClose={() => setOpen(false)} />
      <output data-testid="destination">{location.pathname + location.search}</output>
    </>
  );
}

afterEach(() => {
  localStorage.removeItem(STORAGE_KEYS.language);
  window.history.replaceState(null, '', '/');
});

async function search(lang = 'en') {
  localStorage.setItem(STORAGE_KEYS.language, lang);
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/shop']}>
      <LanguageProvider>
        <SearchScreen />
      </LanguageProvider>
    </MemoryRouter>,
  );
  const input = screen.getByRole('combobox');
  await user.type(input, 'Kobe');
  const options = screen.getAllByRole('option');
  expect(options).toHaveLength(2);
  return { user, input, options };
}

function expectDestination(path) {
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByTestId('destination').textContent).toBe(path);
}

test.each([
  ['en', 'View all'],
  ['ar', 'عرض الكل'],
])('View all shows the full query after hovering a suggestion (%s)', async (lang, label) => {
  const { user, options } = await search(lang);
  await user.hover(options[0].querySelector('button'));
  expect(options[0]).toHaveAttribute('aria-selected', 'true');
  await user.click(screen.getByRole('button', { name: label }));
  expectDestination('/search?q=Kobe');
});

test('keyboard activation of View all ignores the highlighted option', async () => {
  const { user, options } = await search();
  await user.keyboard('{ArrowDown}');
  expect(options[0]).toHaveAttribute('aria-selected', 'true');
  const all = screen.getByRole('button', { name: 'View all' });
  all.focus();
  await user.keyboard('{Enter}');
  expectDestination('/search?q=Kobe');
});

test('Enter in the search box still opens the selected suggestion', async () => {
  const { user, input, options } = await search();
  await user.keyboard('{ArrowDown}{ArrowDown}');
  expect(input).toHaveAttribute('aria-activedescendant', options[1].id);
  expect(options[1]).toHaveAttribute('aria-selected', 'true');
  await user.keyboard('{Enter}');
  expectDestination('/products/fixture-cloud');
});

test('changing the query clears the old active suggestion before submitting', async () => {
  const { user, input } = await search();
  await user.keyboard('{ArrowDown}');
  expect(input).toHaveAttribute('aria-activedescendant');
  await user.keyboard(' Sky');
  expect(input).not.toHaveAttribute('aria-activedescendant');
  await user.keyboard('{Enter}');
  expectDestination('/search?q=Kobe%20Sky');
});
