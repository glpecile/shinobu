import {
  queryOptions,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseInfiniteQuery,
  useSuspenseQuery,
  type QueryClient,
} from '@tanstack/react-query';
import * as Effect from 'effect/Effect';

import { serializdQueryKeys } from '@/lib/core/query-keys';
import {
  findWatchedShow,
  serializdTrackingListsRead,
  serializdWatchedShowsRead,
} from '@/lib/core/reads';
import {
  getSerializdList,
  getSerializdListLiked,
  getSerializdListsPage,
  setSerializdListLiked,
  type SerializdListEntry,
  type SerializdListKind,
} from '@/lib/providers/serializd/lists';
import { getSerializdDiary } from '@/lib/providers/serializd/diary';
import { getSerializdScore } from '@/lib/providers/serializd/score';
import { getSerializdUserTags } from '@/lib/providers/serializd/tags';
import { getSerializdReviewTags } from '@/lib/providers/serializd/writes';
import { loginToSerializd, validateAuthToken } from '@/lib/providers/serializd/auth';
import type { SerializdSession } from '@/lib/providers/serializd/deps';
import { Provider } from '@/lib/providers/types';
import { useConnectedProviders } from '@/state/session';
import { getSerializdUsername } from '@/state/session/serializd';
import { serializdTrackingState } from '@/lib/providers/serializd/tracking';
import {
  getSerializdUpcoming,
  type SerializdUpcomingEpisode,
} from '@/lib/providers/serializd/upcoming';
import { serializdDeps } from '@/state/deps';
import { appDeps, toQuery } from '@/state/env';

export { serializdDeps };

/**
 * Web connect: exchanges email and password for a session. Rejects with the
 * provider error, whose message is the API's own (wrong password, etc.).
 */
export async function loginSerializd(credentials: {
  email: string;
  password: string;
}): Promise<SerializdSession> {
  const deps = serializdDeps();
  const login = await Effect.runPromise(loginToSerializd(deps, credentials));
  let username = login.username;
  if (username === '') {
    // Some login responses omit the username; validating the token returns it.
    username = await Effect.runPromise(validateAuthToken(deps, login.token)).then(
      (validated) => validated.username,
      () => '',
    );
  }
  return { accessToken: login.token, username };
}

export function validateSerializdToken(token: string): Promise<SerializdSession> {
  return Effect.runPromise(validateAuthToken(serializdDeps(), token)).then((result) => ({
    accessToken: result.token,
    username: result.username,
  }));
}

export { serializdQueryKeys };

/** A later diary page. It is stale together with the first one. */
export function serializdDiaryPageQuery(username: string, page: number) {
  return queryOptions({
    queryKey: [...serializdQueryKeys.diaryHead(username), page],
    queryFn: ({ signal }) =>
      Effect.runPromise(getSerializdDiary(serializdDeps(username), { page }), { signal }),
    retry: false,
  });
}

export function serializdWatchedShowsQuery(username: string | null) {
  return toQuery(serializdWatchedShowsRead(appDeps, username));
}

/** Mounted TV marks share one account-wide read, not a request chain per poster. */
export function useSerializdWatchedShowsQuery(username: string | null) {
  return useQuery({
    ...serializdWatchedShowsQuery(username),
    enabled: username != null,
    throwOnError: false,
  });
}

export function useSerializdTrackingStateQuery({
  tmdbId,
  enabled,
}: {
  tmdbId: number | undefined;
  enabled: boolean;
}) {
  const username = getSerializdUsername();
  const on = enabled && username != null && tmdbId != null;
  const lists = useQuery({
    ...toQuery(serializdTrackingListsRead(appDeps, username)),
    enabled: on,
  });
  const watched = useSerializdWatchedShowsQuery(on ? username : null);
  if (!on || lists.data == null || watched.data == null) return undefined;
  return serializdTrackingState(lists.data, tmdbId, findWatchedShow(watched.data, tmdbId));
}

export function useSuspenseSerializdUpcomingQuery(username: string) {
  return useSuspenseQuery({
    queryKey: serializdQueryKeys.upcoming(username),
    queryFn: ({ signal }) =>
      Effect.runPromise(getSerializdUpcoming(serializdDeps(username)), { signal }),
    staleTime: 60 * 60_000,
  });
}

const SCORE_CACHE_MS = 24 * 60 * 60_000;

export function useSuspenseSerializdScoreQuery(tmdbId: number) {
  return useSuspenseQuery({
    queryKey: serializdQueryKeys.score(tmdbId),
    queryFn: ({ signal }) =>
      Effect.runPromise(getSerializdScore(serializdDeps(), tmdbId), { signal }),
    staleTime: SCORE_CACHE_MS,
    gcTime: SCORE_CACHE_MS,
    retry: false,
  });
}

const LISTS_STALE_MS = 15 * 60_000;

