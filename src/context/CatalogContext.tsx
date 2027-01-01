import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  products as staticProducts,
  allBrands as staticBrands,
  allColors as staticColors,
  allProductTypes as staticProductTypes,
  allSizes as staticSizes,
} from '../data/products.ts';

import { spaldingOfficialProducts } from '../data/spaldingOfficialProducts.ts';
import { basketballShoes } from '../data/basketballShoes.ts';
import { compressionProducts } from '../data/compressionProducts.ts';
import { psdProducts } from '../data/psdProducts.ts';
import { pendingYouthSizes } from '../../api/_catalog-publication.js';
import { publishedProducts } from '../utils/centerVisionCatalog';
import { getRelatedProducts } from '../utils/relatedProducts.ts';
import {
  hasRealProductMedia,
  isReadyToShipEligible,
  type ProductLike,
} from '../utils/productEligibility.ts';
import { applySiteRatePricing } from '../utils/siteRatePricing.ts';
import { applyEdition, readEdition, emptyEdition, SiteContext } from './SiteContent';
import { useLocation } from 'react-router-dom';
import { useCommerce } from './CommerceContext.tsx';

type LocaleText = { en?: string; ar?: string } | string | null | undefined;

export type CatalogProduct = Record<string, unknown> & {
  id: string;
  revision?: number;
  slug?: string | undefined;
  price?: number | undefined;
  compareAt?: number | null | undefined;
  wholesalePrice?: number | null | undefined;
  name?: LocaleText | undefined;
  description?: LocaleText | undefined;
  brand?: string | undefined;
  category?: string | undefined;
  subcategory?: string | undefined;
  productType?: string | undefined;
  colors?: Array<Record<string, unknown>> | undefined;
  sizes?: unknown[] | undefined;
  variants?: Array<Record<string, unknown>> | undefined;
  storefronts?: string[] | undefined;
  featured?: boolean | undefined;
  newArrival?: boolean | undefined;
  bestSeller?: boolean | undefined;
  comingSoon?: boolean | undefined;
  readyToShip?: boolean | undefined;
  inventoryTracking?: boolean | undefined;
  inventoryVerified?: boolean | undefined;
  stock?: number | undefined;
  lowStockThreshold?: number | undefined;
  legacyLha?: boolean | undefined;
};

type CatalogRow = Record<string, unknown> & {
  variant_id?: unknown;
  sku?: unknown;
  product_id?: unknown;
  unit_price?: unknown;
  compare_at_price?: unknown;
  size?: unknown;
  color?: unknown;
  inventory_tracking?: unknown;
  inventory_quantity?: unknown;
  availability_state?: unknown;
  updated_at?: unknown;
  variant_data?: unknown;
};

const browseOnly = {
  inbox: false,
  artwork: false,
  cart: false,
  checkout: false,
  cod: false,
  internationalQuote: false,
  onlineMethods: [] as string[],
  bankTransfer: false,
  bankRequests: false,
  bankConfiguredKinds: [] as string[],
  bankDepositPercent: 50 as 50 | 100,
  bankCurrency: '',
  bankKinds: [] as string[],
  channelRevision: undefined as number | undefined,
};
function releaseControls(value: unknown): typeof browseOnly {
  const raw = asRecord(value);
  const cart = raw.cart === true;
  const checkout = cart && raw.checkout === true;
  const bankTransfer = checkout && raw.bankTransfer === true;
  const bankRequests = bankTransfer && raw.bankRequests === true;
  const bankKinds = Array.isArray(raw.bankKinds)
    ? raw.bankKinds.filter((x): x is string => typeof x === 'string')
    : [];
  // The original service only returned bankKinds for configured accounts.
  const bankConfiguredKinds = Array.isArray(raw.bankConfiguredKinds)
    ? raw.bankConfiguredKinds.filter((x): x is string => typeof x === 'string')
    : bankRequests
      ? []
      : bankKinds;
  const bankDepositPercent = raw.bankDepositPercent === 100 ? 100 : 50;
  return {
    cart,
    checkout,
    inbox: raw.inbox === true,
    artwork: raw.artwork === true && raw.inbox === true,
    cod: checkout && raw.cod === true,
    internationalQuote: cart && raw.internationalQuote === true,
    onlineMethods:
      checkout && raw.onlinePayment === true && Array.isArray(raw.onlineMethods)
        ? raw.onlineMethods.filter(
            (x): x is string => x === 'online_card' || x === 'libyan_bank_card',
          )
        : [],
    bankTransfer,
    bankRequests,
    bankCurrency: typeof raw.bankCurrency === 'string' ? raw.bankCurrency : '',
    bankKinds,
    bankConfiguredKinds,
    bankDepositPercent,
    channelRevision: typeof raw.channelRevision === 'number' ? raw.channelRevision : undefined,
  };
}

