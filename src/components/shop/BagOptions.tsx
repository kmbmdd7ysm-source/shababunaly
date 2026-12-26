import { useState } from 'react';
import { cartKey, useCart, type CartItem } from '../../context/CartContext';
import { useLanguage } from '../../context/LanguageContext';
import { useWishlist } from '../../hooks/useWishlist';
import { useCommerce } from '../../context/CommerceContext';
import { useCatalog } from '../../context/CatalogContext';
import { reviewCart } from '../../utils/cartReview';
import './bag-options.css';

export default function BagOptions({ item }: { item: CartItem }) {
  const { items, replaceItems, removeItem } = useCart();
  const { getProduct, capabilities } = useCatalog();
  const { format } = useCommerce();
  const { lang, pick } = useLanguage();
  const wishlist = useWishlist();
  const [choice, choose] = useState('');
  const product = getProduct(String(item.slug || ''));
  if (
    !product ||
    item.type !== 'product' ||
    item.designId ||
    item.configuration ||
    product.legacyLha
  )
    return null;
  const mode = item.purchaseMode === 'wholesale' ? 'wholesale' : 'retail';
  const remaining = items.filter((line) => line.key !== item.key);
  const options = capabilities.cart
    ? (product.variants ?? []).flatMap((v) => {
        if (
          !v.sku ||
          v.sku === item.sku ||
          v.quoteOnly ||
          v.displayOnly ||
          remaining.some((line) => line.sku === v.sku)
        )
          return [];
        const price = Number(mode === 'retail' ? v.unitPrice : v.wholesalePrice);
        if (!(price > 0)) return [];
        const replacement = {
          ...item,
          key: cartKey('product', item.id, [v.color, v.size, mode].join('-')),
          sku: String(v.sku),
          ...(product.revision ? { productRevision: product.revision } : {}),
          size: v.size,
          color: v.color,
          price,
          reservationAvailable: v.availabilityState === 'preorder',
        };
        const line = reviewCart([replacement, ...remaining], [product])[0];
        if (!line || line.unavailable || remaining.some((other) => other.key === line.key))
          return [];
        const color = product.colors?.find((entry) => entry.key === v.color);
        const name =
          color?.name && typeof color.name === 'object'
            ? String(Reflect.get(color.name, lang) || v.color || '')
            : String(v.color || '');
        return [
          {
            line,
            label: [
              name,
              v.size === 'OS' ? '' : String(v.size || ''),
              format(price, lang),
              line.reservationAvailable ? pick({ en: 'Reservation', ar: 'حجز' }) : '',
            ]
              .filter(Boolean)
              .join(' · '),
          },
        ];
      })
    : [];
  const next = options.find((o) => o.line.sku === choice);
  return (
    <div className="bag-options">
      {options.length > 0 && (
        <details>
          <summary>{pick({ en: 'Change size or color', ar: 'تغيير المقاس أو اللون' })}</summary>
          <select
            aria-label={pick({ en: 'Size and color', ar: 'المقاس واللون' })}
            value={next ? choice : ''}
            onChange={(e) => choose(e.target.value)}
          >
            <option value="">{pick({ en: 'Choose an option', ar: 'اختر البديل' })}</option>
            {options.map((o) => (
              <option key={o.line.sku} value={o.line.sku}>
                {o.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!next}
            onClick={() => {
              if (next)
                replaceItems(
                  items.map((line) =>
                    line.key === item.key
                      ? {
                          ...next.line,
                          lineId: crypto.randomUUID(),
                          updatedAt: new Date().toISOString(),
                        }
                      : line,
                  ),
                );
            }}
          >
            {pick({ en: 'Update bag', ar: 'تحديث السلة' })}
          </button>
        </details>
      )}
      <button
        type="button"
        onClick={() => {
          if (!wishlist.has(item.id)) wishlist.toggle(item.id);
          removeItem(item.key);
        }}
      >
        {pick({ en: 'Save for later', ar: 'احفظه لوقت لاحق' })}
      </button>
    </div>
  );
}
