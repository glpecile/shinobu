import { keepPreviousData, useQuery } from '@tanstack/react-query';
import * as Effect from 'effect/Effect';

import { traktQueryKeys } from '@/lib/core/query-keys';
import { Provider } from '@/lib/providers/types';
import { exchangeCodeForSession } from '@/lib/providers/trakt/auth';
import {
  getMediaImages,
  getShowWatchedProgress,
  getViewer,
  getWatchedMovies,
  getWatchedShows,
  searchMedia,
  lookupByExternalId,
} from '@/lib/providers/trakt/reads';
import type { NormalizedMediaImages } from '@/lib/providers/trakt/normalize';
import type { MediaType, NormalizedMediaItem } from '@/types/media';
import type { ProviderSession } from '@/types/session';
import { useConnectedProviders } from '@/state/session';
import { connectProviderSession } from '@/state/session/tokens';
import { getClientIdForProvider } from '@/state/session/provider-config';
import { traktDeps, traktTokenStore } from '@/state/deps';

export { traktDeps };

/**
 * Authorization-code → session exchange, run at the Effect boundary so
 * components and session hooks never touch Effect directly (AGENTS.md
 * containment rule). Persists the session on success, which flips
 * `useConnectedProviders` for every subscriber.
 */
export function exchangeTraktCode(params: {
  code: string;
  redirectUri: string;
}): Promise<ProviderSession> {
  const tokens = {
    ...traktTokenStore,
    set: (session: ProviderSession) => connectProviderSession(Provider.Trakt, session),
  };
  return Effect.runPromise(exchangeCodeForSession({ ...traktDeps(), tokens }, params));
}

export { traktQueryKeys };

/** Cold Trakt links need a type: movie and show ID spaces overlap. Public, BYO client ID. */
export function useTraktItemQuery(traktId: number | null, type?: MediaType) {
  const kind = type === 'MOVIE' || type === 'TV' ? type : undefined;
  const enabled = traktId != null && kind != null && getClientIdForProvider(Provider.Trakt) !== '';
  return useQuery({
    queryKey: traktQueryKeys.item(kind, traktId),
    queryFn: ({ signal }) =>
      Effect.runPromise(
        lookupByExternalId(traktDeps(), {
          source: Provider.Trakt,
          id: traktId ?? 0,
          kind: kind === 'MOVIE' ? 'movie' : 'show',
        }),
        { signal },
      ),
    enabled,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

/**
 * Poster/backdrop for one item, recovered lazily: Trakt's 2026-06-30 API
 * change removed images from `/sync/watched/*`, so items sourced from the
 * watched feed arrive with an empty `coverImage`. Only those items trigger the
 * per-item catalogue fetch — trending/search items already carry art and
 * resolve without a request. Art never churns, so the cache entry never goes
 * stale.
 * `loading` includes an enabled recovery read pending its first result, even when paused offline.
 */
export function useTraktMediaImages(
  item: NormalizedMediaItem | undefined,
): NormalizedMediaImages & { loading: boolean } {
  const traktId = item?.externalIds.trakt;
  const type = item?.type ?? 'MOVIE';
  const missingArt = item != null && item.coverImage === '';
  const { data, isPending } = useQuery({
    // Cards that already have art share one idle entry rather than adding one
    // per title, which every cache-wide invalidation would then scan.
    queryKey: traktQueryKeys.images(type, missingArt ? (traktId ?? -1) : -1),
    queryFn: ({ signal }) =>
      Effect.runPromise(getMediaImages(traktDeps(), { type, traktId: traktId ?? -1 }), { signal }),
    enabled: missingArt && traktId != null,
    staleTime: Number.POSITIVE_INFINITY,
  });

  if (item == null || item.coverImage !== '') {
    return {
      coverImage: item?.coverImage ?? '',
      loading: false,
      ...(item?.backdropImage != null ? { backdropImage: item.backdropImage } : {}),
    };
  }
  return { ...(data ?? { coverImage: '' }), loading: traktId != null && isPending };
}

/**
 * Per-episode watched completion for one show (plan 0010). Disabled until
 * Trakt is connected — the seasons view stays usable without it, just no
 * checkmarks. Not suspense: a loading progress read is fine to drop in async.
 */
export function useTraktShowProgressQuery(params: {
  /** Optional so callers that only learn the id conditionally can still hook. */
  traktId: number | undefined;
  enabled?: boolean;
}) {
  const { traktId, enabled = true } = params;
  return useQuery({
    queryKey: traktQueryKeys.showProgress(traktId ?? -1),
    queryFn: ({ signal }) =>
      Effect.runPromise(getShowWatchedProgress(traktDeps(), { traktId: traktId ?? -1 }), {
        signal,
      }),
    enabled: enabled && traktId != null,
  });
}

/**
 * The connected Trakt account's username, for "connected as who" on Manage
 * Trackers. Cached forever: it can't change under a live session, and this is
 * a settings-screen nicety that must not cost a request per visit.
 */
export function useTraktViewerQuery(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: traktQueryKeys.viewer(),
    queryFn: ({ signal }) => Effect.runPromise(getViewer(traktDeps()), { signal }),
    enabled: options.enabled,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
}

export function useWatchedShowsQuery(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: traktQueryKeys.watchedShows(),
    queryFn: ({ signal }) => Effect.runPromise(getWatchedShows(traktDeps()), { signal }),
    enabled: options.enabled,
  });
}

export function useWatchedMoviesQuery(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: traktQueryKeys.watchedMovies(),
    queryFn: ({ signal }) => Effect.runPromise(getWatchedMovies(traktDeps()), { signal }),
    enabled: options.enabled,
  });
}

