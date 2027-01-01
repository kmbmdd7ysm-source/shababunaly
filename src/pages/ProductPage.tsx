import type { ReactElement } from 'react';
import type { CatalogProduct } from '../context/CatalogContext';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useParams, Link, useSearchParams } from 'react-router-dom';
import { browseProducts } from '../utils/productRotation';
import { useLanguage } from '../context/LanguageContext';
import { useCommerce } from '../context/CommerceContext';
import { useCart, type CartItem, cartKey } from '../context/CartContext';
import { useRecentlyViewed } from '../hooks/useRecentlyViewed';
import { trackEvent } from '../utils/analytics';
import Seo from '../components/common/Seo';
import { resolveProductMediaMode } from '../utils/productViewerTier';
import Breadcrumbs from '../components/common/Breadcrumbs';
import Price from '../components/common/Price';
import Badge from '../components/common/Badge';
import Modal from '../components/common/Modal';
import ShoeSize, { usSize } from '../components/shop/ShoeSize';
import ProductCard from '../components/shop/ProductCard';
import { cardKey } from '../utils/productCards';
import { useCatalog } from '../context/CatalogContext';
import { getCategory, getSubcategory } from '../data/categories';
import { getSizeGuide } from '../data/sizeGuide';
import LoadingScreen from '../components/common/LoadingScreen';
import NotFoundPage from './NotFoundPage';
import MediaLightbox from '../components/media/MediaLightbox';
import { useCompare } from '../context/CompareContext';
import { useWishlist } from '../hooks/useWishlist';
import Icon from '../components/icons/Icon';
import ColorSwatch from '../components/common/ColorSwatch';
import ProductMediaViewer from '../components/product/ProductMediaViewer';
import '../styles/domain-shop.css';
import { getVariantPurchaseLimit, isVariantPurchasable } from '../utils/productEligibility';
import '../styles/catalog.css';
import '../styles/domain-misc.css';
import '../styles/product-experience.css';
import SizeGuideTable from '../components/product/SizeGuideTable';

type ColorEntry = {
  key: string;
  hex?: string;
  name?: { en?: string; ar?: string };
  image?: string;
  gallery?: string[];
};
type SizeEntry = string;
type VariantEntry = Record<string, unknown> & {
  color?: string;
  size?: string;
  stock?: number;
  inventoryTracking?: boolean;
  unitPrice?: number;
  wholesalePrice?: number | null;
  wholesaleMin?: number | null;
  compareAt?: number | null;
  sku?: string;
};

const asColors = (product: CatalogProduct | undefined): ColorEntry[] =>
  Array.isArray(product?.colors) ? (product.colors as ColorEntry[]) : [];
const asSizes = (product: CatalogProduct | undefined): SizeEntry[] =>
  Array.isArray(product?.sizes) ? (product.sizes as SizeEntry[]).map(String) : [];
const asVariants = (product: CatalogProduct | undefined): VariantEntry[] =>
  Array.isArray(product?.variants) ? (product.variants as VariantEntry[]) : [];
const asGallery = (product: CatalogProduct | undefined): string[] =>
  Array.isArray(product?.gallery) ? (product.gallery as string[]).map(String) : [];

const asFeatureList = (product: CatalogProduct | undefined, lang: string): string[] => {
  const value = product?.features;
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (value && typeof value === 'object') {
    const localized = value as Record<string, unknown>;
    const selected = localized[lang] ?? localized.en ?? localized.ar;
    return Array.isArray(selected) ? selected.map(String).filter(Boolean) : [];
  }
  return [];
};

