import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useState,
  useCallback,
  useRef,
  type ReactNode,
} from 'react';
import { checkoutOwner, consumeReceipt, type Snapshot } from '../services/checkoutRecovery';
import { STORAGE_KEYS } from '../config.ts';
import { trackEvent } from '../utils/analytics.ts';
import { useAuth } from './AuthContext';
import { useCatalog } from './CatalogContext';
import { readScoped, writeScoped, createChannel, scopeKey } from '../services/sync/storage.ts';
import { cartRequiresPhysicalShipping, type FulfillmentItem } from '../utils/fulfillment.ts';
import {
  getVariantPurchaseLimit,
  isVariantPurchasable,
  type ProductLike,
  type VariantLike,
} from '../utils/productEligibility.ts';
import { enforceInventoryPools, getMaxInventoryPoolQuantity } from '../utils/inventoryPools.ts';

export type CartItem = {
  lineId?: string | undefined;
  key: string;
  id: string;
  type: string;
  quantity: number;
  price?: number;
  maxStock?: number | null;
  minQuantity?: number;
  sku?: string;
  purchaseMode?: string;
  name?: unknown;
  image?: string;
  slug?: string;
  href?: string;
  retailPrice?: number;
  wholesalePrice?: number | null;
  inventoryTracking?: boolean;
  inventoryPoolKey?: string | undefined;
  inventoryPoolStock?: number | undefined;
  readyToShip?: boolean;
  reservationAvailable?: boolean;
  deliveryProfile?: string;
  unavailable?: boolean;
  updatedAt?: string;
  [key: string]: unknown;
};

type CartAction =
  | { type: 'ADD'; item: CartItem }
  | { type: 'UPDATE_QTY'; key: string; quantity: number }
  | { type: 'REMOVE'; key: string }
  | { type: 'CLEAR' }
  | { type: 'REPLACE'; items: CartItem[] }
  | { type: 'RECONCILE_CATALOG'; byId: Map<string, Record<string, unknown>> };

export type CartContextValue = {
  items: CartItem[];
  addItem: (item: CartItem, options?: { openDrawer?: boolean }) => void;
  updateQuantity: (key: string, quantity: number) => void;
  removeItem: (key: string) => void;
  clearCart: () => void;
  settleCheckout: (snapshot: Snapshot, number: string) => void;
  hydrated: boolean;
  replaceItems: (next: CartItem[]) => void;
  subtotal: number;
  count: number;
  hasPhysical: boolean;
  digitalOnly: boolean;
  drawerOpen: boolean;
  openDrawer: () => void;
  closeDrawer: () => void;
};

const CartContext = createContext<CartContextValue | null>(null);