export type CatalogContextValue = {
  capabilities: typeof browseOnly;
  products: CatalogProduct[];
  status: string;
  error: unknown;
  updatedAt: string | null;
  refresh: (options?: { quiet?: boolean }) => Promise<CatalogProduct[]>;
  getProduct: (slug: string) => CatalogProduct | undefined;
  getProductById: (id: string) => CatalogProduct | undefined;
  featuredProducts: () => CatalogProduct[];
  newArrivals: () => CatalogProduct[];
  bestSellers: () => CatalogProduct[];
  readyToShipProducts: () => CatalogProduct[];
  lhaStoreProducts: () => CatalogProduct[];
  productsByCategory: (category: string) => CatalogProduct[];
  productsBySubcategory: (category: string, subcategory: string) => CatalogProduct[];
  relatedProducts: (item: unknown, limit?: number) => CatalogProduct[];
  isLowStock: (product: unknown) => boolean;
  allColors: unknown;
  allSizes: unknown;
  allBrands: unknown;
  allProductTypes: unknown;
};

const CatalogContext = createContext<CatalogContextValue | null>(null);
const LEGACY_REFRESH_MS = 5 * 60 * 1000;
const REVISION_INTERVAL_MS = 2500;
const BASE_PRODUCTS: CatalogProduct[] = [
  ...(staticProducts as unknown as readonly CatalogProduct[]),
  ...(spaldingOfficialProducts as unknown as readonly CatalogProduct[]),
];

function failClosedTrackedInventory(product: CatalogProduct): CatalogProduct {
  if (product.inventoryTracking !== true) return product;

  return {
    ...product,
    stock: 0,
    readyToShip: false,
    inventoryVerified: false,
    available: false,
    availability: 'unavailable',
    inventoryRuntimeStatus: 'cloud_required',
    variants: (product.variants || []).map((variant) => ({
      ...variant,
      stock: 0,
      readyToShip: false,
      inventoryVerified: false,
      inventoryPoolStock: variant.inventoryPoolKey ? 0 : variant.inventoryPoolStock,
      availabilityState: 'unavailable',
    })),
  };
}

// Static LHA data defines the initial owner-confirmed capacity (five per colour)
// and seeds the database, but it must never be used as live remaining stock in
// production after sales have occurred. Until the cloud catalogue answers,
// tracked inventory fails closed instead of momentarily resurrecting five.
const SAFE_FALLBACK_PRODUCTS = import.meta.env.PROD
  ? BASE_PRODUCTS.filter((p) => !pendingYouthSizes(p.slug)).map(failClosedTrackedInventory)
  : BASE_PRODUCTS;

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {};

