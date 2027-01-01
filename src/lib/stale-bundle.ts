/**
 * A web tab that outlives a deploy still runs the old bundle, and the old
 * route chunks are gone: the Worker answers their hashes with the 404 page,
 * so Expo's chunk loader throws `AsyncRequireError` ("Loading module … failed").
 * Retrying asks for the same missing file, so only a reload recovers.
 */
export function isStaleBundleError(error: unknown): boolean {
  return (
    process.env.EXPO_OS === 'web' && error instanceof Error && error.name === 'AsyncRequireError'
  );
}

const RELOADED_AT_KEY = 'shinobu.stale-bundle-reload';
// A chunk still missing after a fresh page load is a broken deploy, not a
// stale tab: the second failure inside this window shows the fallback. The
// window covers a slow reload and boot; a fresh bundle can't go stale this fast.
const LOOP_GUARD_MS = 60_000;

/** Reloads the page once for a stale chunk. Returns true when it reloads. */
export function reloadOnStaleBundle(error: unknown): boolean {
  // Offline, the chunk failed on the network: a reload would show the
  // browser's offline page and drop the app.
  if (!isStaleBundleError(error) || !navigator.onLine) return false;
  const last = Number(window.sessionStorage.getItem(RELOADED_AT_KEY) ?? 0);
  if (Date.now() - last < LOOP_GUARD_MS) return false;
  window.sessionStorage.setItem(RELOADED_AT_KEY, String(Date.now()));
  window.location.reload();
  return true;
}
