import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import QuickAddSheet from '../../src/components/shop/QuickAddSheet';
import { STORAGE_KEYS } from '../../src/config';
import { CartProvider, useCart } from '../../src/context/CartContext';
import { storeProducts } from '../../src/context/CatalogContext';
import { LanguageProvider } from '../../src/context/LanguageContext';
import { basketballShoes } from '../../src/data/basketballShoes';
import { compressionProducts } from '../../src/data/compressionProducts';
import ProductPage from '../../src/pages/ProductPage';

const catalog = vi.hoisted(() => ({ products: [] }));
vi.mock('../../src/context/CatalogContext', async (original) => ({
  ...(await original()),
  useCatalog: () => ({
    products: catalog.products,
    status: 'ready',
    getProduct: (slug) => catalog.products.find((p) => p.slug === slug),
    relatedProducts: () => [],
    isLowStock: () => false,
    capabilities: { cart: true, checkout: true },
  }),
}));
vi.mock('../../src/context/AuthContext', () => ({
  useAuth: () => ({ user: null, loading: false }),
}));
vi.mock('../../src/context/CommerceContext', () => ({
  useCommerce: () => ({
    countryCode: 'LY',
    usdToLydRate: 9,
    rateReady: true,
    format: (n) => n.toFixed(2) + ' USD',
  }),
}));

function list(product, price) {
  catalog.products = storeProducts(
    [product],
    product.variants.map(({ sku, size, color }) => ({
      sku,
      size,
      color,
      slug: product.slug,
      price,
      preorder: true,
      available: null,
    })),
  );
  return catalog.products[0];
}
function CartLines() {
  const { items, hydrated } = useCart();
  if (!hydrated) return null;
  return <output data-testid="lines">{JSON.stringify(items)}</output>;
}
function cart() {
  return JSON.parse(screen.getByTestId('lines').textContent);
}
function view(product, { color, onClose } = {}) {
  const path = '/products/' + product.slug + (color ? '?color=' + color : '');
  return (
    <MemoryRouter initialEntries={[path]}>
      <LanguageProvider>
        <CartProvider>
          <CartLines />
          {onClose ? (
            <QuickAddSheet product={product} open onClose={onClose} />
          ) : (
            <Routes>
              <Route path="/products/:slug" element={<ProductPage />} />
            </Routes>
          )}
        </CartProvider>
      </LanguageProvider>
    </MemoryRouter>
  );
}
afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
describe.each(['en', 'ar'])('Reservation option identity (%s)', (lang) => {
  const reserve = lang === 'ar' ? 'اطلب بالحجز' : 'Order by reservation';
  it('keeps the EU half size selected when refreshed and adds the matching women’s SKU', async () => {
    localStorage.setItem(STORAGE_KEYS.language, lang);
    const shoe = basketballShoes.find((p) => p.sourceSku === 'FZ1517-600');
    const page = render(view(list(shoe, 130)));
    await screen.findByTestId('lines');
    const size = () => screen.getByRole('button', { name: /^EU 40\.5\s*US W 9$/ });
    expect(size()).toHaveAttribute('data-eu', '40.5');
    fireEvent.click(size());
    page.rerender(view(list(shoe, 135)));
    expect(size()).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getAllByRole('button', { name: reserve })[0]);
    expect(cart()).toMatchObject([
      {
        sku: 'SH-BSH-FZ1517-600-S40P5',
        size: '40.5',
        color: 'Sport Red/White/College Navy',
        price: 135,
        image: '/images/products/sh-basketball/fz1517-600/01.webp',
        reservationAvailable: true,
        readyToShip: false,
        unavailable: false,
        quantity: 1,
      },
    ]);
  });
  it('portals quick add outside the card and uses only verified youth sizes', async () => {
    localStorage.setItem(STORAGE_KEYS.language, lang);
    const shoe = basketballShoes.find((p) => p.sourceSku === 'FV6097-300');
    const onClose = vi.fn();
    const page = render(view(list(shoe, 130), { onClose }));
    await screen.findByTestId('lines');
    const panel = screen.getByRole('dialog');
    expect(page.container).not.toContainElement(panel);
    const sheet = within(panel);
    expect(sheet.getAllByRole('radio')).toHaveLength(2);
    expect(sheet.getByRole('radio', { name: /^EU 39\s*US 6\.5Y$/ })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    const size = () => sheet.getByRole('radio', { name: /^EU 40\s*US 7Y$/ });
    expect(size()).toHaveAttribute('data-eu', '40');
    fireEvent.click(size());
    page.rerender(view(list(shoe, 135), { onClose }));
    expect(size()).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(sheet.getByRole('button', { name: reserve }));
    expect(cart()).toMatchObject([
      {
        sku: 'SH-BSH-FV6097-300-S40',
        size: '40',
        color: 'Lime Blast/Oil Green/Black/Hemp/Cacao Wow',
        image: '/images/products/sh-basketball/fv6097-300/01.webp',
        price: 135,
        quantity: 1,
        reservationAvailable: true,
        readyToShip: false,
        unavailable: false,
      },
    ]);
  });
  it('shows the missing chart warning only on white 101-3 and keeps apparel sizes literal', async () => {
    localStorage.setItem(STORAGE_KEYS.language, lang);
    const product = list(
      compressionProducts.find((p) => p.sku === 'SH-CMP-LS-101-3'),
      20,
    );
    render(view(product, { color: 'white' }));
    await screen.findByTestId('lines');
    const warning = lang === 'ar' ? /جدول المقاسات غير متوفر/ : /White 101-3 is by size request/;
    const general = lang === 'ar' ? /الصور للمرجع/ : /Photos are for reference/;
    expect(screen.getByText(warning)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: lang === 'ar' ? 'أسود' : 'Black' }));
    expect(screen.queryByText(warning)).toBeNull();
    expect(screen.getByText(general)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: lang === 'ar' ? 'أبيض' : 'White' }));
    expect(screen.getByText(warning)).toBeVisible();
    expect(screen.queryByText(general)).toBeNull();
    const medium = screen.getByRole('button', { name: 'M' });
    expect(medium).not.toHaveAttribute('data-eu');
    fireEvent.click(medium);
    fireEvent.click(screen.getAllByRole('button', { name: reserve })[0]);
    expect(cart()).toMatchObject([
      {
        sku: 'SH-CMP-LS-101-3-WHT-M',
        size: 'M',
        color: 'white',
        href: '/products/' + product.slug + '?color=white',
        reservationAvailable: true,
        unavailable: false,
      },
    ]);
  });
});
