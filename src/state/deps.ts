import { httpFetch } from '@/lib/http/client';
import type { HttpFetch } from '@/lib/http/types';
import type { AniListDeps } from '@/lib/providers/anilist/deps';
import type { HardcoverDeps } from '@/lib/providers/hardcover/deps';
import {
  LETTERBOXD_BASE_URL,
  LETTERBOXD_WEB_PROXY_BASE_URL,
} from '@/lib/providers/letterboxd/config';
import type { LetterboxdDeps } from '@/lib/providers/letterboxd/deps';
import {
  getLetterboxdUserscriptEditFetch,
  getLetterboxdUserscriptFetch,
  getLetterboxdUserscriptWatchlistFetch,
  getLetterboxdUserscriptListLikeFetch,
  getLetterboxdUserscriptListMembershipFetch,
  getLetterboxdUserscriptListCreateFetch,
  getLetterboxdUserscriptListRenameFetch,
  readWithLetterboxdUserscript,
} from '@/lib/providers/letterboxd/userscript-bridge';
import {
  getLetterboxdEditWebFetch,
  getLetterboxdWatchlistWebFetch,
  getLetterboxdWebFetch,
  getLetterboxdListLikeWebFetch,
  getLetterboxdListCreateFetch,
  getLetterboxdListRenameFetch,
  getLetterboxdListMembershipFetch,
} from '@/lib/providers/letterboxd/webview-bridge';
import type { SerializdDeps } from '@/lib/providers/serializd/deps';
import { serializdBaseUrl, serializdFetch } from '@/lib/providers/serializd/transport';
import type { SimklDeps } from '@/lib/providers/simkl/deps';
import type { TmdbDeps } from '@/lib/providers/tmdb/deps';
import type { RefreshLock, TokenStore } from '@/lib/providers/token-store';
import type { TraktDeps } from '@/lib/providers/trakt/deps';
import { Provider, type ProviderId } from '@/lib/providers/types';

import { getLetterboxdSession, getLetterboxdUsername } from './session/letterboxd';
import { getClientIdForProvider, getClientSecretForProvider } from './session/provider-config';
import { getSerializdSession } from './session/serializd';
import { tmdbToken } from './session/tmdb-token';
import {
  clearProviderSession,
  getProviderSession,
  providerSessionEpoch,
  setProviderSession,
} from './session/tokens';

/**
 * Web Locks where the platform has them, which is every browser Shinobu
 * supports and no native runtime. Session storage on web is `localStorage`,
 * so the tab that waited reads the token the first tab stored.
 */
function refreshLock(provider: ProviderId): RefreshLock {
  return (run) =>
    typeof navigator !== 'undefined' && navigator.locks != null
      ? (navigator.locks.request(`shinobu-${provider}-refresh`, run) as ReturnType<typeof run>)
      : run();
}

// Trakt refresh coalesces by token-store identity. Keep this object stable across calls.
export const traktTokenStore: TokenStore = {
  get: () => getProviderSession(Provider.Trakt),
  set: (session) => setProviderSession(Provider.Trakt, session),
  clear: () => clearProviderSession(Provider.Trakt),
};

/**
 * Real dependency wiring for Trakt effects. Lives in the query layer so the
 * dependency arrow stays state → lib/providers (deps.ts defines the interface,
 * lib/providers never imports state/).
 */
export function traktDeps(): TraktDeps {
  return {
    fetch: httpFetch,
    tokens: traktTokenStore,
    sessionEpoch: () => providerSessionEpoch(Provider.Trakt),
    clientId: getClientIdForProvider(Provider.Trakt),
    clientSecret: getClientSecretForProvider(Provider.Trakt),
    refreshLock: refreshLock(Provider.Trakt),
  };
}

// Module-level singleton for the same reason as trakt.ts: effects compare the
// store by identity (and the MMKV listener contract expects one writer path).
export const anilistTokenStore: TokenStore = {
  get: () => getProviderSession(Provider.AniList),
  set: (session) => setProviderSession(Provider.AniList, session),
  clear: () => clearProviderSession(Provider.AniList),
};

export function anilistDeps(): AniListDeps {
  return { fetch: httpFetch, tokens: anilistTokenStore };
}

// Keep the token-store identity stable for auth and MMKV subscriptions.
export const simklTokenStore: TokenStore = {
  get: () => getProviderSession(Provider.Simkl),
  set: (session) => setProviderSession(Provider.Simkl, session),
  clear: () => clearProviderSession(Provider.Simkl),
};