export interface TraktWatchedInfo {
  plays: number;
  lastWatchedAt: string;
}

/**
 * Whether Trakt already records this item as watched. Movie-like items (movies
 * and anime films — the same `isFilm` reasoning as log routing) resolve
 * against watched movies, where `plays` is the rewatch count; TV resolves
 * against watched shows, where `plays` is the watched-episode count. Returns
 * `null` while Trakt is disconnected, the read is still loading, or the item
 * simply isn't watched.
 */
export function useTraktWatchedInfo(item: NormalizedMediaItem): TraktWatchedInfo | null {
  const connected = useConnectedProviders();
  const traktConnected = connected.includes(Provider.Trakt);
  const movieLike = item.type === 'MOVIE' || (item.type === 'ANIME' && item.isFilm === true);

  const watchedMovies = useWatchedMoviesQuery({
    enabled: traktConnected && movieLike,
  });
  const watchedShows = useWatchedShowsQuery({
    enabled: traktConnected && item.type === 'TV',
  });

  // TMDB-sourced items (a filmography row) carry no Trakt id; the watched
  // feed carries both, so either id is a match.
  const { trakt: traktId, tmdb: tmdbId } = item.externalIds;
  if (!traktConnected || (traktId == null && tmdbId == null)) return null;

  const source = movieLike
    ? watchedMovies.data
    : item.type === 'TV'
      ? watchedShows.data
      : undefined;
  const match = source?.find(
    (entry) =>
      (traktId != null && entry.externalIds.trakt === traktId) ||
      (tmdbId != null && entry.externalIds.tmdb === tmdbId),
  );
  if (match == null || match.currentProgress <= 0) return null;

  return { plays: match.currentProgress, lastWatchedAt: match.lastUpdated };
}

/** One-character queries return noise and burn rate limit — don't fire them. */
export const SEARCH_MIN_QUERY_LENGTH = 2;

/**
 * Public movie/show text search (plan 0009). Disabled until the trimmed query
 * reaches the minimum length; `keepPreviousData` keeps the last results on
 * screen between debounced queries instead of flashing an empty list.
 */
export function useTraktSearchQuery(params: { query: string; limit?: number; enabled?: boolean }) {
  const query = params.query.trim();
  const limit = params.limit ?? 20;
  return useQuery({
    queryKey: traktQueryKeys.search(query, limit),
    queryFn: ({ signal }) =>
      Effect.runPromise(searchMedia(traktDeps(), { query, limit }), { signal }),
    enabled: params.enabled !== false && query.length >= SEARCH_MIN_QUERY_LENGTH,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}
