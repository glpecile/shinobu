import {
  infiniteQueryOptions,
  skipToken,
  useInfiniteQuery,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
  type QueryClient,
} from '@tanstack/react-query';
import * as Effect from 'effect/Effect';

import { letterboxdQueryKeys } from '@/lib/core/query-keys';
import {
  letterboxdFilmRead,
  letterboxdFilmWatchRead,
  letterboxdSlugRead,
  letterboxdWatchlistPages,
  letterboxdWatchlistRead,
} from '@/lib/core/reads';
import { httpFetch } from '@/lib/http/client';
import { ProviderNetworkError } from '@/lib/providers/errors';
import {
  getListsPage,
  getListFilmsPage,
  setListLiked,
  type LetterboxdListKind,
  type LetterboxdListFilmsPage,
} from '@/lib/providers/letterboxd/lists';
import { getUserTags, type LetterboxdTag } from '@/lib/providers/letterboxd/tags';
import { checkUsernameExists } from '@/lib/providers/letterboxd/watchlist';
import { Provider } from '@/lib/providers/types';
import { getLetterboxdUsername } from '@/state/session/letterboxd';
import { useConnectedProviders } from '@/state/session';
import { useTmdbToken } from '@/state/session/tmdb-token';
import type { NormalizedMediaItem } from '@/types/media';

import { isRetryable } from './query-client';
import { letterboxdDeps, letterboxdWebProxyFetch } from '@/state/deps';
import { appDeps, appEnv, toPagesQuery, toQuery } from '@/state/env';

export { letterboxdDeps };

/**
 * Connect-time username validation at the Effect boundary. Native hits the RSS
 * URL directly; web goes through the same-origin proxy (plan 0018) — before it,
 * web saved unvalidated because the fetch itself was CORS-blocked.
 */
export function validateLetterboxdUsername(username: string): Promise<boolean> {
  const fetch = process.env.EXPO_OS === 'web' ? letterboxdWebProxyFetch : httpFetch;
  return Effect.runPromise(checkUsernameExists({ fetch }, username));
}

export { letterboxdQueryKeys };

/**
 * A failed constructed CDN URL recovers its poster from the film identity read,
 * which a list's progress already makes, so the film page downloads once.
 */
