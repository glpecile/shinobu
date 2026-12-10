import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { clearHardcoverAuthFlow } from '@/lib/providers/hardcover/auth-flow';
import { clearSimklAuthFlow } from '@/lib/providers/simkl/auth-flow';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { DIARY_QUERY_ROOT } from '@/state/queries/diary-pages';
import { revokeHardcover } from '@/state/queries/hardcover';
import { revokeSimkl } from '@/state/queries/simkl';
import { UP_NEXT_QUERY_ROOT } from '@/state/queries/up-next-cache';
import { WATCHLIST_QUERY_ROOT } from '@/state/queries/watchlist-cache';
import {
  clearProviderSession,
  connectedProviderIds,
  getProviderSession,
  onSessionChange,
} from './tokens';
import {
  hardcoverListsGranted,
  hardcoverListsRefused,
  hardcoverNeedsReconnect,
  providerIsUsable,
  simklNeedsReconnect,
  traktNeedsCredentials,
  usableProviderIds,
} from './trakt-migration';

let cachedConnected: ProviderId[] | null = null;

export const SERVER_CONNECTED_PROVIDERS: ProviderId[] = [];

function isServer(): boolean {
  return typeof window === 'undefined';
}

function readConnected(): ProviderId[] {
  // Cache useSyncExternalStore snapshots by identity. Lazy reads keep MMKV and localStorage
  // out of SSR.
  if (cachedConnected == null && !isServer()) {
    cachedConnected = usableProviderIds();
  }
  return cachedConnected ?? SERVER_CONNECTED_PROVIDERS;
}

function getServerSnapshot(): ProviderId[] {
  return SERVER_CONNECTED_PROVIDERS;
}

function subscribe(onStoreChange: () => void): () => void {
  return onSessionChange(() => {
    // Credentials (`clientId.*`) live in the same MMKV store as sessions, so
    // saving BYO Trakt creds re-derives usability here without extra wiring.
    cachedConnected = usableProviderIds();
    onStoreChange();
  });
}

/** Connected and usable providers, updated when the session or its credentials change. */
export function useConnectedProviders(): readonly ProviderId[] {
  return useSyncExternalStore(subscribe, readConnected, getServerSnapshot);
}

/**
 * Reactive MigrationNeeded flag (plan 0034 R13): a stored Trakt token with no
 * resolvable client id. Drives the trackers-screen migration banner; flips
 * off the moment credentials are saved or a fresh OAuth completes (both write
 * the same MMKV store the subscription watches).
 */
export function useTraktNeedsCredentials(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !isServer() && traktNeedsCredentials(),
    () => false,
  );
}

/**
 * Reactive: the stored Hardcover session can't refresh again
 * (`hardcoverNeedsReconnect`). Drives the trackers-screen reconnect banner and
 * turns off when a new connect overwrites the session.
 */
export function useHardcoverNeedsReconnect(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !isServer() && hardcoverNeedsReconnect(),
    () => false,
  );
}

/** Reactive `simklNeedsReconnect`. */
export function useSimklNeedsReconnect(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !isServer() && simklNeedsReconnect(),
    () => false,
  );
}

/**
 * Reactive: the Hardcover session may read and edit lists
 * (`hardcoverListsGranted`). List surfaces show a reconnect prompt while it
 * is false.
 */
export function useHardcoverListsGranted(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !isServer() && hardcoverListsGranted(),
    () => false,
  );
}

export function useHardcoverListsRefused(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !isServer() && hardcoverListsRefused(),
    () => false,
  );
}

/**
 * Read usable providers at fetch time. A connect can invalidate gathers before React renders
 * their new provider set.
 */
export function currentUsableProviders(): readonly ProviderId[] {
  return isServer() ? SERVER_CONNECTED_PROVIDERS : usableProviderIds();
}

function purgeProviderQueries(queryClient: QueryClient, id: ProviderId): void {
  // Drop the provider's cached reads with its session — every provider's
  // query-key root is its id. Reconnecting (possibly as a different account)
  // must not serve the old account's data; the AniList viewer id is even
  // cached forever (state/queries/anilist.ts).
  queryClient.removeQueries({ queryKey: [id] });
  // Up Next uses a shared persisted key, so removing the provider root alone leaves its rows
  // cached.
  queryClient.removeQueries({ queryKey: [...UP_NEXT_QUERY_ROOT] });
  // Also purge the merged watchlist. Its key does not name individual sessions.
  queryClient.removeQueries({ queryKey: [...WATCHLIST_QUERY_ROOT] });
  // The persisted diary can share a key across accounts on the same provider.
  queryClient.removeQueries({ queryKey: [...DIARY_QUERY_ROOT] });
}

export function disconnectProvider(queryClient: QueryClient, id: ProviderId): void {
  // A pending PKCE verifier/state pair is scoped to a connect attempt, not a
  // session, but disconnecting mid-flow must not leave material around that
  // would validate some future stray code (plan 0034 U5).
  switch (id) {
    case Provider.Hardcover:
      // Hardcover lists each app's sessions to the member, so end this one
      // there too. It needs the token, so it runs before the clear.
      revokeHardcover();
      clearHardcoverAuthFlow();
      break;
    case Provider.Simkl:
      revokeSimkl();
      clearSimklAuthFlow();
      break;
    default:
      break;
  }
  clearProviderSession(id);
  purgeProviderQueries(queryClient, id);
}

const SESSION_OR_CLIENT_ID_KEY = /^(?:session|clientId)\.(.+)$/;

/**
 * Keeps the query cache in step with the session store for changes the
 * Disconnect button doesn't make: a provider clearing a dead token purges like
 * a disconnect; a stored session that becomes usable (a reconnect, saved Trakt
 * credentials) drops that provider's caches; any other change in usability (a
 * fresh connect, a refused refresh) marks the merged gathers stale. A token
 * refresh overwrites a live session and does nothing. Returns the unsubscribe.
 */
export function syncQueryCacheWithSessions(queryClient: QueryClient): () => void {
  let known = new Set(connectedProviderIds());
  let usable = new Set(usableProviderIds());
  return onSessionChange((key) => {
    const id = SESSION_OR_CLIENT_ID_KEY.exec(key)?.[1] as ProviderId | undefined;
    if (id == null) return;
    const present = getProviderSession(id) != null;
    const nowUsable = present && providerIsUsable(id);
    if (!present && known.has(id)) {
      purgeProviderQueries(queryClient, id);
    } else if (nowUsable && !usable.has(id) && known.has(id)) {
      for (const root of [[id], DIARY_QUERY_ROOT, UP_NEXT_QUERY_ROOT, WATCHLIST_QUERY_ROOT]) {
        void queryClient.resetQueries({ queryKey: [...root] });
      }
    } else if (present && nowUsable !== usable.has(id)) {
      void queryClient.invalidateQueries({ queryKey: [...UP_NEXT_QUERY_ROOT, 'inputs'] });
      void queryClient.invalidateQueries({ queryKey: [...WATCHLIST_QUERY_ROOT, 'inputs'] });
    }
    known = new Set(connectedProviderIds());
    usable = new Set(usableProviderIds());
  });
}

export function useDisconnectProvider(): (id: ProviderId) => void {
  const queryClient = useQueryClient();
  return (id: ProviderId) => disconnectProvider(queryClient, id);
}