/** Simkl API and CDN reads use the same transport on native and web. */
export function simklDeps(): SimklDeps {
  return {
    fetch: httpFetch,
    tokens: simklTokenStore,
    clientId: getClientIdForProvider(Provider.Simkl),
    ...(process.env.EXPO_OS === 'web' ? { publicIdRoute: 'worker' } : {}),
  };
}

/**
 * The web read transport (plan 0018): letterboxd.com sends no CORS headers, so
 * the browser can't call it directly — web reads hit the same-origin Worker
 * proxy (`/api/letterboxd/*`), which relays allowlisted public GET pages
 * server-side. The provider lib keeps building upstream URLs; the rewrite to
 * the proxy prefix lives entirely behind this injected fetch, so native
 * (nitro-fetch direct) and the lib code are untouched. The userscript reads the
 * pages that Cloudflare keeps from the Worker. It can attach while the proxy
 * answers, so a challenge asks for it again.
 */
export const letterboxdWebProxyFetch: HttpFetch = async (input, init) => {
  const url = String(input);
  if (!url.startsWith(LETTERBOXD_BASE_URL)) {
    // The lib only ever builds LETTERBOXD_BASE_URL URLs; anything else is a bug
    // at the call site, not something to relay.
    throw new Error(`unexpected Letterboxd URL: ${url}`);
  }
  const path = url.slice(LETTERBOXD_BASE_URL.length);
  const scripted = readWithLetterboxdUserscript(path);
  if (scripted != null) return scripted;
  const relayed = await fetch(`${LETTERBOXD_WEB_PROXY_BASE_URL}${path}`, init);
  return (relayed.status === 502 ? readWithLetterboxdUserscript(path) : undefined) ?? relayed;
};

/**
 * Real dependency wiring for Letterboxd effects — same state → lib/providers
 * arrow as `traktDeps()`: the username (reads) and the captured web session
 * (writes) live here in state, injected into the provider lib. `webFetch` is
 * the authenticated-WebView write transport (native only; `undefined` on web
 * or when no WebView is mounted), since replayed cookies don't authenticate at
 * Letterboxd's origin (plan 0012). On web, `userscriptFetch` hands the write to
 * Tampermonkey in the user's normal browser session without capturing cookies.
 */
export function letterboxdDeps(): LetterboxdDeps {
  return {
    fetch: process.env.EXPO_OS === 'web' ? letterboxdWebProxyFetch : httpFetch,
    username: getLetterboxdUsername(),
    session: getLetterboxdSession(),
    webFetch: getLetterboxdWebFetch(),
    userscriptFetch: getLetterboxdUserscriptFetch(getLetterboxdUsername()),
    editWebFetch: getLetterboxdEditWebFetch(),
    userscriptEditFetch: getLetterboxdUserscriptEditFetch(getLetterboxdUsername()),
    userscriptWatchlistFetch: getLetterboxdUserscriptWatchlistFetch(getLetterboxdUsername()),
    watchlistWebFetch: getLetterboxdWatchlistWebFetch(),
    listMembershipFetch:
      getLetterboxdUserscriptListMembershipFetch(getLetterboxdUsername()) ??
      getLetterboxdListMembershipFetch(),
    listCreateFetch:
      getLetterboxdUserscriptListCreateFetch(getLetterboxdUsername()) ??
      getLetterboxdListCreateFetch(),
    listRenameFetch:
      getLetterboxdUserscriptListRenameFetch(getLetterboxdUsername()) ??
      getLetterboxdListRenameFetch(),
    listLikeWebFetch: getLetterboxdListLikeWebFetch(),
    userscriptListLikeFetch: getLetterboxdUserscriptListLikeFetch(getLetterboxdUsername()),
  };
}

export function serializdDeps(username?: string | null): SerializdDeps {
  const session = getSerializdSession();
  return {
    fetch: serializdFetch,
    baseUrl: serializdBaseUrl,
    session: username === undefined || session?.username === username ? session : null,
  };
}

// One store object for the app: the refresh single-flight is keyed by its identity.
export const hardcoverTokenStore: TokenStore = {
  get: () => getProviderSession(Provider.Hardcover),
  set: (session) => setProviderSession(Provider.Hardcover, session),
  clear: () => clearProviderSession(Provider.Hardcover),
};

export function hardcoverDeps(): HardcoverDeps {
  return {
    fetch: httpFetch,
    tokens: hardcoverTokenStore,
    clientId: getClientIdForProvider(Provider.Hardcover),
    refreshLock: refreshLock(Provider.Hardcover),
  };
}

export function tmdbDeps(): TmdbDeps {
  return {
    fetch: httpFetch,
    token: tmdbToken(),
  };
}
