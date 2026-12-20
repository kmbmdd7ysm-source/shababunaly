// A tab keeps only authenticated ciphertext. IndexedDB can retain a non-exportable
// key across a checkout redirect without putting raw key material in Web Storage.
// This protects stored copies, not scripts already running on the same origin.
let sessionKey: Promise<CryptoKey> | undefined;
const encode = new TextEncoder();
async function openKey(): Promise<CryptoKey> {
  const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  if (!globalThis.indexedDB) return fresh;
  return new Promise<CryptoKey>((resolve, reject) => {
    const request = indexedDB.open('shababuna-private-session', 1);
    request.onblocked = () => reject(new Error('key_store_blocked'));
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('keys').add(fresh, 'checkout');
    };
    request.onsuccess = () => {
      const db = request.result;
      try {
        const read = db.transaction('keys', 'readonly').objectStore('keys').get('checkout');
        read.onerror = () => reject(read.error);
        read.onsuccess = () =>
          read.result
            ? resolve(read.result as CryptoKey)
            : reject(new Error('missing_session_key'));
      } finally {
        db.close();
      }
    };
  }).catch(() => fresh);
}
const getKey = () => (sessionKey ??= openKey());
const fallback = new Map<string, string>();

export async function savePrivateSession(slot: string, value: string) {
  // Fail closed on a browser without persistent storage. A route transition
  // can still use this document's in-memory value.
  fallback.set(slot, value);
  try {
    sessionStorage.removeItem(slot);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: encode.encode(slot) },
      await getKey(),
      encode.encode(value),
    );
    if (fallback.get(slot) !== value) return;
    sessionStorage.setItem(
      slot,
      JSON.stringify({ v: 1, iv: Array.from(iv), data: Array.from(new Uint8Array(ciphertext)) }),
    );
    fallback.delete(slot);
  } catch {
    // Never fall back to plaintext storage.
  }
}

export async function readPrivateSession(slot: string): Promise<string | null> {
  if (fallback.has(slot)) return fallback.get(slot) ?? null;
  try {
    const stored = sessionStorage.getItem(slot);
    if (!stored) return null;
    const sealed = JSON.parse(stored);
    if (
      sealed?.v !== 1 ||
      !Array.isArray(sealed.iv) ||
      sealed.iv.length !== 12 ||
      !Array.isArray(sealed.data)
    )
      return null;
    const clear = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: new Uint8Array(sealed.iv), additionalData: encode.encode(slot) },
      await getKey(),
      new Uint8Array(sealed.data),
    );
    return new TextDecoder().decode(clear);
  } catch {
    return null;
  }
}
