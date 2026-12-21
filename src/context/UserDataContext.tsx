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
import { STORAGE_KEYS } from '../config.ts';
import { useAuth } from './AuthContext';
import { useCart } from './CartContext';
import type { CartItem } from './CartContext';
import { useCompare } from './CompareContext';
import {
  readScoped,
  writeScoped,
  createChannel,
  clearUserScope,
} from '../services/sync/storage.ts';
import {
  fetchCloudState,
  upsertCloudState,
  fetchProfile,
  upsertProfile,
} from '../services/sync/cloudState.ts';
import { MAX_COMPARE, MAX_RECENT, normalizeIds, mutationId } from '../services/sync/protocol.ts';
import {
  checkpoint,
  checkpointKey,
  resolveChanges,
  saveChanges,
  type Snapshot,
} from '../services/sync/resolveChanges.ts';
import { enqueueMutation, queueRead, removeMutation } from '../services/sync/offlineQueue.ts';

type IdItem = { id: string; updatedAt?: string; viewedAt?: string };

export type UserDataContextValue = {
  wishlist: string[];
  recentlyViewed: string[];
  toggleWishlist: (id: string) => void;
  hasWishlist: (id: string) => boolean;
  recordViewed: (id: string) => void;
  profile: Record<string, unknown>;
  saveProfile: (p: Record<string, unknown>) => Promise<Record<string, unknown>>;
  status: string;
  notices: Array<Record<string, unknown>>;
  clearNotices: () => void;
  clearPersonalization: () => void;
  clearAuthenticatedState: () => void;
  flush: () => Promise<void>;
  retrySync: () => Promise<void | undefined>;
  [key: string]: unknown;
};

const C = createContext<UserDataContextValue | null>(null);
const BASES = [
  checkpointKey,
  STORAGE_KEYS.cart,
  STORAGE_KEYS.wishlist,
  STORAGE_KEYS.compare,
  STORAGE_KEYS.recentlyViewed,
];
const ids = (x: Array<string | IdItem> | null | undefined): string[] =>
  (x || []).map((v) => (typeof v === 'string' ? v : v.id)).filter((v): v is string => Boolean(v));
// Keep edits made while a merged write was in flight. A change to one list
// must not suppress an acknowledged purchase or deletion in another.
function afterWrite(sent: Snapshot, current: Snapshot | null, saved: Snapshot) {
  if (!current) return saved;
  const before = checkpoint(sent);
  const now = checkpoint(current);
  const next = { ...saved };
  for (const key of ['wishlist', 'recentlyViewed']) {
    if (JSON.stringify(now[key]) !== JSON.stringify(before[key])) next[key] = now[key];
  }
  // Comparison entries are normalized from IDs with a fresh timestamp on each
  // render. A new timestamp alone is not a local selection change.
  const comparison = (value: Snapshot) => ids(value.compare as Array<string | IdItem>);
  if (JSON.stringify(comparison(now)) !== JSON.stringify(comparison(before))) {
    next.compare = now.compare;
  }
  if (JSON.stringify(now.cart) !== JSON.stringify(before.cart)) {
    next.cart = resolveChanges(before, now, saved).state.cart;
  }
  return next;
}

