import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ProductCard from '../../src/components/shop/ProductCard';
import { psdProducts } from '../../src/data/psdProducts';
import { browseProducts } from '../../src/utils/productRotation';

const session = vi.hoisted(() => ({ lang: 'en', addItem: vi.fn(), toggle: vi.fn() }));
vi.mock('../../src/context/LanguageContext', () => ({
  useLanguage: () => ({
    lang: session.lang,
    pick: (text) => (typeof text === 'string' ? text : text?.[session.lang]),
    t: { a11y: { addWishlist: 'Save design', removeWishlist: 'Remove design' } },
  }),
}));
vi.mock('../../src/context/CartContext', async (load) => ({
  ...(await load()),
  useCart: () => ({ addItem: session.addItem }),
}));
vi.mock('../../src/context/CatalogContext', () => ({
  useCatalog: () => ({ capabilities: { cart: true }, isLowStock: () => false }),
}));
vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({ countryCode: 'LY', format: (n) => n.toFixed(2) + ' USD' }),
}));
vi.mock('../../src/hooks/useWishlist', () => ({
  useWishlist: () => ({ has: () => false, toggle: session.toggle }),
}));
afterEach(() => {
  session.lang = 'en';
});

// The catalog owns these design IDs, color images and size SKUs. Only the
// current offer prices below are fixtures, including a distinct last size.
const offer = (p, price = 15) => ({
  ...p,
  price,
  variants: p.variants.map((v) => ({
    ...v,
    inventoryTracking: false,
    availabilityState: 'preorder',
    unitPrice: v.sku === 'SH-PSD-COT-06-XXL' ? 24.5 : price,
  })),
});
const printed = offer(psdProducts.find((p) => p.id === 'psd-d01'));
const cotton = offer(
  psdProducts.find((p) => p.id === 'psd-cotton'),
  21,
);
function show(product) {
  render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<ProductCard product={product} eager />} />
        <Route path="/shop/clothing/boxer-briefs" element={<h1>Design directory</h1>} />
      </Routes>
    </MemoryRouter>,
  );
  return screen.getByRole('article');
}
const imagesOf = (card) =>
  Array.from(card.querySelectorAll('img'), (img) => new URL(img.src).pathname);

it.each([
  ['en', 'All designs'],
  ['ar', 'كل التصاميم'],
])('links a grouped PSD collection to all designs in %s', (lang, label) => {
  session.lang = lang;
  const [group] = browseProducts(
    psdProducts.map((p) => offer(p)),
    'all-designs',
  );
  expect(group.styleOptions).toHaveLength(psdProducts.length);
  const card = within(show(group));
  expect(card.queryByRole('combobox')).not.toBeInTheDocument();
  const link = card.getByRole('link', { name: label });
  expect(link).toHaveAttribute('href', '/shop/clothing/boxer-briefs');
  fireEvent.click(link);
  expect(screen.getByRole('heading', { name: 'Design directory' })).toBeVisible();
  expect(session.addItem).not.toHaveBeenCalled();
});

it('keeps the picker at twenty styles and removes stale hover art on a single-view style', () => {
  const options = psdProducts.slice(0, 19).map((p) => offer(p));
  const withHover = { ...cotton, hoverImage: cotton.colors[1].image };
  const card = show({ ...withHover, styleOptions: [withHover, ...options] });
  const picker = screen.getByRole('combobox', { name: 'Choose style · ' + cotton.name.en });
  expect(within(picker).getAllByRole('option')).toHaveLength(20);
  expect(imagesOf(card)).toEqual([
    '/images/products/psd/cot-01.webp',
    '/images/products/psd/cot-02.webp',
  ]);
  fireEvent.change(picker, { target: { value: printed.id } });
  expect(card).toHaveAttribute('data-product-id', 'psd-d01');
  expect(imagesOf(card)).toEqual(['/images/products/psd/d01.webp']);
  expect(screen.getByText('15.00 USD')).toBeVisible();
  expect(screen.getByRole('img')).toHaveAccessibleName(printed.name.en);
  expect(screen.getAllByRole('link', { name: printed.name.en })).toHaveLength(2);
  for (const link of screen.getAllByRole('link'))
    expect(link).toHaveAttribute('href', '/products/psd-boxer-briefs-d01');
  fireEvent.click(screen.getByRole('button', { name: 'Save design' }));
  expect(session.toggle).toHaveBeenCalledExactlyOnceWith('psd-d01');
  fireEvent.change(picker, { target: { value: cotton.id } });
  expect(imagesOf(card)).toEqual([cotton.image, withHover.hoverImage]);
  expect(screen.queryByText('15.00 USD')).not.toBeInTheDocument();
});

it('reserves the last cotton color and size with the selected SKU, image, URL and exact offer price', () => {
  show({ ...printed, styleOptions: [printed, cotton] });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: cotton.id } });
  expect(screen.getByText('21.00 USD')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Choose reservation' }));
  const sheet = within(screen.getByRole('dialog', { name: cotton.name.en }));
  fireEvent.click(sheet.getByRole('radio', { name: 'Purple' }));
  fireEvent.click(sheet.getByRole('radio', { name: 'XXL' }));
  expect(sheet.getByText('24.50 USD')).toBeVisible();
  const add = sheet.getByRole('button', { name: 'Order by reservation' });
  fireEvent.click(add);
  expect(add).toBeDisabled();
  fireEvent.click(add);
  expect(session.addItem).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      id: 'psd-cotton',
      key: 'product:psd-cotton:purple-XXL-retail',
      sku: 'SH-PSD-COT-06-XXL',
      size: 'XXL',
      color: 'purple',
      quantity: 1,
      price: 24.5,
      retailPrice: 24.5,
      image: '/images/products/psd/cot-06.webp',
      href: '/products/psd-boxer-briefs-cotton?color=purple',
      reservationAvailable: true,
      inventoryTracking: false,
    }),
  );
});

it('uses a slug then a stable ID for unnamed preview styles without keeping a prior purchase action', () => {
  const pending = { id: 'preview', slug: 'awaiting-art', displayOnly: true, price: 0 };
  const missing = { id: 'pending-approval', displayOnly: true, price: 0 };
  show({ ...printed, styleOptions: [printed, pending, missing] });
  const picker = screen.getByRole('combobox');
  expect(within(picker).getByRole('option', { name: 'awaiting-art' })).toHaveValue('preview');
  expect(within(picker).getByRole('option', { name: 'pending-approval' })).toHaveValue(
    'pending-approval',
  );
  fireEvent.change(picker, { target: { value: 'preview' } });
  expect(screen.queryByRole('button', { name: 'Choose reservation' })).not.toBeInTheDocument();
  expect(screen.getByRole('article')).toHaveAttribute('data-product-id', 'preview');
  expect(screen.getByText('Stock pending')).toBeVisible();
  expect(screen.queryByText(printed.name.en, { selector: 'a' })).not.toBeInTheDocument();
  expect(session.addItem).not.toHaveBeenCalled();
});