export function useLetterboxdPosterQuery(uri: string | null, failed: boolean) {
  const slug = uri?.match(
    /^https:\/\/a\.ltrbxd\.com\/resized\/film-poster\/(?:\d\/)+\d+-([a-z0-9]+(?:-[a-z0-9]+)*)-0-\d+-0-\d+-crop\.jpg(?:\?[^#]*)?$/,
  )?.[1];
  return useQuery({
    ...letterboxdFilmQuery(slug ?? null, useTmdbToken() !== ''),
    enabled: failed && slug != null,
    select: (film) => (film == null || film.coverImage === '' ? null : film.coverImage),
    retryOnMount: false,
  });
}

/** Cloudflare challenged the read: a 403 from Letterboxd, or a 502 from the web relay. */
export function isLetterboxdChallenged(error: Error | null): boolean {
  return error instanceof ProviderNetworkError && [403, 502].includes(error.status ?? 0);
}

function retryPublicRead(failureCount: number, error: Error) {
  return failureCount < 1 && isRetryable(error) && !isLetterboxdChallenged(error);
}

/** Rails and View all share pages; only the full screen requests successors. */
function letterboxdListsOptions(username: string, kind: LetterboxdListKind) {
  return infiniteQueryOptions({
    queryKey: letterboxdQueryKeys.lists(username, kind),
    queryFn: ({ pageParam, signal }) =>
      Effect.runPromise(
        getListsPage({ ...letterboxdDeps(), username }, { kind, page: pageParam }),
        { signal },
      ),
    initialPageParam: 1,
    getNextPageParam: (lastPage, _pages, lastPageParam) =>
      lastPage.hasNextPage && lastPageParam < 9999 ? lastPageParam + 1 : undefined,
    staleTime: 15 * 60_000,
    retry: retryPublicRead,
    retryOnMount: false,
  });
}

/** Optional home rows never throw expected transport errors into React/LogBox. */
export function useLetterboxdListsQuery(username: string, kind: LetterboxdListKind) {
  return useInfiniteQuery({ ...letterboxdListsOptions(username, kind), throwOnError: false });
}

/** Suspend only loading; request failures stay in the cache for inline recovery, not LogBox. */
export function useSuspenseLetterboxdListsQuery(username: string, kind: LetterboxdListKind) {
  const client = useQueryClient();
  const query = useLetterboxdListsQuery(username, kind);
  if (query.isPending) throw client.prefetchInfiniteQuery(letterboxdListsOptions(username, kind));
  return query;
}

export function useSuspenseLetterboxdListFilmsQuery(owner: string, slug: string) {
  const client = useQueryClient();
  const options = infiniteQueryOptions({
    queryKey: letterboxdQueryKeys.listFilms(owner, slug),
    queryFn: ({ pageParam, signal }) =>
      Effect.runPromise(getListFilmsPage(letterboxdDeps(), { owner, slug, page: pageParam }), {
        signal,
      }),
    initialPageParam: 1,
    getNextPageParam: (lastPage, _pages, lastPageParam) =>
      lastPage.hasNextPage && lastPageParam < 9999 ? lastPageParam + 1 : undefined,
    staleTime: 15 * 60_000,
    retry: retryPublicRead,
    retryOnMount: false,
    throwOnError: false,
  });
  const query = useInfiniteQuery(options);
  if (query.isPending) throw client.prefetchInfiniteQuery(options);
  return query;
}

/** Loaded membership is positive evidence only; an incomplete index cannot prove absence. */
export function useLetterboxdListLike(username: string, owner: string, slug: string) {
  const queryClient = useQueryClient();
  const queryKey = letterboxdQueryKeys.listLike(username, owner, slug);
  const lists = useInfiniteQuery({
    ...letterboxdListsOptions(username, 'liked'),
    enabled: false,
  });
  const likeState = useQuery<boolean>({ queryKey, queryFn: skipToken, staleTime: Infinity });
  const listed = lists.data?.pages.some((page) =>
    page.lists.some(
      (list) => list.owner.toLowerCase() === owner.toLowerCase() && list.slug === slug,
    ),
  );
  const complete = lists.data?.pages.at(-1)?.hasNextPage === false;
  const currentLiked = likeState.data ?? (listed ? true : complete ? false : undefined);
  const pending = useIsMutating({ mutationKey: queryKey }) > 0;
  const mutation = useMutation({
    mutationKey: queryKey,
    scope: { id: queryKey.join('/') },
    mutationFn: (liked: boolean) =>
      Effect.runPromise(setListLiked(letterboxdDeps(), { owner, slug, liked })),
    onMutate: (next: boolean) => {
      const previous = queryClient.getQueryData<boolean>(queryKey) ?? currentLiked;
      queryClient.setQueryData(queryKey, next);
      return previous;
    },
    onError: (_error, _next, previous) => {
      if (previous == null) queryClient.removeQueries({ queryKey, exact: true });
      else queryClient.setQueryData(queryKey, previous);
    },
    onSuccess: (confirmed: boolean) => {
      queryClient.setQueryData(queryKey, confirmed);
    },
    onSettled: () =>
      queryClient.invalidateQueries({ queryKey: letterboxdQueryKeys.lists(username, 'liked') }),
    retry: false,
  });
  return { ...mutation, liked: currentLiked, isPending: mutation.isPending || pending };
}

/** List-only films aren't in the home/watchlist feed; details must reuse their source pages. */
export function findInLetterboxdListsCache(queryClient: QueryClient, id: string) {
  return queryClient
    .getQueriesData<{ pages: LetterboxdListFilmsPage[] }>({
      queryKey: letterboxdQueryKeys.listFilmsRoot(),
    })
    .flatMap(([, data]) => data?.pages.flatMap((page) => page.items) ?? [])
    .find((item) => item.id === id);
}

export function letterboxdFilmQuery(slug: string | null, hasTmdb: boolean) {
  return {
    ...toQuery(letterboxdFilmRead(appDeps, slug ?? '', hasTmdb)),
    enabled: slug != null,
    throwOnError: false,
  };
}

export function useLetterboxdFilmQuery(slug: string | null, active = true) {
  const query = letterboxdFilmQuery(slug, useTmdbToken() !== '');
  return useQuery({ ...query, enabled: query.enabled && active, subscribed: active });
}

export function useSuspenseLetterboxdFilmQuery(slug: string) {
  const { queryKey, queryFn, staleTime, retry } = letterboxdFilmQuery(slug, useTmdbToken() !== '');
  return useSuspenseQuery({ queryKey, queryFn, staleTime, retry });
}

export function useSuspenseLetterboxdSlugQuery(tmdbId: number) {
  return useSuspenseQuery(toQuery(letterboxdSlugRead(appDeps, tmdbId)));
}

/** Account-keyed watches are independent of the public film identity cache. */
export function letterboxdFilmWatchQuery(
  queryClient: QueryClient,
  username: string | null,
  item: NormalizedMediaItem,
) {
  const filmLike = item.type === 'MOVIE' || item.isFilm === true;
  return {
    ...toQuery(letterboxdFilmWatchRead(appEnv(queryClient), username, item)),
    enabled:
      username != null &&
      filmLike &&
      (item.externalIds.letterboxd != null || item.externalIds.tmdb != null),
    throwOnError: false,
  };
}

/**
 * A tag vocabulary changes on the order of weeks, and this query fires every
 * time a log sheet opens — so it is cached hard, and kept in the cache well
 * past the sheet's lifetime (the default 5-minute gcTime would evict it
 * between two logs and refetch a 69 KB page for nothing).
 */
const TAGS_STALE_MS = 6 * 60 * 60_000;
const TAGS_GC_MS = 24 * 60 * 60_000;

/**
 * The tags this member already uses, most-used first — the suggestion source
 * behind the log sheet's tag picker. Disabled until Letterboxd is connected;
 * on web the read runs through the Worker proxy's third allowlist rule
 * (plan 0018 contract unchanged — `worker/api/letterboxd-proxy.ts`).
 *
 * Suggestions are an enhancement, never a dependency: a failed read stays in
 * the query, and the picker says so only when it has no other tag to show.
 */
export function useLetterboxdTagsQuery() {
  const connected = useConnectedProviders();
  // Same SSR gate as the watchlist hooks: `connected` is empty in the server
  // snapshot, so the
  // MMKV username read below only ever runs on the client.
  const username = connected.includes(Provider.Letterboxd) ? (getLetterboxdUsername() ?? '') : '';

  return useQuery({
    queryKey: letterboxdQueryKeys.tags(username),
    queryFn: ({ signal }): Promise<LetterboxdTag[]> =>
      Effect.runPromise(getUserTags(letterboxdDeps()), { signal }),
    enabled: username !== '',
    staleTime: TAGS_STALE_MS,
    gcTime: TAGS_GC_MS,
    retry: retryPublicRead,
    retryOnMount: false,
    throwOnError: false,
  });
}

/**
 * The whole watchlist, one page (28 films) per cursor — behind the row's
 * "View all" grid (plan 0024 U9). A short page ends the
 * list, and the page number *is* the cursor. Pages
 * already loaded stay loaded when a later one fails, so the grid degrades to a
 * footer retry rather than a blank screen.
 */
export function useLetterboxdWatchlistPagesQuery() {
  const connected = useConnectedProviders();
  // Same SSR gate as the single-page hook above: `connected` is empty in the
  // server snapshot, so the MMKV read only ever runs on the client.
  const username = connected.includes(Provider.Letterboxd) ? (getLetterboxdUsername() ?? '') : '';

  const queryClient = useQueryClient();

  return useInfiniteQuery({
    ...letterboxdWatchlistPagesOptions(queryClient, username),
    enabled: username !== '',
  });
}

export function letterboxdWatchlistOptions(username: string) {
  return toQuery(letterboxdWatchlistRead(appDeps, username));
}

export function letterboxdWatchlistPagesOptions(queryClient: QueryClient, username: string) {
  return toPagesQuery(letterboxdWatchlistPages(appEnv(queryClient), username));
}