export default function ProductPage(): ReactElement {
  const { slug } = useParams();
  const {
    getProduct,
    relatedProducts,
    isLowStock,
    capabilities,
    status: catalogStatus,
    error: catalogError,
  } = useCatalog();
  const [searchParams, setSearchParams] = useSearchParams();
  const { t, pick, lang } = useLanguage();
  const productCopy = (t.product || {}) as Record<string, string>;
  const common = (t.common || {}) as Record<string, string>;
  const nav = (t.nav || {}) as Record<string, string>;
  const badge = (t.badge || {}) as Record<string, string>;
  const { countryCode } = useCommerce();
  const { addItem } = useCart();
  const wishlist = useWishlist();
  const compare = useCompare();
  const { record } = useRecentlyViewed();
  const product = slug ? getProduct(String(slug)) : undefined;

  const requestedColor = searchParams.get('color');
  const [color, setColor] = useState('');
  const [size, setSize] = useState('');
  const [purchaseMode, setPurchaseMode] = useState('retail');
  const [qty, setQty] = useState(1);
  const quantityInput = useRef<HTMLInputElement>(null);
  const [activeImg, setActiveImg] = useState(0);
  const [guideOpen, setGuideOpen] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [error, setError] = useState('');
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    if (!product) return;
    record(product.id);
    trackEvent('view_item', {
      item_id: product.id,
      item_name: pick(product.name as { en?: string; ar?: string }),
    });
    const colors = asColors(product);
    const sizes = asSizes(product);
    const scoped = product.collection === 'psd' || product.collection === 'compression';
    const initialColor =
      requestedColor && (scoped || colors.some((c) => c.key === requestedColor))
        ? requestedColor
        : String(colors[0]?.key || '');
    setColor(initialColor);
    setSize(sizes.length === 1 ? String(sizes[0] || '') : '');
    setPurchaseMode('retail');
    setQty(1);
    setActiveImg(0);
    setError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
  }, [slug, product?.id, product?.revision, requestedColor]);

  /* Verified photography and a concept plate need different stage treatments:
     a photograph shot on white should read as a print laid on the stage, a
     transparent plate should read as a drawing floating in the light. */
  const mediaMode = resolveProductMediaMode(product);

  const gallery = useMemo(() => {
    if (!product) return [] as string[];
    const colors = asColors(product);
    const selected = colors.find((entry) => entry.key === color);
    const scoped = (selected ?? colors[0])?.gallery;
    if (scoped?.length) return scoped;
    return [
      selected?.image || product.image,
      ...colors.map((entry) => entry.image).filter(Boolean),
      product.hoverImage,
      ...asGallery(product),
    ]
      .filter(Boolean)
      .map(String)
      .filter((src, index, list) => list.indexOf(src) === index);
  }, [product, color]);

  if (!product)
    return catalogStatus === 'static' && !catalogError ? <LoadingScreen /> : <NotFoundPage />;

  const colors = asColors(product);
  const sizes = asSizes(product);
  const variants = asVariants(product);
  // A removed swatch must not select the only remaining colour on an old link.
  const colorRemoved = !!color && !colors.some((entry) => entry.key === color);
  const needsColor = colors.length > 1 || colorRemoved;
  const needsSize = !(sizes.length === 1 && sizes[0] === 'OS');
  const matchedVariant =
    variants.find(
      (variant) =>
        (!needsColor || variant.color === color) && (!needsSize || variant.size === size),
    ) || null;
  const stockForSize = (requestedSize: string) => {
    const matching = variants.filter(
      (variant) => variant.size === requestedSize && (!needsColor || variant.color === color),
    );
    if (matching.some((variant) => variant.inventoryTracking === false))
      return Number.POSITIVE_INFINITY;
    return matching.reduce((sum, variant) => sum + Number(variant.stock || 0), 0);
  };

  const reservationAvailable = matchedVariant
    ? matchedVariant.availabilityState === 'preorder'
    : product.reservationAvailable === true;
  const stockPending =
    capabilities.cart && (product.displayOnly === true || product.legacyLha === true);
  const browsing = !capabilities.cart || stockPending;
  const comingSoon = product.comingSoon === true || product.status === 'coming_soon';
  const soldOut =
    !stockPending &&
    product.displayOnly !== true &&
    product.quoteOnly !== true &&
    !comingSoon &&
    !reservationAvailable &&
    (product.available === false || product.availability === 'sold-out');
  const isLha = product.legacyLha === true || String(product.brand || '').toUpperCase() === 'LHA';
  const low = isLowStock(product);
  const quoteOnly = product.quoteOnly === true;
  const isWholesale = purchaseMode === 'wholesale';
  const wholesaleMinimum = Number(
    matchedVariant?.wholesaleMin || product.wholesaleMin || product.minimumOrder || 1,
  );
  const minQuantity = isWholesale ? wholesaleMinimum : 1;
  const retailPrice = Number(matchedVariant?.unitPrice ?? product.price);
  const wholesalePrice = Number(
    matchedVariant?.wholesalePrice ?? product.wholesalePrice ?? retailPrice,
  );
  const activePrice = isWholesale && wholesalePrice > 0 ? wholesalePrice : retailPrice;
  const activeCompareAt = !isWholesale
    ? Number(matchedVariant?.compareAt ?? product.compareAt ?? 0) || null
    : null;
  const onSale = Boolean(activeCompareAt && activeCompareAt > activePrice);
  const maxStock = getVariantPurchaseLimit(matchedVariant);
  const isLibya = countryCode === 'LY';
  const showReady =
    isLibya &&
    !reservationAvailable &&
    (product.readyToShip || matchedVariant?.readyToShip === true);

  const cat = getCategory(String(product.category || ''));
  const sub = getSubcategory(String(product.category || ''), String(product.subcategory || ''));
  const crumbs = [
    { label: nav.shop || 'Shop', to: '/shop' },
    ...(cat ? [{ label: pick(cat.name), to: `/shop/${product.category}` }] : []),
    ...(sub
      ? [{ label: pick(sub.name), to: `/shop/${product.category}/${product.subcategory}` }]
      : []),
    { label: pick(product.name as { en?: string; ar?: string }) },
  ];

  const changeMode = (mode: string) => {
    setPurchaseMode(mode);
    setQty(mode === 'wholesale' ? wholesaleMinimum : 1);
    setError('');
  };

  const addToCart = () => {
    if (browsing || soldOut || comingSoon || quoteOnly || adding) return;
    if (needsColor && (!color || colorRemoved)) return setError(productCopy.chooseColor || '');
    if (needsSize && !size) {
      setError(productCopy.chooseSize || pick({ en: 'Choose a size', ar: 'اختر المقاس' }));
      const control = document.querySelector<HTMLButtonElement>('.pdx-sizes button:enabled');
      control?.focus({ preventScroll: true });
      control?.scrollIntoView({ block: 'center' });
      return;
    }
    if (!matchedVariant || !isVariantPurchasable(product, matchedVariant))
      return setError(common.outOfStock || '');
    if (!Number.isSafeInteger(qty)) {
      quantityInput.current?.reportValidity();
      return;
    }
    const tracked = matchedVariant.inventoryTracking !== false && !reservationAvailable;
    if (tracked && qty > maxStock) return setError(common.outOfStock || '');
    if (qty < minQuantity) {
      return setError(
        pick({
          en: `Minimum ${purchaseMode} quantity is ${minQuantity}.`,
          ar: `الحد الأدنى لهذا النوع من الطلب هو ${minQuantity}.`,
        }),
      );
    }
    setError('');
    setAdding(true);
    const variantKey = `${matchedVariant.color}-${matchedVariant.size}-${purchaseMode}`;
    addItem({
      key: cartKey('product', product.id, variantKey),
      type: 'product',
      id: product.id,
      slug: product.slug,
      name: product.name,
      image: gallery[0],
      price: activePrice,
      retailPrice,
      wholesalePrice: wholesalePrice > 0 ? wholesalePrice : null,
      size: matchedVariant.size,
      color: matchedVariant.color,
      sku: matchedVariant.sku,
      maxStock: tracked ? maxStock : Math.max(maxStock, qty),
      inventoryTracking: matchedVariant.inventoryTracking !== false,
      inventoryPoolKey: matchedVariant.inventoryPoolKey
        ? String(matchedVariant.inventoryPoolKey)
        : undefined,
      inventoryPoolStock: Number.isFinite(Number(matchedVariant.inventoryPoolStock))
        ? Number(matchedVariant.inventoryPoolStock)
        : undefined,
      minQuantity,
      href: `/products/${product.slug}${needsColor ? '?color=' + encodeURIComponent(color) : ''}`,
      quantity: qty,
      purchaseMode,
      readyToShip: matchedVariant.readyToShip === true,
      reservationAvailable,
      customizable: product.customizable === true,
      madeInUSA:
        product.madeInUSA === true &&
        product.claimVerified === true &&
        Boolean(product.claimEvidenceReference),
      largeEquipment: product.largeEquipment === true,
      deliveryProfile:
        isWholesale || reservationAvailable
          ? 'custom'
          : matchedVariant.readyToShip
            ? 'ready'
            : 'standard',
    } as CartItem);
    trackEvent('add_to_cart', {
      item_id: product.id,
      item_name: pick(product.name as { en?: string; ar?: string }),
      quantity: qty,
      purchase_mode: purchaseMode,
      value: activePrice * qty,
    });
    window.setTimeout(() => setAdding(false), 250);
  };

  const guide = product.sizeGuide ? getSizeGuide(String(product.sizeGuide || '')) : null;
  const related = browseProducts(relatedProducts(product, 48), product.id, [product]).slice(0, 4);
  const shippingCopy = reservationAvailable
    ? pick({
        en: 'We’ll confirm your size and delivery date.',
        ar: 'سنؤكد المقاس وموعد التسليم.',
      })
    : showReady
      ? pick({
          en: 'In stock in Libya · delivery in 24–72 hours.',
          ar: 'متوفر داخل ليبيا · التوصيل خلال 24–72 ساعة.',
        })
      : isWholesale
        ? pick({
            en: 'Timing and payment follow the confirmed wholesale order.',
            ar: 'المدة والدفع حسب طلب الجملة المؤكد.',
          })
        : isLibya
          ? pick({
              en: 'Estimated Libya delivery · 14–18 days.',
              ar: 'التوصيل المتوقع داخل ليبيا · 14–18 يومًا.',
            })
          : pick({
              en: 'Request a shipping quote at checkout.',
              ar: 'اطلب عرض سعر للشحن عند إتمام الطلب.',
            });

  const featureList = asFeatureList(product, lang);

  const details = [
    product.material && {
      title: productCopy.material,
      content: <p>{pick(product.material as { en?: string; ar?: string })}</p>,
    },
    product.fit && {
      title: productCopy.fit,
      content: <p>{pick(product.fit as { en?: string; ar?: string })}</p>,
    },
    product.care && {
      title: productCopy.care,
      content: <p>{pick(product.care as { en?: string; ar?: string })}</p>,
    },
    featureList.length > 0 && {
      title: productCopy.features,
      content: (
        <ul className="tick-list">
          {featureList.map((feature) => (
            <li key={feature}>{feature}</li>
          ))}
        </ul>
      ),
    },
  ].filter((entry): entry is { title: string; content: ReactElement } => Boolean(entry));

  const purchasable = !browsing && !comingSoon && !soldOut && !quoteOnly;

  const canUseAdvancedViewer = ['SPIN_360', 'MODEL_3D', 'VIDEO_GALLERY', 'HYBRID'].includes(
    mediaMode,
  );
  const selectedColor = colors.find((entry) => entry.key === color);
  const shareTitle = pick(product.name as { en?: string; ar?: string });
  const imageLabel = [
    pick((product.alt as { en?: string; ar?: string }) || {}) || shareTitle,
    product.alt && selectedColor?.name && selectedColor.key !== 'listed-colorway'
      ? pick(selectedColor.name)
      : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <>
      <Seo
        title={String(
          pick((product.seoTitle as { en?: string; ar?: string }) || {}) || shareTitle || '',
        )}
        description={String(
          pick((product.seoDescription as { en?: string; ar?: string }) || {}) ||
            pick(product.description as { en?: string; ar?: string }) ||
            '',
        )}
        path={`/products/${String(product.slug || '')}`}
        image={String(product.socialImage || selectedColor?.gallery?.[0] || product.image || '')}
        type="product"
      />

      <div className="pdx-page">
        <div className="pdx-breadcrumb">
          <Breadcrumbs items={crumbs} />
        </div>

        <section className="pdx-main" aria-labelledby="pdx-product-title">
          <div className="pdx-media" aria-label={pick({ en: 'Product media', ar: 'صور المنتج' })}>
            <div className="pdx-gallery-shell">
              <div className="pdx-gallery-stage">
                {canUseAdvancedViewer ? (
                  <div
                    className="pdx-media-cell pdx-media-cell--viewer"
                    data-media-mode={mediaMode}
                  >
                    <ProductMediaViewer product={product} eager />
                  </div>
                ) : gallery.length ? (
                  <button
                    type="button"
                    className="pdx-gallery-main"
                    onClick={() => setLightboxOpen(true)}
                    aria-label={pick({ en: 'Open product gallery', ar: 'افتح معرض صور المنتج' })}
                  >
                    <img
                      src={gallery[activeImg] || gallery[0]}
                      alt={`${imageLabel} ${activeImg + 1}`}
                      width="1200"
                      height="1500"
                      loading="eager"
                      decoding="async"
                    />
                  </button>
                ) : null}
                {!canUseAdvancedViewer && gallery.length > 1 ? (
                  <>
                    <button
                      type="button"
                      className="pdx-gallery-arrow pdx-gallery-arrow--prev"
                      onClick={() =>
                        setActiveImg((current) => (current - 1 + gallery.length) % gallery.length)
                      }
                      aria-label={pick({ en: 'Previous image', ar: 'الصورة السابقة' })}
                    >
                      ‹
                    </button>
                    <button
                      type="button"
                      className="pdx-gallery-arrow pdx-gallery-arrow--next"
                      onClick={() => setActiveImg((current) => (current + 1) % gallery.length)}
                      aria-label={pick({ en: 'Next image', ar: 'الصورة التالية' })}
                    >
                      ›
                    </button>
                    <span className="pdx-gallery-count" dir="ltr">
                      {activeImg + 1} / {gallery.length}
                    </span>
                  </>
                ) : null}
              </div>
              {!canUseAdvancedViewer && gallery.length > 1 ? (
                <div
                  className="pdx-gallery-thumbs"
                  role="group"
                  aria-label={pick({ en: 'Product images', ar: 'صور المنتج' })}
                >
                  {gallery.map((src, imageIndex) => (
                    <button
                      key={`${src}-${imageIndex}`}
                      type="button"
                      className={imageIndex === activeImg ? 'is-active' : ''}
                      aria-pressed={imageIndex === activeImg}
                      onClick={() => setActiveImg(imageIndex)}
                      aria-label={pick({
                        en: `Show image ${imageIndex + 1}`,
                        ar: `اعرض الصورة ${imageIndex + 1}`,
                      })}
                    >
                      <img
                        src={src}
                        alt=""
                        width="120"
                        height="150"
                        loading="lazy"
                        decoding="async"
                      />
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          </div>

          <aside className="pdx-buy">
            <div className="pdx-identity">
              <div className="pdx-title-line">
                <div>
                  <div
                    className="pdx-brand-lockup"
                    aria-label={pick({ en: 'Brand and store', ar: 'العلامة والمتجر' })}
                  >
                    {isLha ? (
                      <img
                        className="pdx-brand-lockup__lha"
                        src="/brand/lha-wordmark-black.svg"
                        alt="Libya Hoops Academy"
                        width="156"
                        height="46"
                      />
                    ) : (
                      <strong className="pdx-brand-lockup__brand">
                        {String(product.brand || 'Shababuna')}
                      </strong>
                    )}
                    <span>{pick({ en: 'via', ar: 'عبر' })}</span>
                    <img
                      className="pdx-brand-lockup__shababuna"
                      src="/brand/shababuna-wordmark-black.png"
                      alt="Shababuna"
                      width="140"
                      height="34"
                    />
                  </div>
                  <h1 id="pdx-product-title">
                    <bdi>{shareTitle}</bdi>
                  </h1>
                  {product.sku === 'SH-CMP-LS-101-3' && color === 'white' ? (
                    <p className="pdx-color-name">
                      {pick({
                        en: 'White 101-3 is by size request. Its size chart is pending, so we will confirm your measurements before fulfilment.',
                        ar: 'مقاس 101-3 الأبيض حسب الطلب. جدول المقاسات غير متوفر حاليًا، ونؤكد معك القياسات قبل التجهيز.',
                      })}
                    </p>
                  ) : product.collection === 'compression' ? (
                    <p className="pdx-color-name">
                      {pick({
                        en: 'Preorder only. Photos are for reference. We confirm style and size availability before fulfilment.',
                        ar: 'متاح بالحجز فقط. الصور للمرجع، ونؤكد معك تفاصيل الموديل وتوفّر المقاس قبل التجهيز.',
                      })}
                    </p>
                  ) : null}
                  {selectedColor &&
                  (!purchasable || (colors.length === 1 && reservationAvailable)) &&
                  selectedColor.key !== 'listed-colorway' ? (
                    <p className="pdx-color-name">
                      {pick(selectedColor.name || { en: selectedColor.key, ar: selectedColor.key })}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  className={`pdx-heart${wishlist.has(product.id) ? ' is-active' : ''}`}
                  aria-label={pick({ en: 'Save product', ar: 'حفظ المنتج' })}
                  aria-pressed={wishlist.has(product.id)}
                  onClick={() => wishlist.toggle(product.id)}
                >
                  <Icon name="heart" size={22} />
                </button>
              </div>

              <div className="pdx-price-row">
                {comingSoon ? (
                  <Badge tone="limited">{pick({ en: 'Coming Soon', ar: 'قريباً' })}</Badge>
                ) : quoteOnly ? (
                  <strong>{pick({ en: 'Price on request', ar: 'السعر عند الطلب' })}</strong>
                ) : (
                  <Price amount={activePrice} compareAt={activeCompareAt} size="lg" />
                )}
              </div>

              <div className="pdx-status-row">
                {browsing && !soldOut && !quoteOnly && !comingSoon ? (
                  <span role="status">
                    {stockPending
                      ? pick({ en: 'Awaiting stock confirmation', ar: 'بانتظار تأكيد المخزون' })
                      : pick({
                          en: 'Preview only. Ordering is currently closed.',
                          ar: 'للعرض فقط. الطلبات متوقفة حالياً.',
                        })}
                  </span>
                ) : !browsing && reservationAvailable ? (
                  <span className="pdx-ready">
                    <i className="ready-dot" />
                    {pick({ en: 'Available by reservation', ar: 'متوفر بالحجز' })}
                  </span>
                ) : showReady && !soldOut && !comingSoon && !quoteOnly ? (
                  <span className="pdx-ready">
                    <i className="ready-dot" />
                    {pick({ en: 'Verified stock in Libya', ar: 'مخزون موثق داخل ليبيا' })}
                  </span>
                ) : null}
                {!comingSoon && !soldOut && onSale ? (
                  <Badge tone="sale">{badge.sale || 'Sale'}</Badge>
                ) : null}
                {!comingSoon && !soldOut && product.newArrival ? (
                  <Badge tone="new">{badge.new || 'New'}</Badge>
                ) : null}
              </div>

              {product.description ? (
                <p className="pdx-description">
                  {pick(product.description as { en?: string; ar?: string })}
                </p>
              ) : null}
            </div>

            {purchasable && Boolean(product.wholesaleAvailable) ? (
              <div className="pdx-option-block">
                <div className="pdx-option-head">
                  <strong>{pick({ en: 'Purchase type', ar: 'نوع الشراء' })}</strong>
                </div>
                <div
                  className="pdx-mode-grid"
                  role="group"
                  aria-label={pick({ en: 'Purchase type', ar: 'نوع الشراء' })}
                >
                  <button
                    type="button"
                    className={purchaseMode === 'retail' ? 'is-active' : ''}
                    aria-pressed={purchaseMode === 'retail'}
                    onClick={() => changeMode('retail')}
                  >
                    <span>{pick({ en: 'Single item', ar: 'بالقطعة' })}</span>
                    <Price amount={retailPrice} size="sm" />
                  </button>
                  <button
                    type="button"
                    className={purchaseMode === 'wholesale' ? 'is-active' : ''}
                    aria-pressed={purchaseMode === 'wholesale'}
                    onClick={() => changeMode('wholesale')}
                  >
                    <span>{pick({ en: 'Wholesale', ar: 'جملة' })}</span>
                    <Price amount={wholesalePrice || retailPrice} size="sm" />
                  </button>
                </div>
              </div>
            ) : null}

            {purchasable && (needsColor || (colors.length === 1 && !reservationAvailable)) ? (
              <div className="pdx-option-block">
                <div className="pdx-option-head">
                  <strong>{common.color || pick({ en: 'Color', ar: 'اللون' })}</strong>
                  {colorRemoved ? (
                    <span role="status">
                      {pick({
                        en: 'This color is unavailable. Select another color.',
                        ar: 'هذا اللون غير متوفر. اختر لونًا آخر.',
                      })}
                    </span>
                  ) : selectedColor ? (
                    <span>
                      {pick(selectedColor.name || { en: selectedColor.key, ar: selectedColor.key })}
                    </span>
                  ) : null}
                </div>
                <div className="pdx-colors" role="group" aria-label={common.color || 'Color'}>
                  {colors.map((entry) => (
                    <button
                      key={entry.key}
                      type="button"
                      className={entry.key === color ? 'is-active' : ''}
                      onClick={() => {
                        setColor(entry.key);
                        setActiveImg(0);
                        setError('');
                        const nextParams = new URLSearchParams(searchParams);
                        nextParams.set('color', entry.key);
                        setSearchParams(nextParams);
                      }}
                      aria-label={pick(entry.name || { en: entry.key, ar: entry.key })}
                      aria-pressed={entry.key === color}
                    >
                      <ColorSwatch color={entry.hex || '#777777'} className="pdx-color-swatch" />
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {purchasable && needsSize ? (
              <div className="pdx-option-block">
                <div className="pdx-option-head">
                  <strong>{common.size || pick({ en: 'Size', ar: 'المقاس' })}</strong>
                  {guide ? (
                    <button
                      type="button"
                      className="pdx-text-link"
                      onClick={() => setGuideOpen(true)}
                    >
                      {productCopy.sizeGuide || pick({ en: 'Size guide', ar: 'دليل المقاسات' })}
                    </button>
                  ) : null}
                </div>
                <div className="pdx-sizes" role="group" aria-label={common.size || 'Size'}>
                  {sizes.map((entry) => {
                    const available = stockForSize(entry) > 0;
                    const us = usSize(product, entry);
                    return (
                      <button
                        key={entry}
                        type="button"
                        data-eu={us ? entry : undefined}
                        className={entry === size ? 'is-active' : ''}
                        disabled={!available}
                        onClick={() => {
                          setSize(entry);
                          setError('');
                        }}
                        aria-pressed={entry === size}
                      >
                        <ShoeSize eu={entry} us={us} />
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {purchasable ? (
              <div className="pdx-purchase">
                {isWholesale || qty > 1 ? (
                  <label className="pdx-quantity">
                    <span>{pick({ en: 'Quantity', ar: 'الكمية' })}</span>
                    <input
                      ref={quantityInput}
                      type="number"
                      min={minQuantity}
                      max={Math.max(maxStock, minQuantity)}
                      value={qty}
                      onChange={(event) =>
                        setQty(Math.max(minQuantity, Number(event.target.value) || minQuantity))
                      }
                    />
                  </label>
                ) : null}
                <button type="button" className="pdx-add" onClick={addToCart} disabled={adding}>
                  {adding
                    ? pick({ en: 'Adding…', ar: 'جارٍ الإضافة…' })
                    : reservationAvailable
                      ? pick({ en: 'Order by reservation', ar: 'اطلب بالحجز' })
                      : productCopy.addToCart || pick({ en: 'Add to bag', ar: 'أضف إلى الحقيبة' })}
                </button>
                {matchedVariant && low && Number(matchedVariant.stock || 0) > 0 ? (
                  <p className="stock-note">{productCopy.lowStock}</p>
                ) : null}
                {isWholesale ? (
                  <p className="minimum-note">
                    {pick({
                      en: `Wholesale price applies from ${minQuantity} units.`,
                      ar: `يطبق سعر الجملة ابتداءً من ${minQuantity} قطع.`,
                    })}
                  </p>
                ) : null}
                {error ? (
                  <p className="form-error" role="alert">
                    {error}
                  </p>
                ) : null}
              </div>
            ) : null}

            {quoteOnly && !comingSoon ? (
              <div className="pdx-quote">
                <Link
                  to={`/teams-wholesale?product=${encodeURIComponent(String(product.slug || ''))}#team-quote`}
                  className="pdx-add"
                >
                  {pick({ en: 'Request price', ar: 'اطلب السعر' })}
                </Link>
              </div>
            ) : null}

            {comingSoon || soldOut ? (
              <div className="pdx-unavailable">
                {product.inventoryRuntimeStatus === 'cloud_required' && (
                  <p role="status">
                    {pick({
                      en: 'We cannot verify stock right now. Your bag is saved. Please try again later.',
                      ar: 'ما قدرناش نتحقق من المخزون توا. سلّتك محفوظة، جرّب بعد شوية.',
                    })}
                  </p>
                )}
                <strong>
                  {comingSoon
                    ? pick({ en: 'Coming soon', ar: 'قريباً' })
                    : pick({ en: 'Currently unavailable', ar: 'غير متوفر حالياً' })}
                </strong>
                <button
                  type="button"
                  className="pdx-secondary"
                  onClick={() => wishlist.toggle(product.id)}
                >
                  <Icon name="heart" size={20} />{' '}
                  {wishlist.has(product.id)
                    ? pick({ en: 'Remove from favorites', ar: 'إزالة من المفضلة' })
                    : pick({ en: 'Save for later', ar: 'احفظه لاحقاً' })}
                </button>
              </div>
            ) : null}

            {purchasable ? (
              <div className="pdx-delivery">
                <strong>
                  {reservationAvailable
                    ? pick({ en: 'Reservation', ar: 'الحجز' })
                    : pick({ en: 'Delivery', ar: 'التوصيل' })}
                </strong>
                <p>{shippingCopy}</p>
                {product.customizable ? (
                  <Link to={`/customize?product=${product.slug}`} className="pdx-text-link">
                    {pick({ en: 'Customize', ar: 'خصصه' })}
                  </Link>
                ) : null}
              </div>
            ) : null}

            {!isLha && (
              <div className="pdx-secondary-actions pdx-compare">
                <button
                  type="button"
                  className="pdx-text-link"
                  aria-pressed={compare.has(product.id)}
                  disabled={!compare.has(product.id) && compare.count >= compare.max}
                  onClick={() => compare.toggle(product.id)}
                >
                  {compare.has(product.id)
                    ? pick({ en: 'Remove from comparison', ar: 'إزالة من المقارنة' })
                    : compare.count >= compare.max
                      ? pick({ en: 'Four products selected', ar: 'اخترت أربعة منتجات' })
                      : pick({ en: 'Add to comparison', ar: 'أضف للمقارنة' })}
                </button>
                {compare.count > 0 && (
                  <Link className="pdx-text-link" to="/compare">
                    {pick({ en: 'Compare', ar: 'المقارنة' })} ({compare.count})
                  </Link>
                )}
              </div>
            )}

            <div className="pdx-details">
              {details.map((entry) => (
                <details key={entry.title}>
                  <summary>{entry.title}</summary>
                  <div>{entry.content}</div>
                </details>
              ))}
            </div>
          </aside>
        </section>

        {related.length > 0 ? (
          <section className="pdx-related">
            <div className="pdx-section-head">
              <h2>{pick({ en: 'You may also like', ar: 'قد يعجبك أيضاً' })}</h2>
            </div>
            <div className="pdx-related-rail">
              {related.map((item) => (
                <ProductCard key={cardKey(item)} product={item} />
              ))}
            </div>
          </section>
        ) : null}
      </div>

      {purchasable ? (
        <div className="pdx-mobile-buybar">
          <Price amount={activePrice} size="sm" />
          <button type="button" className="pdx-add" onClick={addToCart} disabled={adding}>
            {reservationAvailable
              ? pick({ en: 'Order by reservation', ar: 'اطلب بالحجز' })
              : productCopy.addToCart || pick({ en: 'Add to bag', ar: 'أضف إلى الحقيبة' })}
          </button>
        </div>
      ) : null}

      <MediaLightbox
        open={lightboxOpen}
        onClose={() => setLightboxOpen(false)}
        items={gallery}
        index={activeImg}
        onIndexChange={setActiveImg}
        label={shareTitle}
      />
      {guide ? (
        <Modal open={guideOpen} onClose={() => setGuideOpen(false)} title={pick(guide.title)}>
          <SizeGuideTable guide={guide} lang={lang} />
        </Modal>
      ) : null}
    </>
  );
}
