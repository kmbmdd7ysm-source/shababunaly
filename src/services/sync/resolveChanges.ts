import { reconcileState } from './protocol.ts';

export type Snapshot = Record<string, unknown>;
export const checkpointKey = 'shababuna-sync-checkpoint-v1';

// Keep only the lists needed to distinguish an intentional deletion from an
// item added on another device. Never cache a profile, email or credential.
export function checkpoint(source: Snapshot): Snapshot {
  return {
    cart: source.cart || [],
    wishlist: source.wishlist || [],
    compare: source.compare || [],
    recentlyViewed: source.recentlyViewed || source.recently_viewed || [],
    version: Number(source.version || 0),
  };
}

function entries(value: unknown, field: string) {
  const byKey = new Map<string, unknown>();
  if (Array.isArray(value)) {
    for (const entry of value) {
      const id = typeof entry === 'string' ? entry : entry?.[field];
      if (typeof id === 'string' && id) byKey.set(id, entry);
    }
  }
  return byKey;
}

export function resolveChanges(base: Snapshot | null, local: Snapshot, remote: Snapshot) {
  const here = checkpoint(local);
  const there = checkpoint(remote);
  if (base) {
    for (const key of ['cart', 'wishlist', 'compare', 'recentlyViewed']) {
      const field = key === 'cart' ? 'key' : 'id';
      const previous = entries(base[key], field);
      const left = entries(here[key], field);
      const right = entries(there[key], field);
      for (const [id, prior] of previous) {
        // Removal wins over a concurrent update to the same line. A completed
        // purchase or an explicit removal must never reappear on reconnect.
        if (!left.has(id) || !right.has(id)) {
          left.delete(id);
          right.delete(id);
        } else if (JSON.stringify(prior) === JSON.stringify(left.get(id))) {
          left.delete(id);
        } else if (JSON.stringify(prior) === JSON.stringify(right.get(id))) {
          right.delete(id);
        }
      }
      here[key] = [...left.values()];
      there[key] = [...right.values()];
    }
  }
  const result = reconcileState({ ...local, ...here }, { ...remote, ...there });
  result.state.version = Number(remote.version || 0) + 1;
  return result;
}

// A rejected write never becomes an unconditional overwrite. A retry is
// calculated from the original acknowledged revision, even on repeated races.
export async function saveChanges(
  base: Snapshot | null,
  local: Snapshot,
  remote: Snapshot | null,
  signal: AbortSignal,
  read: () => Promise<unknown>,
  write: (state: Snapshot) => Promise<unknown>,
) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    signal.throwIfAborted();
    if (!remote && !base) remote = (await read()) as Snapshot;
    signal.throwIfAborted();
    const resolved = remote ? resolveChanges(base, local, remote) : { state: local, notices: [] };
    const revision = Number((remote || base)?.version || 0);
    const next = { ...resolved.state, baseVersion: revision, version: revision + 1 };
    try {
      const saved = (await write(next)) as Snapshot | null;
      signal.throwIfAborted();
      return {
        ...resolved,
        state: { ...resolved.state, version: saved?.version ?? next.version },
        merged: Boolean(remote),
      };
    } catch (error) {
      if (!(error instanceof Error && error.message === 'state_conflict') || attempt === 3)
        throw error;
      signal.throwIfAborted();
      remote = (await read()) as Snapshot;
    }
  }
  throw new Error('state_conflict');
}
