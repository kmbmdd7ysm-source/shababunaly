import type { ReactElement } from 'react';
import { useCallback, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useLanguage } from '../../context/LanguageContext';
import { useCart, cartKey } from '../../context/CartContext';
import { useCommerce } from '../../context/CommerceContext';
import { useCatalog } from '../../context/CatalogContext';
import { useWishlist } from '../../hooks/useWishlist';
import SmartImage from '../common/SmartImage';
import Price from '../common/Price';
import Icon from '../icons/Icon';
import ColorSwatch from '../common/ColorSwatch';
import QuickAddSheet from './QuickAddSheet';
import { getCompareAction } from '../../utils/productOptions';
import {
  getVariantPurchaseLimit,
  type ProductLike,
  type VariantLike,
} from '../../utils/productEligibility';
import type { LocaleText } from '../../types/i18n';
import { availabilityLabel, resolveAvailabilityState } from '../../domain/availability';
import '../../styles/design/phase2-commerce.css';

type CardColor = { key?: string; image?: string; name?: unknown; hex?: string };
type CardProduct = ProductLike & {
  displayOnly?: boolean;
  styleOptions?: CardProduct[];
  subcategory?: string;
  id?: string;
  slug?: string;
  price?: number;
  compareAt?: number | null;
  image?: string;
  hoverImage?: string;
  alt?: LocaleText;
  name?: LocaleText;
  brand?: string;
  colors?: CardColor[];
  inventoryVerified?: boolean;
  wholesalePrice?: number | null;
  largeEquipment?: boolean;
  newArrival?: boolean;
  bestSeller?: boolean;
  readyToShip?: boolean;
  reservationAvailable?: boolean;
  legacyLha?: boolean;
};

const asCardProduct = (product: unknown): CardProduct => (product || {}) as CardProduct;

