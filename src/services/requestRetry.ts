// Store only a digest and random operation ID. Never persist the contact or uploaded files.
export async function requestRetry(value: unknown) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(value)),
  );
  const key =
    'shb-inquiry-' +
    Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('');
  let id: string = crypto.randomUUID();
  try {
    const previous = sessionStorage.getItem(key);
    if (previous) id = previous;
    else sessionStorage.setItem(key, id);
  } catch {
    /* storage can be disabled */
  }
  return {
    id,
    complete() {
      try {
        if (sessionStorage.getItem(key) === id) sessionStorage.removeItem(key);
      } catch {
        return;
      }
    },
  };
}