function reducer(state: CartItem[], action: CartAction): CartItem[] {
  switch (action.type) {
    case 'ADD': {
      const item = action.item;
      const existing = state.find((i) => i.key === item.key);
      const limit = getMaxInventoryPoolQuantity(state, item, existing?.key);
      if (
        !existing &&
        item.type === 'product' &&
        limit < Math.max(1, Number(item.minQuantity || 1))
      ) {
        return state;
      }
      if (existing) {
        return state.map((i) =>
          i.key !== item.key
            ? i
            : {
                ...i,
                ...item,
                lineId: i.lineId,
                quantity:
                  i.type === 'product'
                    ? Math.max(i.minQuantity ?? 1, Math.min(i.quantity + item.quantity, limit))
                    : 1,
                updatedAt: new Date().toISOString(),
              },
        );
      }
      return [
        ...state,
        {
          ...item,
          quantity:
            item.type === 'product'
              ? Math.max(item.minQuantity ?? 1, Math.min(item.quantity, limit))
              : 1,
          updatedAt: new Date().toISOString(),
        },
      ];
    }
    case 'UPDATE_QTY':
      return state.map((i) => {
        if (i.key !== action.key) return i;
        const limit = getMaxInventoryPoolQuantity(state, i, i.key);
        return {
          ...i,
          quantity: Math.max(i.minQuantity ?? 1, Math.min(action.quantity, limit)),
          updatedAt: new Date().toISOString(),
        };
      });
    case 'REMOVE':
      return state.filter((i) => i.key !== action.key);
    case 'CLEAR':
      return [];
    case 'REPLACE':
      return Array.isArray(action.items) ? action.items : state;
    case 'RECONCILE_CATALOG':
      return enforceInventoryPools(
        state.map((item): CartItem => {
          if (item.type !== 'product') return item;
          const product = action.byId.get(item.id) as Record<string, unknown> | undefined;
          if (!product) return { ...item, unavailable: true, maxStock: 0 };
          const variants = Array.isArray(product.variants)
            ? (product.variants as Array<Record<string, unknown>>)
            : [];
          const variant = variants.find((entry) => entry.sku === item.sku);
          if (!variant) return { ...item, unavailable: true, maxStock: 0 };
          const wholesale = item.purchaseMode === 'wholesale';
          const retailPrice = Number(variant.unitPrice ?? product.price);
          const wholesalePrice = Number(variant.wholesalePrice ?? product.wholesalePrice ?? 0);
          const price = wholesale && wholesalePrice > 0 ? wholesalePrice : retailPrice;
          const tracked = variant.inventoryTracking !== false;
          const purchasable = isVariantPurchasable(product as ProductLike, variant as VariantLike);
          const maxStock = getVariantPurchaseLimit(variant as VariantLike);
          return {
            ...item,
            name: product.name as CartItem['name'],
            image: String(product.image || item.image || ''),
            slug: String(product.slug || ''),
            href: `/products/${product.slug}`,
            price,
            retailPrice,
            wholesalePrice: wholesalePrice > 0 ? wholesalePrice : null,
            minQuantity: wholesale ? Number(product.wholesaleMin || product.minimumOrder || 1) : 1,
            maxStock,
            inventoryTracking: tracked,
            inventoryPoolKey: variant.inventoryPoolKey
              ? String(variant.inventoryPoolKey)
              : undefined,
            inventoryPoolStock: Number.isFinite(Number(variant.inventoryPoolStock))
              ? Number(variant.inventoryPoolStock)
              : undefined,
            readyToShip: Boolean(product.readyToShip && (!tracked || maxStock > 0)),
            reservationAvailable: product.reservationAvailable === true,
            deliveryProfile: wholesale
              ? 'custom'
              : product.reservationAvailable === true
                ? 'standard'
                : product.readyToShip
                  ? 'ready'
                  : 'standard',
            unavailable: !purchasable,
            quantity: !purchasable
              ? Number(item.quantity || 1)
              : Math.max(
                  wholesale ? Number(product.wholesaleMin || 1) : 1,
                  Math.min(Number(item.quantity || 1), maxStock || 99),
                ),
          };
        }),
      );
    default:
      return state;
  }
}
export function CartProvider({ children }: { children?: ReactNode }) {
  const auth = useAuth(),
    catalog = useCatalog(),
    scope = auth.user?.id || null;
  const [items, dispatch] = useReducer(reducer, [] as CartItem[]),
    [drawerOpen, setDrawerOpen] = useState(false),
    [hydrationReady, setHydrationReady] = useState(false);
  const priorScope = useRef<string | null | symbol>(Symbol('initial'));
  const channel = useRef<ReturnType<typeof createChannel> | null>(null);
  // A delayed render of a channel message must never write the same snapshot
  // back over a later edit or a checkout that already settled in another tab.
  const storedSnapshots = useRef(new WeakSet<CartItem[]>());
  const ready = useRef(false);
  const hydrationVersion = useRef(0);
  useEffect(() => {
    if (auth.loading) return undefined;
    const version = ++hydrationVersion.current;
    ready.current = false;
    setHydrationReady(false);
    const saved = readScoped<CartItem[]>(STORAGE_KEYS.cart, scope, []);
    dispatch({
      type: 'REPLACE',
      items: Array.isArray(saved)
        ? saved.map((line) => ({ ...line, lineId: line.lineId || crypto.randomUUID() }))
        : [],
    });
    priorScope.current = scope;
    // Persistence effects from the scope-changing render run before this
    // microtask, so they cannot overwrite the newly selected scope with the
    // previous scope's cart. The following render persists only hydrated data.
    queueMicrotask(() => {
      if (hydrationVersion.current !== version) return;
      ready.current = true;
      setHydrationReady(true);
    });
    return () => {
      ready.current = false;
    };
  }, [scope, auth.loading]);
  useEffect(() => {
    if (!ready.current || !catalog.products?.length) return;
    dispatch({
      type: 'RECONCILE_CATALOG',
      byId: new Map(
        (catalog.products as Array<Record<string, unknown>>).map((product) => [
          String(product.id),
          product,
        ]),
      ),
    });
  }, [catalog.products, hydrationReady]);
  useEffect(() => {
    channel.current?.close();
    const readLatest = () => {
      const latest = readScoped<CartItem[]>(STORAGE_KEYS.cart, scope, []);
      if (Array.isArray(latest)) {
        storedSnapshots.current.add(latest);
        dispatch({ type: 'REPLACE', items: latest });
      }
    };
    // Use the cart write itself as well as the channel. A checkout tab can
    // leave before sending a notification. Always read the newest revision.
    const onStorage = (event: StorageEvent) => {
      if (event.key === scopeKey(STORAGE_KEYS.cart, scope)) readLatest();
    };
    window.addEventListener('storage', onStorage);
    channel.current = createChannel('shababuna-cart-channel', (msg) => {
      if (msg.type === 'cart' && msg.scope === checkoutOwner(scope)) readLatest();
    });
    return () => {
      window.removeEventListener('storage', onStorage);
      channel.current?.close();
    };
  }, [scope]);
  useEffect(() => {
    if (!hydrationReady || !ready.current) return;
    if (storedSnapshots.current.has(items)) return;
    if (JSON.stringify(readScoped(STORAGE_KEYS.cart, scope, [])) === JSON.stringify(items)) return;
    if (writeScoped(STORAGE_KEYS.cart, scope, items))
      channel.current?.post('cart', null, { scope: checkoutOwner(scope) });
  }, [items, scope, hydrationReady]);
  const settleCheckout = useCallback(
    (snapshot: Snapshot, number: string) => {
      if (!ready.current || priorScope.current !== scope || snapshot.owner !== checkoutOwner(scope))
        return;
      const latest = readScoped<CartItem[]>(STORAGE_KEYS.cart, scope, []);
      if (!Array.isArray(latest)) return;
      const next = consumeReceipt(latest, checkoutOwner(scope), snapshot, number);
      if (next !== latest && writeScoped(STORAGE_KEYS.cart, scope, next)) {
        storedSnapshots.current.add(next);
        dispatch({ type: 'REPLACE', items: next });
        channel.current?.post('cart', null, { scope: checkoutOwner(scope) });
      }
    },
    [scope],
  );
  const addItem = useCallback(
      (item: CartItem, { openDrawer = true }: { openDrawer?: boolean } = {}) => {
        dispatch({ type: 'ADD', item: { ...item, lineId: crypto.randomUUID() } });
        trackEvent('add_to_cart', { item_id: item.id, item_type: item.type, value: item.price });
        if (openDrawer) setDrawerOpen(true);
      },
      [],
    ),
    updateQuantity = useCallback(
      (key: string, quantity: number) => dispatch({ type: 'UPDATE_QTY', key, quantity }),
      [],
    ),
    removeItem = useCallback((key: string) => dispatch({ type: 'REMOVE', key }), []),
    clearCart = useCallback(() => dispatch({ type: 'CLEAR' }), []),
    replaceItems = useCallback(
      (next: CartItem[]) =>
        dispatch({
          type: 'REPLACE',
          items: next.map((line) => ({ ...line, lineId: line.lineId || crypto.randomUUID() })),
        }),
      [],
    );
  const subtotal = useMemo(
      () => items.reduce((s, i) => s + Number(i.price || 0) * Number(i.quantity || 0), 0),
      [items],
    ),
    count = useMemo(() => items.reduce((s, i) => s + Number(i.quantity || 0), 0), [items]),
    hasPhysical = useMemo(() => cartRequiresPhysicalShipping(items as FulfillmentItem[]), [items]),
    digitalOnly = useMemo(
      () => items.length > 0 && !cartRequiresPhysicalShipping(items as FulfillmentItem[]),
      [items],
    );
  return (
    <CartContext.Provider
      value={useMemo<CartContextValue>(
        () => ({
          items,
          addItem,
          updateQuantity,
          removeItem,
          clearCart,
          settleCheckout,
          hydrated: hydrationReady,
          replaceItems,
          subtotal,
          count,
          hasPhysical,
          digitalOnly,
          drawerOpen,
          openDrawer: () => setDrawerOpen(true),
          closeDrawer: () => setDrawerOpen(false),
        }),
        [
          items,
          addItem,
          updateQuantity,
          removeItem,
          clearCart,
          settleCheckout,
          hydrationReady,
          replaceItems,
          subtotal,
          count,
          hasPhysical,
          digitalOnly,
          drawerOpen,
        ],
      )}
    >
      {children}
    </CartContext.Provider>
  );
}
export const useCart = (): CartContextValue => {
  const ctx = useContext(CartContext);
  if (!ctx) {
    return {
      items: [],
      addItem: () => undefined,
      updateQuantity: () => undefined,
      removeItem: () => undefined,
      clearCart: () => undefined,
      settleCheckout: () => undefined,
      hydrated: false,
      replaceItems: () => undefined,
      subtotal: 0,
      count: 0,
      hasPhysical: false,
      digitalOnly: false,
      drawerOpen: false,
      openDrawer: () => undefined,
      closeDrawer: () => undefined,
    };
  }
  return ctx;
};
export const cartKey = (type: string, id: string, variant = ''): string =>
  `${type}:${id}:${variant}`;