export default function ProductCard({
  product,
  eager = false,
  displayColor = null,
}: {
  product: unknown;
  eager?: boolean;
  displayColor?: string | null;
}): ReactElement {
  const source = asCardProduct(product);
  const [styleId, setStyleId] = useState('');
  const styles = source.styleOptions || [];
  // Always switch the complete listing, including its link and quick-add data.
  const p = styles.find((option) => option.id === styleId) || source;
  const { t, pick, lang } = useLanguage();
  const common = (t.common || {}) as Record<string, string>;
  const a11y = (t.a11y || {}) as Record<string, string>;
  const { addItem } = useCart();
  const { countryCode } = useCommerce();
  const { isLowStock, capabilities } = useCatalog();
  const wishlist = useWishlist();
  const navigate = useNavigate();
  const [sheetOpen, setSheetOpen] = useState(false);
  // Cart updates re-render this card while the chosen option is being added.
  const closeSheet = useCallback(() => setSheetOpen(false), []);
  const [addState, setAddState] = useState<'idle' | 'adding' | 'added'>('idle');

  const stockPending = capabilities.cart && (p.displayOnly === true || p.legacyLha === true);
  const ordering = capabilities.cart && !stockPending;
  const availability = resolveAvailabilityState(p, { countryCode });
  const comingSoon = availability === 'COMING_SOON';
  const reservationAvailable = p.reservationAvailable === true;
  const soldOut = availability === 'OUT_OF_STOCK' && !reservationAvailable && p.quoteOnly !== true;
  const low = isLowStock(p) && p.inventoryVerified === true;
  const availabilityCopy = availabilityLabel(availability, lang === 'ar' ? 'ar' : 'en');
  const to = `/products/${String(p.slug || '')}${displayColor ? `?color=${encodeURIComponent(displayColor)}` : ''}`;
  const selectedColor = (p.colors || []).find((color) => color.key === displayColor);
  const image = selectedColor?.image || p.image;
  const action = getCompareAction(p);
  const onSale = Boolean(!p.quoteOnly && p.compareAt && Number(p.compareAt) > Number(p.price || 0));

  const runPrimaryAction = () => {
    if (
      (!ordering && action.type !== 'quote') ||
      comingSoon ||
      soldOut ||
      action.type === 'unavailable'
    )
      return;
    if (action.type === 'quote') {
      navigate(`/teams-wholesale?product=${encodeURIComponent(String(p.slug || ''))}#team-quote`);
      return;
    }
    if (action.type === 'choose-options') {
      setSheetOpen(true);
      return;
    }
    const variant = action.variant;
    if (!variant) return;
    const unitPrice = Number(variant.unitPrice ?? p.price);
    setAddState('adding');
    addItem({
      key: cartKey('product', String(p.id || ''), `${variant.color}-${variant.size}-retail`),
      type: 'product',
      id: String(p.id || ''),
      slug: String(p.slug || ''),
      name: p.name,
      image: String(image || ''),
      price: unitPrice,
      retailPrice: unitPrice,
      wholesalePrice:
        Number((variant as { wholesalePrice?: number }).wholesalePrice ?? p.wholesalePrice ?? 0) ||
        null,
      size: String(variant.size || ''),
      color: String(variant.color || ''),
      sku: String(variant.sku || ''),
      maxStock: getVariantPurchaseLimit(variant as VariantLike),
      inventoryTracking: variant.inventoryTracking !== false,
      inventoryPoolKey: variant.inventoryPoolKey ? String(variant.inventoryPoolKey) : undefined,
      inventoryPoolStock: Number.isFinite(Number(variant.inventoryPoolStock))
        ? Number(variant.inventoryPoolStock)
        : undefined,
      href: to,
      quantity: 1,
      purchaseMode: 'retail',
      readyToShip: variant.readyToShip === true,
      reservationAvailable: variant.availabilityState === 'preorder',
      customizable: p.customizable === true,
      madeInUSA:
        p.madeInUSA === true && p.claimVerified === true && Boolean(p.claimEvidenceReference),
      largeEquipment: p.largeEquipment === true,
      deliveryProfile: reservationAvailable ? 'custom' : p.readyToShip ? 'ready' : 'standard',
    });
    window.setTimeout(() => {
      setAddState('added');
      window.setTimeout(() => setAddState('idle'), 900);
    }, 140);
  };

  const primaryBadge = comingSoon
    ? null
    : stockPending
      ? pick({ en: 'Stock pending', ar: 'بانتظار التوفر' })
      : p.displayOnly
        ? pick({ en: 'Preview', ar: 'للعرض' })
        : soldOut
          ? availabilityCopy.label
          : !ordering && reservationAvailable
            ? pick({ en: 'Preview', ar: 'للعرض' })
            : reservationAvailable
              ? pick({ en: 'Available by reservation', ar: 'متوفر بالحجز' })
              : availability === 'READY_TO_SHIP'
                ? availabilityCopy.label
                : p.newArrival
                  ? pick({ en: 'New', ar: 'جديد' })
                  : p.bestSeller
                    ? pick({ en: 'Popular', ar: 'رائج' })
                    : onSale
                      ? pick({ en: 'Sale', ar: 'تخفيض' })
                      : low
                        ? pick({ en: 'Limited', ar: 'كمية محدودة' })
                        : null;

  const actionLabel = reservationAvailable
    ? action.type === 'choose-options'
      ? pick({ en: 'Choose reservation', ar: 'اختر للحجز' })
      : pick({ en: 'Order by reservation', ar: 'اطلب بالحجز' })
    : action.type === 'choose-options'
      ? pick({ en: 'Choose options', ar: 'اختر الخيارات' })
      : action.type === 'quote'
        ? pick({ en: 'Request price', ar: 'اطلب السعر' })
        : common.quickAdd || pick({ en: 'Quick add', ar: 'إضافة سريعة' });

  return (
    <article className="s2-product-card" data-product-id={String(p.id || '')}>
      <div className="s2-product-card__media">
        <Link
          to={to}
          className="s2-product-card__media-link"
          aria-label={String(pick((p.name || '') as LocaleText) || '')}
        >
          <SmartImage
            src={String(image || '')}
            alt={String(pick((p.alt || p.name || '') as LocaleText) || '')}
            width={900}
            height={1125}
            sizes="(min-width: 1200px) 25vw, (min-width: 760px) 33vw, 50vw"
            className="s2-product-card__image s2-product-card__image--main"
            eager={eager}
          />
          {p.hoverImage ? (
            <SmartImage
              src={String(p.hoverImage)}
              alt=""
              width={900}
              height={1125}
              sizes="(min-width: 1200px) 25vw, (min-width: 760px) 33vw, 50vw"
              className="s2-product-card__image s2-product-card__image--hover"
            />
          ) : null}
        </Link>

        {primaryBadge ? <span className="s2-product-card__badge">{primaryBadge}</span> : null}

        <button
          type="button"
          className={`s2-product-card__wish${wishlist.has(String(p.id || '')) ? ' is-active' : ''}`}
          aria-pressed={wishlist.has(String(p.id || ''))}
          aria-label={wishlist.has(String(p.id || '')) ? a11y.removeWishlist : a11y.addWishlist}
          onClick={() => wishlist.toggle(String(p.id || ''))}
        >
          <Icon name="heart" size={20} />
        </button>

        {(ordering || action.type === 'quote') &&
        !comingSoon &&
        !soldOut &&
        action.type !== 'unavailable' ? (
          <button
            type="button"
            className={`s2-product-card__quick${addState === 'added' ? ' is-added' : ''}`}
            onClick={runPrimaryAction}
            disabled={addState === 'adding'}
            aria-label={actionLabel}
          >
            <Icon name={addState === 'added' ? 'check' : 'plus'} size={18} />
            <span>
              {addState === 'added' ? pick({ en: 'Added', ar: 'تمت الإضافة' }) : actionLabel}
            </span>
          </button>
        ) : null}
      </div>

      <div className="s2-product-card__body">
        <div className="s2-product-card__title-row">
          <Link to={to} className="s2-product-card__name">
            {pick((p.name || '') as LocaleText)}
          </Link>
          {comingSoon ? (
            <span className="s2-product-card__price s2-product-card__price--soon">
              {pick({ en: 'Coming soon', ar: 'قريباً' })}
            </span>
          ) : p.quoteOnly ? (
            <span className="s2-product-card__price">
              {pick({ en: 'Price on request', ar: 'السعر عند الطلب' })}
            </span>
          ) : (
            <Price
              amount={Number(p.price) || 0}
              compareAt={p.compareAt == null ? null : Number(p.compareAt)}
              size="sm"
            />
          )}
        </div>
        <div className="s2-product-card__subrow">
          <span>{String(p.brand || 'Shababuna')}</span>
          {styles.length > 1 && source.subcategory === 'boxer-briefs' && styles.length > 20 ? (
            <Link className="s2-style-picker" to="/shop/clothing/boxer-briefs">
              {pick({ en: 'All designs', ar: 'كل التصاميم' })}
            </Link>
          ) : styles.length > 1 ? (
            <label className="s2-style-picker">
              {pick({ en: styles.length + ' styles', ar: styles.length + ' خيارات' })}
              <Icon name="chevron" size={16} />
              <select
                aria-label={
                  pick({ en: 'Choose style', ar: 'اختر التصميم' }) +
                  ' · ' +
                  pick((p.name || '') as LocaleText)
                }
                value={p.id}
                onChange={(event) => setStyleId(event.target.value)}
              >
                {styles.map((style) => (
                  <option key={style.id} value={style.id}>
                    {pick((style.name || style.slug || style.id || '') as LocaleText)}
                  </option>
                ))}
              </select>
            </label>
          ) : (p.colors || []).length > 1 ? (
            <span
              role="img"
              className="s2-product-card__colors"
              aria-label={pick({
                en: `${p.colors?.length || 0} colours`,
                ar: `${p.colors?.length || 0} ألوان`,
              })}
            >
              {(p.colors || []).slice(0, 4).map((color) => (
                <ColorSwatch
                  key={String(color.key || color.hex || '')}
                  color={String(color.hex || '#777')}
                  className="s2-product-card__swatch"
                />
              ))}
              {(p.colors || []).length > 4 ? <small>+{(p.colors || []).length - 4}</small> : null}
            </span>
          ) : null}
        </div>
      </div>

      <QuickAddSheet
        key={p.id}
        product={p}
        initialColor={displayColor}
        open={sheetOpen && ordering}
        onClose={closeSheet}
      />
    </article>
  );
}
