import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import ProductCard from '../../src/components/shop/ProductCard';
import { basketballShoes } from '../../src/data/basketballShoes';
import { psdProducts } from '../../src/data/psdProducts';
import { cardKey, cardUrl } from '../../src/utils/productCards';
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
function show(...products) {
  render(
    <MemoryRouter>
      {products.map((product) => (
        <ProductCard key={cardKey(product)} product={product} eager />
      ))}
    </MemoryRouter>,
  );
  return screen.getAllByRole('article');
}
const imagesOf = (card) =>
  Array.from(card.querySelectorAll('img'), (img) => new URL(img.src).pathname);

const cottonCards = browseProducts([cotton], 'all-designs');
const purple = cottonCards.find((card) => card.listingColor === 'purple');

it.each([
  ['en', 'Purple'],
  ['ar', 'بنفسجي'],
])('links every photographed PSD design and cotton colour directly in %s', (lang, label) => {
  session.lang = lang;
  const cards = browseProducts(
    psdProducts.map((p) => offer(p)),
    'all-designs',
  );
  const expected = psdProducts.flatMap((p) =>
    p.id === cotton.id
      ? p.colors.map((c) => '/products/' + p.slug + '?color=' + c.key)
      : ['/products/' + p.slug],
  );
  expect(cards.map(cardUrl).sort()).toEqual(expected.sort());
  expect(cottonCards).toHaveLength(6);
  const [card] = show(purple);
  expect(card).toHaveAttribute('data-color', 'purple');
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  const name = cotton.name[lang] + ' · ' + label;
  const links = screen.getAllByRole('link', { name });
  expect(links).toHaveLength(2);
  for (const link of links)
    expect(link).toHaveAttribute('href', '/products/psd-boxer-briefs-cotton?color=purple');
  expect(screen.getByRole('img')).toHaveAccessibleName(name);
  expect(imagesOf(card)).toEqual(['/images/products/psd/cot-06.webp']);
  expect(session.addItem).not.toHaveBeenCalled();
});

it('keeps each print on its own card without leaking another colour’s hover image or price', () => {
  const withHover = { ...cotton, hoverImage: cotton.colors[1].image };
  const cards = browseProducts([withHover, printed], 'printed');
  expect(cards).toHaveLength(7);
  const articles = show(...cards);
  const print = articles.find((card) => card.dataset.productId === printed.id);
  expect(imagesOf(print)).toEqual(['/images/products/psd/d01.webp']);
  expect(within(print).getByText('15.00 USD')).toBeVisible();
  expect(within(print).getByRole('img')).toHaveAccessibleName(printed.name.en);
  const links = within(print).getAllByRole('link', { name: printed.name.en });
  expect(links).toHaveLength(2);
  for (const link of links) expect(link).toHaveAttribute('href', '/products/psd-boxer-briefs-d01');
  fireEvent.click(within(print).getByRole('button', { name: 'Save design' }));
  expect(session.toggle).toHaveBeenCalledExactlyOnceWith('psd-d01');
  for (const color of cotton.colors) {
    const card = articles.find((article) => article.dataset.color === color.key);
    expect(imagesOf(card)).toEqual([color.image]);
    expect(within(card).getByText('21.00 USD')).toBeVisible();
    expect(within(card).queryByText('15.00 USD')).not.toBeInTheDocument();
  }
});

it('keeps all three Converse editions separately accessible even when two share a model', () => {
  const styles = basketballShoes.filter((p) => p.brand === 'Converse').map((p) => offer(p, 135));
  const cards = browseProducts(styles, 'footwear');
  expect(cards.map((p) => p.sourceSku).sort()).toEqual(['167937C', '169085C', '171227C']);
  const articles = show(...cards);
  expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  for (const style of styles) {
    const card = articles.find((a) => a.dataset.productId === style.id);
    expect(imagesOf(card)).toEqual([style.image, style.hoverImage]);
    const links = within(card).getAllByRole('link', { name: style.name.en });
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toHaveAttribute('href', '/products/' + style.slug);
    expect(within(card).getByText(style.name.en.split("'")[1])).toBeVisible();
    expect(within(card).getByRole('button', { name: 'Choose reservation' })).toBeEnabled();
  }
});

it('reserves the last cotton color and size with the selected SKU, image, URL and exact offer price', () => {
  show(purple);
  expect(screen.getByText('21.00 USD')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Choose reservation' }));
  const sheet = within(screen.getByRole('dialog', { name: cotton.name.en }));
  expect(sheet.queryByRole('radiogroup', { name: 'Colour' })).not.toBeInTheDocument();
  expect(sheet.getAllByRole('radio')).toHaveLength(cotton.sizes.length);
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

it('keeps a pending preview separate from the reservable print without leaking a purchase action', () => {
  const pending = {
    id: 'preview',
    slug: 'awaiting-art',
    name: { en: 'Awaiting art' },
    displayOnly: true,
    price: 0,
  };
  const [live, preview] = show(printed, pending);
  expect(within(live).getByRole('button', { name: 'Choose reservation' })).toBeEnabled();
  expect(
    within(preview).queryByRole('button', { name: 'Choose reservation' }),
  ).not.toBeInTheDocument();
  expect(preview).toHaveAttribute('data-product-id', 'preview');
  expect(within(preview).getByText('Stock pending')).toBeVisible();
  expect(within(preview).queryByText(printed.name.en, { selector: 'a' })).not.toBeInTheDocument();
  for (const link of within(preview).getAllByRole('link'))
    expect(link).toHaveAttribute('href', '/products/awaiting-art');
  expect(session.addItem).not.toHaveBeenCalled();
});