const finiteNumber = (value: unknown): number | null => {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const trustedLocalMediaPath = (value: unknown): string | null => {
  const path = typeof value === 'string' ? value.trim() : '';
  if (!path || !path.startsWith('/') || path.startsWith('//')) return null;
  return path;
};

function rowData(row: CatalogRow | null | undefined): Record<string, unknown> {
  return row?.variant_data && typeof row.variant_data === 'object'
    ? (row.variant_data as Record<string, unknown>)
    : {};
}

function overlayProduct(product: CatalogProduct, rows: CatalogRow[]): CatalogProduct {
  const ownerConfirmedLhaStock =
    product.legacyLha === true &&
    product.inventorySource === 'owner_confirmed_lha_color_stock' &&
    product.inventoryVerified === true;
  const supplierReservation = product.reservationAvailable === true && product.legacyLha !== true;

  const activeRows = rows.filter((row) => row && row.variant_id && row.sku);
  if (!activeRows.length) return product;
  const variants = activeRows.map((row) => {
    const data = rowData(row);
    const unitPrice = Number(row.unit_price);
    const compareAt = row.compare_at_price == null ? null : Number(row.compare_at_price);
    const wholesalePrice = data.wholesalePrice == null ? null : Number(data.wholesalePrice);
    const cloudStock = row.inventory_tracking
      ? Math.max(0, Number(row.inventory_quantity) || 0)
      : 0;
    const effectiveStock = cloudStock;
    const reservationVariant = supplierReservation;
    const trackedVariant = ownerConfirmedLhaStock
      ? true
      : Boolean(row.inventory_tracking) && !reservationVariant;
    return {
      size: String(row.size || 'OS'),
      color: String(row.color || 'black'),
      sku: String(row.sku),
      stock: trackedVariant ? effectiveStock : 0,
      inventoryPoolKey:
        trackedVariant && ownerConfirmedLhaStock
          ? String(
              data.inventoryPoolKey ||
                (product.variants || []).find((entry) => String(entry.sku) === String(row.sku))
                  ?.inventoryPoolKey ||
                `color:${String(row.color || 'black')}`,
            )
          : trackedVariant && data.inventoryPoolKey
            ? String(data.inventoryPoolKey)
            : undefined,
      inventoryPoolStock:
        trackedVariant && ownerConfirmedLhaStock
          ? effectiveStock
          : trackedVariant && Number.isFinite(Number(data.inventoryPoolStock))
            ? Number(data.inventoryPoolStock)
            : undefined,
      inventoryTracking: trackedVariant,
      inventoryVerified: trackedVariant,
      availabilityState: reservationVariant
        ? 'preorder'
        : String(row.availability_state || 'in_stock'),
      unitPrice: ownerConfirmedLhaStock
        ? Number(product.price)
        : Number.isFinite(unitPrice)
          ? unitPrice
          : Number(product.price),
      compareAt: Number.isFinite(compareAt) ? compareAt : null,
      wholesalePrice: Number.isFinite(wholesalePrice)
        ? wholesalePrice
        : Number(product.wholesalePrice || 0) || null,
      readyToShip: trackedVariant && effectiveStock > 0,
      catalogUpdatedAt: row.updated_at || null,
    };
  });
  const tracked = variants.some((variant) => variant.inventoryTracking);
  const stock = tracked
    ? variants.reduce((sum, variant) => sum + (variant.inventoryTracking ? variant.stock : 0), 0)
    : 0;
  const firstRow = activeRows[0];
  const data = rowData(firstRow);
  const readyToShip = variants.some(
    (variant) =>
      variant.inventoryTracking === true &&
      variant.readyToShip === true &&
      Number(variant.stock) > 0,
  );
  const hasAvailableVariant = variants.some((variant) => {
    const state = String(variant.availabilityState || '').toLowerCase();
    if (state === 'preorder') return true;
    return variant.inventoryTracking
      ? Number(variant.stock) > 0
      : !['out_of_stock', 'unavailable'].includes(state);
  });
  const reservationAvailable =
    supplierReservation &&
    variants.some(
      (variant) => String(variant.availabilityState || '').toLowerCase() === 'preorder',
    );
  const retailPrices = variants
    .map((variant) => variant.unitPrice)
    .filter((value): value is number => Number.isFinite(value));
  const comparePrices = variants
    .map((variant) => variant.compareAt)
    .filter((value): value is number => value != null && Number.isFinite(value));
  const wholesalePrices = variants
    .map((variant) => variant.wholesalePrice)
    .filter((value): value is number => value != null && Number.isFinite(value) && value > 0);
  const unitPrice = retailPrices.length ? Math.min(...retailPrices) : Number(product.price);
  const compareAt = comparePrices.length ? Math.min(...comparePrices) : product.compareAt;
  const wholesalePrice = wholesalePrices.length
    ? Math.min(...wholesalePrices)
    : Number(product.wholesalePrice);

  const comingSoon =
    product.legacyLha === true
      ? Boolean(product.comingSoon)
      : data.comingSoon == null
        ? Boolean(product.comingSoon)
        : Boolean(data.comingSoon);
  const productName =
    data.nameEn || data.nameAr
      ? {
          en: String(data.nameEn || asRecord(product.name).en || product.name || ''),
          ar: String(
            data.nameAr ||
              asRecord(product.name).ar ||
              data.nameEn ||
              asRecord(product.name).en ||
              product.name ||
              '',
          ),
        }
      : product.name;
  const description =
    data.descriptionEn || data.descriptionAr
      ? {
          en: String(data.descriptionEn || asRecord(product.description).en || ''),
          ar: String(
            data.descriptionAr ||
              asRecord(product.description).ar ||
              data.descriptionEn ||
              asRecord(product.description).en ||
              '',
          ),
        }
      : product.description;

  const compareAtFinite = finiteNumber(compareAt);
  const wholesaleFinite = finiteNumber(wholesalePrice);

  const next: CatalogProduct = {
    ...product,
    name: productName,
    description,
    comingSoon,
    reservationAvailable:
      product.legacyLha === true
        ? false
        : product.reservationAvailable === true || reservationAvailable,
    readyToShip,
    inventoryTracking: tracked,
    inventoryVerified: ownerConfirmedLhaStock ? true : product.inventoryVerified,
    variants,
    stock: ownerConfirmedLhaStock ? Number(product.stock || 0) : stock,
    availability: comingSoon
      ? 'coming-soon'
      : readyToShip
        ? 'in-stock'
        : reservationAvailable
          ? 'preorder'
          : hasAvailableVariant
            ? 'in-stock'
            : 'sold-out',
    available: !comingSoon && (hasAvailableVariant || reservationAvailable),
    priceVaries: new Set(retailPrices.map((value) => value.toFixed(2))).size > 1,
    wholesalePriceVaries: new Set(wholesalePrices.map((value) => value.toFixed(2))).size > 1,
    wholesaleMin: Number(data.wholesaleMin ?? product.wholesaleMin),
    minimumOrder: Number(data.minimumOrder ?? product.minimumOrder),
    catalogUpdatedAt: activeRows.reduce<unknown>((latest, row) => {
      const stamp = row.updated_at;
      return !latest || String(stamp || '') > String(latest) ? stamp : latest;
    }, null),
  };
  if ((data.brand as string | undefined) || product.brand)
    next.brand = String(data.brand || product.brand || '');
  if ((data.category as string | undefined) || product.category)
    next.category = String(data.category || product.category || '');
  if ((data.subcategory as string | undefined) || product.subcategory)
    next.subcategory = String(data.subcategory || product.subcategory || '');
  if ((data.productType as string | undefined) || product.productType)
    next.productType = String(data.productType || product.productType || '');
  // A remote operations value must never replace audited local storefront
  // media. Product images are promoted into the code-shipped catalogue only
  // after they have been localized and reviewed.
  const localImage = trustedLocalMediaPath(product.image) || trustedLocalMediaPath(data.imageUrl);
  const localSocialImage =
    trustedLocalMediaPath(product.socialImage) || trustedLocalMediaPath(data.socialImageUrl);
  if (localImage) next.image = localImage;
  if (localSocialImage) next.socialImage = localSocialImage;
  next.featured = data.featured == null ? Boolean(product.featured) : Boolean(data.featured);
  next.newArrival =
    data.newArrival == null ? Boolean(product.newArrival) : Boolean(data.newArrival);
  next.bestSeller =
    data.bestSeller == null ? Boolean(product.bestSeller) : Boolean(data.bestSeller);
  next.quoteOnly = data.quoteOnly == null ? Boolean(product.quoteOnly) : Boolean(data.quoteOnly);
  if (product.legacyLha === true) next.price = product.price;
  else if (Number.isFinite(unitPrice)) next.price = unitPrice;
  else if (product.price != null) next.price = product.price;
  if (compareAtFinite != null) next.compareAt = compareAtFinite;
  else if (product.compareAt !== undefined) next.compareAt = product.compareAt ?? null;
  if (wholesaleFinite != null) next.wholesalePrice = wholesaleFinite;
  else if (product.wholesalePrice !== undefined)
    next.wholesalePrice = product.wholesalePrice ?? null;
  next.wholesaleAvailable =
    data.wholesaleAvailable == null
      ? Boolean(product.wholesaleAvailable)
      : Boolean(data.wholesaleAvailable);
  next.retailAvailable =
    data.retailAvailable == null ? Boolean(product.retailAvailable) : Boolean(data.retailAvailable);
  next.customizable =
    data.customizable == null ? Boolean(product.customizable) : Boolean(data.customizable);
  next.largeEquipment =
    data.largeEquipment == null ? Boolean(product.largeEquipment) : Boolean(data.largeEquipment);
  next.madeInUSA = data.madeInUSA == null ? Boolean(product.madeInUSA) : Boolean(data.madeInUSA);
  next.deliveryProfile = readyToShip
    ? 'ready'
    : data.deliveryProfile || product.deliveryProfile || 'standard';
  if (ownerConfirmedLhaStock) {
    const poolStock = new Map<string, number>();
    for (const variant of variants) {
      const key = String(variant.inventoryPoolKey || '');
      if (!key) continue;
      const current = Math.max(0, Number(variant.inventoryPoolStock) || 0);
      const previous = poolStock.get(key);
      // Every size row in a colour pool should carry the same remaining
      // quantity. Taking the minimum is fail-closed if a stale row diverges.
      poolStock.set(key, previous == null ? current : Math.min(previous, current));
    }
    const currentStockByColor = Object.fromEntries(
      [...poolStock.entries()].map(([key, value]) => [key.replace(/^color:/, ''), value]),
    );
    const currentStock = [...poolStock.values()].reduce((sum, value) => sum + value, 0);
    next.inventorySource = 'owner_confirmed_lha_color_stock';
    next.inventoryLocation = 'LY';
    const trackedVariants = variants.filter((variant) => variant.inventoryTracking === true);
    next.inventoryVerified =
      trackedVariants.length > 0 &&
      trackedVariants.every((variant) => variant.inventoryVerified === true);
    next.inventoryTracking = trackedVariants.length > 0;
    next.stockByColor = currentStockByColor;
    next.stockPerColor = product.stockPerColor;
    next.stock = currentStock;
    next.readyToShip = currentStock > 0;
    next.available = !comingSoon && (currentStock > 0 || next.reservationAvailable === true);
    next.availability = comingSoon
      ? 'coming-soon'
      : currentStock > 0
        ? 'in-stock'
        : next.reservationAvailable === true
          ? 'preorder'
          : 'sold-out';
    next.inventoryVerifiedAt = activeRows.reduce<unknown>((latest, row) => {
      const stamp = row.updated_at;
      return !latest || String(stamp || '') > String(latest) ? stamp : latest;
    }, product.inventoryVerifiedAt || null);
  } else if (data.inventorySource || product.inventorySource) {
    next.inventorySource = data.inventorySource || product.inventorySource;
  }
  return next;
}

export function mergeCatalogProducts(
  baseProducts: CatalogProduct[],
  rows: CatalogRow[],
  { authoritative = false }: { authoritative?: boolean } = {},
): CatalogProduct[] {
  if (!Array.isArray(rows) || !rows.length) return authoritative ? [] : baseProducts;
  const grouped = new Map<string, CatalogRow[]>();
  for (const row of rows) {
    if (!row?.product_id) continue;
    const key = String(row.product_id);
    const group = grouped.get(key) || [];
    group.push(row);
    grouped.set(key, group);
  }
  const candidates = authoritative
    ? baseProducts.filter((product) => grouped.has(product.id))
    : baseProducts;
  return candidates.map((product) => overlayProduct(product, grouped.get(product.id) || []));
}

function unique(values: unknown[]): string[] {
  return [
    ...new Set(
      values
        .filter((value): value is string => Boolean(value) && typeof value === 'string')
        .map(String),
    ),
  ];
}

function marketplaceProductKey(product: CatalogProduct): string {
  const sku = String(product.sourceSku || '')
    .replace(/[^a-z0-9]/gi, '')
    .toLowerCase();
  if (sku.length >= 6) return `sku:${sku}`;
  const nameValue =
    typeof product.name === 'string'
      ? product.name
      : String(asRecord(product.name).en || asRecord(product.name).ar || '');
  const normalizedName = nameValue.toLowerCase().replace(/[^a-z0-9]+/g, '');
  return normalizedName ? `name:${normalizedName}` : `id:${product.id}`;
}

function mergeMarketplaceProducts(
  baseProducts: CatalogProduct[],
  marketplaceProducts: CatalogProduct[],
): CatalogProduct[] {
  if (!Array.isArray(marketplaceProducts) || !marketplaceProducts.length) return baseProducts;

  const merged = [...baseProducts];
  const indexByKey = new Map<string, number>();
  merged.forEach((product, index) => {
    indexByKey.set(marketplaceProductKey(product), index);
  });

  for (const marketplaceProduct of marketplaceProducts) {
    if (!marketplaceProduct?.id) continue;
    const key = marketplaceProductKey(marketplaceProduct);
    const existingIndex = indexByKey.get(key);
    if (existingIndex == null) {
      // Reliability rule: never introduce a customer-facing product whose primary
      // media only exists on a third-party marketplace CDN. Marketplace data may
      // enrich an existing local product, but published media must ship locally.
      continue;
    }

    // Keep the project's existing product as the source of truth for its local media,
    // inventory and merchandising. Only enrich marketplace provenance metadata.
    const existing = merged[existingIndex];
    if (!existing) continue;
    const marketplaces = new Set<string>();
    const existingSources = Array.isArray(existing.sourceMarketplaces)
      ? existing.sourceMarketplaces
      : existing.sourceMarketplace
        ? [existing.sourceMarketplace]
        : [];
    const incomingSources = Array.isArray(marketplaceProduct.sourceMarketplaces)
      ? marketplaceProduct.sourceMarketplaces
      : marketplaceProduct.sourceMarketplace
        ? [marketplaceProduct.sourceMarketplace]
        : [];
    [...existingSources, ...incomingSources].forEach((source) => {
      if (source) marketplaces.add(String(source));
    });
    merged[existingIndex] = {
      ...existing,
      sourceMarketplaces: [...marketplaces],
    };
  }

  return merged;
}

// Only explicit listings with approved public media can join the curated assortment.
// No SKU or inventory is inferred from a third-party product name.
export function storeProducts(base: CatalogProduct[], feed: unknown[]): CatalogProduct[] {
  const records = new Map<string, Record<string, unknown>>();
  for (const raw of feed) {
    const row = asRecord(raw);
    if (
      typeof row.slug !== 'string' ||
      typeof row.sku !== 'string' ||
      typeof row.price !== 'number' ||
      (row.quoteOnly === true
        ? row.price !== 0 ||
          row.preorder ||
          row.available !== 0 ||
          row.wholesale ||
          row.minimum ||
          row.displayOnly
        : !(row.price > 0)) ||
      typeof row.preorder !== 'boolean' ||
      (!row.preorder && (!Number.isSafeInteger(row.available) || Number(row.available) < 0))
    )
      throw new Error('invalid_catalog');
    const key = row.slug + ':' + row.sku;
    if (records.has(key)) throw new Error('duplicate_variant');
    records.set(key, row);
  }
  const assortment = [...base, ...publishedProducts(base, records.values())];
  return assortment.flatMap((product): CatalogProduct[] => {
    // A reviewed merchant identity replaces the historical colour pool only
    // for exact SKU + size + colour matches. Unmapped sizes stay unavailable.
    if (pendingYouthSizes(product.slug)) return [];
    const shared = product.legacyLha === true;
    const isShoe = product.collection === 'basketball-shoes';
    const preorderListing =
      isShoe || product.collection === 'compression' || product.collection === 'psd';
    const variants = (product.variants || []).flatMap((variant) => {
      const offer = records.get(product.slug + ':' + variant.sku);
      if (!offer || (offer.preorder && !product.reservationAvailable) || variant.active === false)
        return [];
      if (preorderListing && (offer.preorder !== true || offer.quoteOnly || offer.displayOnly))
        return [];
      // Each shoe is a single colorway. A changed size or channel must never
      // reuse the existing photo, even if the merchant kept the old SKU.
      if (
        isShoe &&
        (offer.product ||
          offer.wholesale ||
          offer.minimum ||
          (offer.size != null && offer.size !== variant.size) ||
          (offer.color != null && offer.color !== variant.color))
      )
        return [];
      if (shared) {
        if (
          offer.sharedStock !== true ||
          offer.merchantVariant !== product.id + ':' + variant.sku ||
          !variant.size ||
          !variant.color ||
          offer.size !== variant.size ||
          offer.color !== variant.color ||
          offer.preorder ||
          offer.displayOnly ||
          offer.quoteOnly ||
          offer.wholesale ||
          offer.minimum ||
          product.comingSoon ||
          product.quoteOnly ||
          !Number.isFinite(offer.price)
        )
          return [];
      } else if (offer.sharedStock) return [];
      const displayOnly = offer.displayOnly === true;
      if (
        displayOnly &&
        (offer.preorder || offer.available !== 0 || offer.wholesale || offer.minimum)
      )
        throw new Error('invalid_catalog');
      const stock = offer.preorder ? 0 : Number(offer.available);
      return [
        {
          ...variant,
          size: variant.size,
          color: variant.color,
          ...(shared ? { inventoryPoolKey: undefined, inventoryPoolStock: undefined } : {}),
          sku: variant.sku,
          stock,
          unitPrice: Number(offer.price),
          displayOnly,
          quoteOnly: offer.quoteOnly === true,
          wholesalePrice: offer.wholesale,
          inventoryTracking: !offer.preorder,
          inventoryVerified: !offer.preorder,
          readyToShip: !offer.preorder && stock > 0,
          wholesaleMin: offer.minimum,
          availabilityState: offer.preorder ? 'preorder' : stock > 0 ? 'in_stock' : 'unavailable',
        },
      ];
    });
    if (shared && !variants.length) return [failClosedTrackedInventory(product)];
    if (!variants.length) return [];
    const liveColors = preorderListing
      ? product.colors?.filter((color) => variants.some((v) => v.color === color.key))
      : undefined;
    const stock = variants.reduce((sum, v) => sum + v.stock, 0);
    const preorder = variants.some((v) => v.availabilityState === 'preorder');
    const quoteOnly = variants.some((v) => v.quoteOnly);
    if (quoteOnly && !variants.every((v) => v.quoteOnly)) throw new Error('invalid_catalog');
    const wholesale = variants.every(
      (v) =>
        !v.displayOnly &&
        Number.isSafeInteger(v.wholesaleMin) &&
        Number(v.wholesaleMin) > 0 &&
        Number(v.wholesalePrice) > 0 &&
        Number(v.wholesalePrice) <= v.unitPrice,
    );
    return [
      {
        ...product,
        ...(liveColors
          ? {
              colors: liveColors,
              image: liveColors[0]?.image,
              sizes: product.sizes?.filter((size) => variants.some((v) => v.size === size)),
            }
          : {}),
        ...(shared
          ? {
              legacyLha: false,
              sharedStock: true,
              inventorySource: 'center_vision',
              stockByColor: undefined,
              stockPerColor: undefined,
              sizes: product.sizes?.filter((size) => variants.some((v) => v.size === size)),
              colors: product.colors?.filter((color) =>
                variants.some((v) => v.color === color.key),
              ),
            }
          : {}),
        variants,
        reservationAvailable: preorder,
        quoteOnly: quoteOnly || product.quoteOnly === true,
        displayOnly: variants.every((v) => v.displayOnly),
        stock,
        inventoryTracking: !preorder,
        inventoryVerified: !preorder,
        readyToShip: !preorder && stock > 0,
        available: preorder || stock > 0,
        availability: preorder ? 'preorder' : stock > 0 ? 'in-stock' : 'sold-out',
        price: Math.min(...variants.map((v) => v.unitPrice)),
        wholesaleAvailable: wholesale,
        wholesaleMin: wholesale
          ? Math.max(...variants.map((v) => Number(v.wholesaleMin)))
          : undefined,
        wholesalePrice: wholesale
          ? Math.min(...variants.map((v) => Number(v.wholesalePrice)))
          : null,
        pricingRateSource: 'center_vision',
        inventoryRuntimeStatus: 'verified',
      },
    ];
  });
}

// Keep the strict decoder for the normal path. On validation failure retry
// whole product groups, never individual sizes of a conflicting publication.
export function readStoreProducts(base: CatalogProduct[], feed: unknown[]) {
  try {
    return storeProducts(base, feed);
  } catch (error) {
    const validation = (value: unknown) =>
      value instanceof Error &&
      ['invalid_catalog', 'duplicate_variant', 'invalid_publication'].includes(value.message);
    if (!validation(error)) throw error;
    const groups = new Map<string, Record<string, unknown>[]>();
    const owners = new Map<string, string>();
    const rejected = new Set<string>();
    const slugs = new Map(base.map((p) => [p.slug, p]));
    for (const raw of feed) {
      const row = asRecord(raw);
      const slug = row.slug;
      if (typeof slug !== 'string') continue;
      const group = groups.get(slug) ?? [];
      group.push(row);
      groups.set(slug, group);
      const id = asRecord(row.product).id;
      for (const key of [
        'sku:' + String(row.sku),
        ...(typeof id === 'string' ? ['id:' + id] : []),
      ]) {
        const owner = owners.get(key);
        if (owner !== undefined && owner !== slug) {
          rejected.add(owner);
          rejected.add(slug);
        }
        owners.set(key, slug);
      }
    }
    const safe: unknown[] = [];
    for (const [slug, rows] of groups) {
      if (rejected.has(slug)) continue;
      const product = slugs.get(slug);
      try {
        if (rows.some((r) => r.product !== undefined)) publishedProducts(base, rows);
        storeProducts(product ? [product] : [], rows);
        safe.push(...rows);
      } catch (cause) {
        if (!validation(cause)) throw cause;
      }
    }
    if (!safe.length) throw error;
    return storeProducts(base, safe);
  }
}

export function CatalogProvider({ children }: { children?: ReactNode }) {
  const commerce = useCommerce();
  const { pathname } = useLocation();
  const enrich = /^\/(shop|discover|search|products)(\/|$)/.test(pathname);
  const { acceptPolicy } = commerce;
  const [sourceProducts, setSourceProducts] = useState<CatalogProduct[]>(
    () => SAFE_FALLBACK_PRODUCTS,
  );
  const [edition, setEdition] = useState(emptyEdition);
  const products = useMemo(
    () =>
      applyEdition(sourceProducts, edition, pathname).map((product) => {
        const priced = applySiteRatePricing(product, commerce.usdToLydRate);
        if (product.pricingRateSource === 'site_exchange_rate' && !commerce.rateReady) {
          return {
            ...priced,
            available: false,
            availability: 'unavailable',
            pricingRateUnavailable: true,
          };
        }
        return priced;
      }),
    [sourceProducts, edition, pathname, commerce.usdToLydRate, commerce.rateReady],
  );
  const [capabilities, setCapabilities] = useState(browseOnly);
  const [status, setStatus] = useState('static');
  const [error, setError] = useState<unknown>(null);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const published = useRef<CatalogProduct[] | null>(null);
  const revision = useRef(0);
  const release = useRef('');
  const retryNeeded = useRef(false);
  const marketplaceProductsRef = useRef<CatalogProduct[]>([]);

  const refresh = useCallback(
    async ({ quiet = false }: { quiet?: boolean } = {}) => {
      const current = ++revision.current;
      if (!quiet) setStatus((current) => (current === 'ready' ? 'refreshing' : 'loading'));
      try {
        const response = await fetch('/api/store-catalog', {
          cache: 'no-store',
          signal: AbortSignal.timeout(8000),
        });
        if (!response.ok) throw new Error('catalog_unavailable');
        const result = await response.json();
        if (!result.ok || !Array.isArray(result.variants)) throw new Error('catalog_unavailable');
        const merged = readStoreProducts(
          [...BASE_PRODUCTS, ...psdProducts, ...compressionProducts, ...basketballShoes],
          result.variants,
        );
        if (current !== revision.current) return published.current ?? SAFE_FALLBACK_PRODUCTS;
        acceptPolicy(result.policy);
        const content = readEdition(result.site);
        setEdition((previous) => (previous.revision >= content.revision ? previous : content));
        setCapabilities(releaseControls(result.capabilities));
        release.current = typeof result.revision === 'string' ? result.revision : '';
        retryNeeded.current = false;
        published.current = merged;
        const withMarketplace = mergeMarketplaceProducts(merged, marketplaceProductsRef.current);
        setSourceProducts(withMarketplace);
        setStatus('ready');
        setError(null);
        setUpdatedAt(new Date().toISOString());
        return withMarketplace.map((product) =>
          applySiteRatePricing(product, commerce.usdToLydRate),
        );
      } catch (nextError) {
        if (current !== revision.current) return published.current ?? SAFE_FALLBACK_PRODUCTS;
        retryNeeded.current = true;
        // During an outage retain the last confirmed assortment, including an empty one.
        const browsing =
          published.current?.map(failClosedTrackedInventory) ?? SAFE_FALLBACK_PRODUCTS;
        setCapabilities(browseOnly);
        setSourceProducts(browsing);
        setError(nextError);
        setStatus('static');
        return browsing;
      }
    },
    [commerce.usdToLydRate, acceptPolicy],
  );

  useEffect(() => {
    if (!enrich || marketplaceProductsRef.current.length) return;
    const controller = new AbortController();
    let cancelled = false;

    const loadMarketplaceCatalog = async () => {
      const series = [4, 5, 6, 7, 8, 9, 10, 11, 12];
      const urls = [
        ...series.map((number) => `/api/kobe-marketplace-catalog?series=${number}&source=goat`),
        '/api/kobe-stockx-catalog',
      ];
      const responses = await Promise.allSettled(
        urls.map(async (url) => {
          const response = await fetch(url, {
            method: 'GET',
            headers: { Accept: 'application/json' },
            signal: controller.signal,
          });
          if (!response.ok) return [] as CatalogProduct[];
          const payload = (await response.json()) as { items?: unknown };
          return Array.isArray(payload.items) ? (payload.items as CatalogProduct[]) : [];
        }),
      );

      if (cancelled) return;
      const marketplaceProducts = responses.flatMap((result) =>
        result.status === 'fulfilled' ? result.value : [],
      );
      if (!marketplaceProducts.length) return;

      marketplaceProductsRef.current = marketplaceProducts;
      setSourceProducts((current) => mergeMarketplaceProducts(current, marketplaceProducts));
    };

    const idleId =
      typeof window.requestIdleCallback === 'function'
        ? window.requestIdleCallback(() => void loadMarketplaceCatalog(), { timeout: 2200 })
        : window.setTimeout(() => void loadMarketplaceCatalog(), 1100);

    return () => {
      cancelled = true;
      controller.abort();
      if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(idleId);
      else window.clearTimeout(idleId);
    };
  }, [enrich]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    let idleId = 0;
    // Revision-capable releases only fetch a complete assortment after a
    // change. Serialize probes, ignore stale responses and back off on failure.
    let backoff = REVISION_INTERVAL_MS;
    const check = async () => {
      if (cancelled) return;
      if (document.visibilityState === 'visible') {
        const generation = revision.current;
        try {
          let reload = retryNeeded.current || !release.current;
          if (!reload) {
            const probe = await fetch('/api/store-catalog?revision=1', {
              cache: 'no-store',
              signal: AbortSignal.timeout(4000),
            });
            if (!probe.ok) throw new Error('catalog_unavailable');
            const next = await probe.json();
            if (typeof next.revision !== 'string') throw new Error('invalid_revision');
            reload = next.revision !== release.current;
          }
          if (reload && !cancelled && generation === revision.current)
            await refresh({ quiet: true });
          backoff = retryNeeded.current ? Math.min(backoff * 2, 60000) : REVISION_INTERVAL_MS;
        } catch {
          backoff = Math.min(backoff * 2, 60000);
        }
      }
      if (!cancelled) {
        const legacy = published.current && !release.current && !retryNeeded.current;
        timer = window.setTimeout(start, legacy ? LEGACY_REFRESH_MS : backoff);
      }
    };
    const start = () => void check();
    if (/^\/(products|checkout|cart)(\/|$)/.test(window.location.pathname)) start();
    else if (typeof window.requestIdleCallback === 'function')
      idleId = window.requestIdleCallback(start, { timeout: 1800 });
    else timer = window.setTimeout(start, 900);
    return () => {
      cancelled = true;
      if (typeof window.cancelIdleCallback === 'function' && idleId)
        window.cancelIdleCallback(idleId);
      if (timer != null) window.clearTimeout(timer);
    };
  }, [refresh]);

  useEffect(() => {
    const resume = () => {
      if (document.visibilityState === 'visible') void refresh({ quiet: true });
    };
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [refresh]);

  const lastRoute = useRef(pathname);
  useEffect(() => {
    if (lastRoute.current === pathname) return;
    lastRoute.current = pathname;
    void refresh({ quiet: true });
  }, [refresh, pathname]);
  const value = useMemo<CatalogContextValue>(() => {
    const visualProducts = products.filter((product) =>
      hasRealProductMedia(product as ProductLike),
    );
    const byId = new Map(visualProducts.map((product) => [product.id, product]));
    const bySlug = new Map(
      visualProducts
        .filter((product) => typeof product.slug === 'string')
        .map((product) => [String(product.slug), product]),
    );
    const colors = Array.from(
      new Map(
        visualProducts
          .flatMap((product) => (Array.isArray(product.colors) ? product.colors : []))
          .map((color) => [String(color.key || ''), color] as const)
          .filter(([key]) => Boolean(key)),
      ).values(),
    );
    const brands = unique(visualProducts.map((product) => product.brand)).sort((a, b) => {
      const brandList = staticBrands as string[];
      const ai = brandList.indexOf(a);
      const bi = brandList.indexOf(b);
      if (ai !== -1 || bi !== -1) return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
      return a.localeCompare(b);
    });
    return {
      products: visualProducts,
      status,
      capabilities,
      error,
      updatedAt,
      refresh,
      getProduct: (slug: string) => bySlug.get(slug),
      getProductById: (id: string) => byId.get(id),
      featuredProducts: () =>
        visualProducts.filter((product) => Boolean(product.featured) && !product.legacyLha),
      newArrivals: () =>
        visualProducts.filter((product) => Boolean(product.newArrival) && !product.legacyLha),
      bestSellers: () =>
        visualProducts.filter((product) => Boolean(product.bestSeller) && !product.legacyLha),
      readyToShipProducts: () =>
        visualProducts.filter((product) => isReadyToShipEligible(product as ProductLike, 'LY')),
      lhaStoreProducts: () =>
        visualProducts.filter(
          (product) => Array.isArray(product.storefronts) && product.storefronts.includes('lha'),
        ),
      productsByCategory: (category: string) =>
        category === 'ready-to-ship'
          ? visualProducts.filter((product) => isReadyToShipEligible(product as ProductLike, 'LY'))
          : visualProducts.filter((product) => product.category === category),
      productsBySubcategory: (category: string, subcategory: string) =>
        visualProducts.filter(
          (product) => product.category === category && product.subcategory === subcategory,
        ),
      relatedProducts: (item: unknown, limit = 4) =>
        getRelatedProducts(
          item as import('../utils/relatedProducts').RelatedCandidate | null | undefined,
          visualProducts as import('../utils/relatedProducts').RelatedCandidate[],
          limit,
        ) as CatalogProduct[],
      isLowStock: (product: unknown) => {
        const row = asRecord(product);
        return (
          Boolean(row.inventoryTracking) &&
          row.inventoryVerified === true &&
          Number(row.stock) > 0 &&
          Number(row.stock) <= Number(row.lowStockThreshold || 0)
        );
      },
      allColors: colors.length ? colors : staticColors,
      allSizes: unique(visualProducts.flatMap((product) => product.sizes || [])).length
        ? unique(visualProducts.flatMap((product) => product.sizes || []))
        : staticSizes,
      allBrands: brands.length ? brands : staticBrands,
      allProductTypes: (() => {
        const types = unique(visualProducts.map((product) => product.productType)).sort();
        return types.length ? types : staticProductTypes;
      })(),
    };
  }, [products, status, capabilities, error, updatedAt, refresh]);

  return (
    <SiteContext.Provider value={edition}>
      <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>
    </SiteContext.Provider>
  );
}

export function useCatalog(): CatalogContextValue {
  const value = useContext(CatalogContext);
  if (!value) throw new Error('useCatalog must be used inside CatalogProvider');
  return value;
}

// Silence unused helper in case localeField is reserved for future overlays.