export function UserDataProvider({ children }: { children?: ReactNode }) {
  const auth = useAuth(),
    cart = useCart(),
    compare = useCompare(),
    uid = auth.user?.id || null;
  const [wishlist, setWishlist] = useState<IdItem[]>([]);
  const [recent, setRecent] = useState<IdItem[]>([]);
  const [profile, setProfile] = useState<Record<string, unknown>>({});
  const [status, setStatus] = useState('local');
  const [notices, setNotices] = useState<Array<Record<string, unknown>>>([]);
  const [hydrationReady, setHydrationReady] = useState(false);
  const hydrated = useRef(false);
  const [owner, setOwner] = useState<string | null | undefined>();
  const visible = owner === uid && !auth.loading;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const abort = useRef<AbortController | undefined>(undefined);
  const channel = useRef<ReturnType<typeof createChannel> | null>(null);
  const version = useRef(0);
  const acknowledged = useRef<Snapshot | null>(null);
  const latest = useRef<Snapshot | null>(null);
  const writing = useRef(0);
  const snapshot = useCallback(() => {
    // The avatar is stored in public.profiles and auth metadata. Keeping the base64
    // image out of user_state prevents large repeat sync payloads on every cart or
    // wishlist change while preserving all normal preferences.
    const { avatarUrl: _avatarUrl, avatar_url: _avatar_url, ...syncPreferences } = profile;
    return {
      cart: cart.items,
      wishlist,
      compare: normalizeIds(compare.ids),
      recentlyViewed: recent,
      preferences: syncPreferences,
      version: version.current,
    };
  }, [cart.items, wishlist, compare.ids, recent, profile]);
  latest.current = snapshot();
  // During sign-in, never merge the previous account's in-memory lists.
  const readySnapshot = useRef<Snapshot | null>(null);
  readySnapshot.current = visible && cart.hydrated ? latest.current : null;
  const synchronize = useCallback(
    async (
      account: string,
      local: Snapshot,
      signal: AbortSignal,
      remote: Snapshot | null = null,
    ) => {
      const pending = queueRead(account).filter(
        (item) => item.type === 'state' && item.userId === account,
      );
      const sequence = ++writing.current;
      // A reconnect can finish before the first save, even during conflict recovery.
      // Only the newest operation may retry a write or report a failure.
      const assertCurrent = () => {
        if (writing.current !== sequence) throw new Error('sync_superseded');
      };
      let result;
      try {
        result = await saveChanges(
          acknowledged.current,
          local,
          remote,
          signal,
          () => {
            assertCurrent();
            return fetchCloudState(account);
          },
          (state) => {
            assertCurrent();
            return upsertCloudState(account, state);
          },
        );
      } catch (error) {
        if (writing.current !== sequence) return null;
        throw error;
      } finally {
        if (!signal.aborted && writing.current === sequence && !hydrated.current) {
          hydrated.current = true;
          setHydrationReady(true);
        }
      }
      signal.throwIfAborted();
      if (writing.current !== sequence) return null;
      const next = checkpoint(result.state);
      acknowledged.current = next;
      version.current = Number(next.version);
      writeScoped(checkpointKey, account, next);
      // Full snapshots supersede earlier snapshots for this owner. Never replay
      // an old bag over a newer removal or a different customer's session.
      for (const item of pending) removeMutation(account, item.id);
      return result;
    },
    [],
  );
  const apply = useCallback(
    (s: Record<string, unknown>) => {
      cart.replaceItems((s.cart as CartItem[]) || []);
      compare.replace(ids(s.compare as Array<string | IdItem>).slice(0, MAX_COMPARE));
      setWishlist(normalizeIds((s.wishlist as Array<string | IdItem>) || []) as IdItem[]);
      setRecent(
        normalizeIds(
          ((s.recentlyViewed || s.recently_viewed) as Array<string | IdItem>) || [],
        ).slice(0, MAX_RECENT) as IdItem[],
      );
      if (s.profile) setProfile(s.profile as Record<string, unknown>);
      version.current = Number(s.version || version.current || 0);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
    [cart.replaceItems, compare.replace],
  );
  useEffect(() => {
    channel.current?.close();
    channel.current = createChannel('shababuna-user-data-channel', (m) => {
      if (m.scope !== (uid || 'guest')) return;
      if (m.type === 'wishlist')
        setWishlist(normalizeIds(m.payload as Array<string | IdItem>) as IdItem[]);
      if (m.type === 'recent')
        setRecent(
          normalizeIds(m.payload as Array<string | IdItem>).slice(0, MAX_RECENT) as IdItem[],
        );
      if (m.type === 'auth-signout' && uid && typeof auth.signOut === 'function')
        void auth.signOut();
    });
    return () => channel.current?.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
  }, [uid]);
  useEffect(() => {
    hydrated.current = false;
    if (auth.loading) return undefined;
    setOwner(uid);
    acknowledged.current = uid ? readScoped<Snapshot | null>(checkpointKey, uid, null) : null;
    version.current = Number(acknowledged.current?.version || 0);
    setProfile({});
    setNotices([]);
    setHydrationReady(false);
    abort.current?.abort();
    const request = new AbortController();
    abort.current = request;
    const readList = (key: string) => {
      const stored = readScoped<unknown>(key, uid, []);
      return Array.isArray(stored) ? stored : [];
    };
    const local = {
      wishlist: readList(STORAGE_KEYS.wishlist),
      recentlyViewed: readList(STORAGE_KEYS.recentlyViewed),
      cart: readList(STORAGE_KEYS.cart),
      compare: readList(STORAGE_KEYS.compare),
      preferences: {},
      version: 0,
    };
    setWishlist(normalizeIds(local.wishlist as Array<string | IdItem>) as IdItem[]);
    setRecent(normalizeIds(local.recentlyViewed as Array<string | IdItem>) as IdItem[]);
    if (!uid) {
      setProfile({});
      setStatus('local');
      hydrated.current = true;
      setHydrationReady(true);
      return undefined;
    }
    setStatus('syncing');
    const startingWrite = writing.current;
    void (async () => {
      try {
        const [cloudResult, profileResult] = await Promise.allSettled([
          fetchCloudState(uid),
          fetchProfile(uid),
        ]);
        if (request.signal.aborted) return;
        // Profile data is independent of the list write. Preserve edits made
        // while loading and never let a late initial read replace a newer sync.
        if (profileResult.status === 'fulfilled' && profileResult.value) {
          const initialProfile = profileResult.value as Record<string, unknown>;
          setProfile((current) => ({ ...initialProfile, ...current }));
        }
        if (writing.current !== startingWrite) return;
        if (cloudResult.status === 'rejected') throw cloudResult.reason;
        const cloud = cloudResult.value || {};
        // An edit may arrive during either the initial read or the subsequent
        // write. Preserve the remote changes as well as any newer local edits.
        const sent = readySnapshot.current || local;
        const result = await synchronize(uid, sent, request.signal, cloud as Snapshot);
        if (request.signal.aborted || !result) return;
        apply(afterWrite(sent, readySnapshot.current, result.state));
        setNotices(result.notices);
        setStatus('synced');
      } catch {
        if (request.signal.aborted) return;
        hydrated.current = true;
        setHydrationReady(true);
        setStatus(navigator.onLine ? 'error' : 'offline');
      }
    })();
    return () => request.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
  }, [uid, auth.loading]);
  useEffect(() => {
    if (!hydrationReady || !hydrated.current) return;
    if (!visible) return;
    for (const [key, type, value] of [
      [STORAGE_KEYS.wishlist, 'wishlist', wishlist],
      [STORAGE_KEYS.recentlyViewed, 'recent', recent],
    ] as const) {
      if (JSON.stringify(readScoped(key, uid, [])) === JSON.stringify(value)) continue;
      if (writeScoped(key, uid, value))
        channel.current?.post(type, value, { scope: uid || 'guest', version: version.current });
    }
  }, [wishlist, recent, uid, hydrationReady, visible]);
  const persist = useCallback(
    async (state: Record<string, unknown> = snapshot() as Record<string, unknown>) => {
      const identity = abort.current;
      if (!uid || !visible || !identity || identity.signal.aborted) return;
      const next = { ...state, mutationId: mutationId() };
      if (!navigator.onLine) {
        enqueueMutation(uid, { id: next.mutationId, type: 'state', payload: next });
        setStatus('offline');
        return;
      }
      setStatus('syncing');
      const result = await synchronize(uid, next, identity.signal);
      if (identity.signal.aborted || !result) return;
      if (result.merged) {
        apply(afterWrite(state, latest.current, result.state));
        setNotices(result.notices);
      }
      setStatus('synced');
    },
    [uid, snapshot, visible, synchronize, apply],
  );
  useEffect(() => {
    if (!uid || !hydrationReady || !hydrated.current) return undefined;
    if (!visible) return undefined;
    const identity = abort.current;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void persist().catch(() => {
        if (identity?.signal.aborted) return;
        enqueueMutation(uid, { id: mutationId(), type: 'state', payload: snapshot() });
        setStatus(navigator.onLine ? 'error' : 'offline');
      });
    }, 750);
    return () => clearTimeout(timer.current);
  }, [
    uid,
    cart.items,
    wishlist,
    compare.ids,
    recent,
    profile,
    persist,
    snapshot,
    hydrationReady,
    visible,
  ]);
  const retrySync = useCallback(async () => {
    const identity = abort.current;
    if (!uid || !identity || identity.signal.aborted || !visible) return;
    setStatus('syncing');
    try {
      const cloud = await fetchCloudState(uid);
      if (identity.signal.aborted) return;
      const local = latest.current || snapshot();
      const result = await synchronize(uid, local, identity.signal, (cloud || {}) as Snapshot);
      if (identity.signal.aborted || !result) return;
      apply(afterWrite(local, latest.current, result.state));
      setNotices(result.notices);
      setStatus('synced');
    } catch (error) {
      if (identity.signal.aborted) return;
      setStatus(navigator.onLine ? 'error' : 'offline');
      throw error;
    }
  }, [uid, snapshot, visible, apply, synchronize]);
  useEffect(() => {
    const online = () => {
      void retrySync().catch(() => undefined);
    };
    const offline = () => {
      if (uid) setStatus('offline');
    };
    addEventListener('online', online);
    addEventListener('offline', offline);
    return () => {
      removeEventListener('online', online);
      removeEventListener('offline', offline);
    };
  }, [uid, retrySync]);

  const toggleWishlist = useCallback(
      (id: string) =>
        setWishlist((s) =>
          s.some((x) => x.id === id)
            ? s.filter((x) => x.id !== id)
            : [{ id, updatedAt: new Date().toISOString() }, ...s],
        ),
      [],
    ),
    recordViewed = useCallback(
      (id: string) =>
        setRecent((s) =>
          [{ id, viewedAt: new Date().toISOString() }, ...s.filter((x) => x.id !== id)].slice(
            0,
            MAX_RECENT,
          ),
        ),
      [],
    ),
    saveProfile = useCallback(
      async (p: Record<string, unknown>) => {
        const clean = { ...profile, ...p };
        setProfile(clean);
        if (uid) await upsertProfile(uid, clean);
        return clean;
      },
      [uid, profile],
    ),
    clearPersonalization = useCallback(() => {
      setRecent([]);
      setWishlist([]);
    }, []),
    clearAuthenticatedState = useCallback(() => {
      abort.current?.abort();
      if (uid) clearUserScope(BASES, uid);
      setProfile({});
      setWishlist([]);
      setRecent([]);
      cart.replaceItems([]);
      compare.replace([]);
      hydrated.current = false;
      setHydrationReady(false);
      // eslint-disable-next-line react-hooks/exhaustive-deps -- intentional dependency scope
    }, [uid, cart.replaceItems, compare.replace]);
  return (
    <C.Provider
      value={useMemo<UserDataContextValue>(
        () => ({
          wishlist: visible ? ids(wishlist) : [],
          recentlyViewed: visible ? ids(recent) : [],
          toggleWishlist,
          hasWishlist: (id: string) => visible && wishlist.some((x) => x.id === id),
          recordViewed,
          profile: visible ? profile : {},
          saveProfile,
          status,
          notices: visible ? notices : [],
          clearNotices: () => setNotices([]),
          clearPersonalization,
          clearAuthenticatedState,
          flush: () => persist() as Promise<void>,
          retrySync,
        }),
        [
          visible,
          wishlist,
          recent,
          toggleWishlist,
          recordViewed,
          profile,
          saveProfile,
          status,
          notices,
          clearPersonalization,
          clearAuthenticatedState,
          persist,
          retrySync,
        ],
      )}
    >
      {children}
    </C.Provider>
  );
}
export const useUserData = (): UserDataContextValue => {
  const ctx = useContext(C);
  if (!ctx) {
    return {
      wishlist: [],
      recentlyViewed: [],
      toggleWishlist: () => undefined,
      hasWishlist: () => false,
      recordViewed: () => undefined,
      profile: {},
      saveProfile: async (p) => p,
      status: 'local',
      notices: [],
      clearNotices: () => undefined,
      clearPersonalization: () => undefined,
      clearAuthenticatedState: () => undefined,
      flush: async () => undefined,
      retrySync: async () => undefined,
    };
  }
  return ctx;
};