/** Home and View all share pages; only View all fetches successors. */
export function useSuspenseSerializdListsQuery(username: string, kind: SerializdListKind) {
  return useSuspenseInfiniteQuery({
    queryKey: serializdQueryKeys.lists(username, kind),
    queryFn: ({ pageParam, signal }) =>
      Effect.runPromise(
        getSerializdListsPage(serializdDeps(username), { username, kind, page: pageParam }),
        { signal },
      ),
    initialPageParam: 1,
    getNextPageParam: (lastPage, _pages, page) =>
      lastPage.hasNextPage && page < 9999 ? page + 1 : undefined,
    staleTime: LISTS_STALE_MS,
  });
}

export function useSuspenseSerializdListQuery(username: string | null, id: string) {
  return useSuspenseQuery({
    queryKey: serializdQueryKeys.list(username, id),
    queryFn: ({ signal }) =>
      Effect.runPromise(getSerializdList(serializdDeps(username), id), { signal }),
    staleTime: LISTS_STALE_MS,
    gcTime: LISTS_STALE_MS,
  });
}

/** `liked` is undefined until the read answers, and after it fails. */
export function useSerializdListLike(username: string, id: string) {
  const client = useQueryClient();
  const queryKey = serializdQueryKeys.listLike(username, id);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) =>
      Effect.runPromise(getSerializdListLiked(serializdDeps(username), id), { signal }),
    staleTime: LISTS_STALE_MS,
    throwOnError: false,
  });
  const mutation = useMutation({
    mutationKey: queryKey,
    scope: { id: queryKey.join('/') },
    retry: false,
    mutationFn: (liked: boolean) =>
      Effect.runPromise(setSerializdListLiked(serializdDeps(username), { id, liked })),
    onMutate: async (next) => {
      await client.cancelQueries({ queryKey, exact: true });
      const previous = client.getQueryData<boolean>(queryKey);
      client.setQueryData(queryKey, next);
      return previous;
    },
    onError: (_error, _next, previous) => {
      client.setQueryData(queryKey, previous);
      void client.invalidateQueries({ queryKey, exact: true });
    },
    onSuccess: (confirmed) => {
      client.setQueryData(queryKey, confirmed);
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: serializdQueryKeys.lists(username, 'liked') });
    },
  });
  const writing = useIsMutating({ mutationKey: queryKey }) > 0;
  const liked = query.isError ? undefined : query.data;
  return {
    liked,
    setLiked: mutation.mutateAsync,
    recheck: () => query.refetch({ throwOnError: true }),
    isPending: writing || (query.isFetching && (liked == null || mutation.isError)),
  };
}

/** Cache-only resolution keeps list entries usable even without a TMDB token. */
export function findInSerializdListsCache(queryClient: QueryClient, id: string) {
  if (typeof window === 'undefined') return undefined;
  // Same username source as the detail query's key (`getSerializdUsername()`),
  // so a connected-but-invalid session never hides a cached hit.
  return queryClient
    .getQueriesData<{ entries: SerializdListEntry[] }>({
      queryKey: [...serializdQueryKeys.listRoot(), getSerializdUsername() ?? null],
    })
    .flatMap(([, data]) => data?.entries ?? [])
    .find((entry) => entry.item.id === id)?.item;
}

/** Coming Soon cards carry TMDB ids, which a cold details read can't serve without a TMDB token. */
export function findInSerializdUpcomingCache(queryClient: QueryClient, id: string) {
  if (typeof window === 'undefined') return undefined;
  return queryClient
    .getQueriesData<SerializdUpcomingEpisode[]>({
      queryKey: [...serializdQueryKeys.all, 'upcoming'],
    })
    .flatMap(([, data]) => data ?? [])
    .find((episode) => episode.item.id === id)?.item;
}

/** The current tags of a Serializd log, for the edit sheet. */
export function useSerializdReviewTagsQuery(reviewId: number | null) {
  return useQuery({
    queryKey: [...serializdQueryKeys.all, 'review-tags', reviewId] as const,
    queryFn: ({ signal }) =>
      Effect.runPromise(getSerializdReviewTags(serializdDeps(), reviewId ?? 0), { signal }),
    enabled: reviewId != null,
    staleTime: 0,
  });
}

const TAGS_STALE_MS = 6 * 60 * 60_000;
const TAGS_GC_MS = 24 * 60 * 60_000;

/** The member's own tags, for the log sheet's suggestions. A failed read suggests nothing. */
export function useSerializdTagsQuery() {
  const connected = useConnectedProviders();
  const username = connected.includes(Provider.Serializd) ? (getSerializdUsername() ?? '') : '';
  return useQuery({
    queryKey: serializdQueryKeys.tags(username),
    queryFn: ({ signal }) =>
      Effect.runPromise(
        getSerializdUserTags(serializdDeps(username)).pipe(Effect.orElseSucceed(() => [])),
        { signal },
      ),
    enabled: username !== '',
    staleTime: TAGS_STALE_MS,
    gcTime: TAGS_GC_MS,
  });
}
