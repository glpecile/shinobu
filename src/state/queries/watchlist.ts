import {
  experimental_streamedQuery as streamedQuery,
  hashKey,
  useQueryClient,
  useSuspenseQuery,
  type QueryClient,
} from '@tanstack/react-query';

import { LIBRARY_STALE_MS } from '@/lib/core/reads';
import { streamGather } from '@/lib/core/settle';
import { NO_WATCHLIST_INPUTS, watchlistGather } from '@/lib/core/watchlist/inputs';
import type { WatchlistInputs } from '@/lib/core/watchlist/types';
import { appEnv } from '@/state/env';
import { currentUsableProviders, useConnectedProviders } from '@/state/session';
import { getLetterboxdUsername } from '@/state/session/letterboxd';
import { getSerializdUsername } from '@/state/session/serializd';

import { anilistQueryKeys } from './anilist';
import { hardcoverQueryKeys } from './hardcover';
import { letterboxdQueryKeys } from './letterboxd';
import { serializdQueryKeys } from './serializd';
import { simklQueryKeys } from './simkl';
import { traktQueryKeys } from './trakt';
import { WATCHLIST_QUERY_ROOT } from './watchlist-cache';

/** Cache watchlist inputs per provider and merge them on read. */

export const watchlistQueryKeys = {
  /** Shared root so the disconnect purge in `state/session` can't drift. */
  all: [...WATCHLIST_QUERY_ROOT],
  inputs: () => [...watchlistQueryKeys.all, 'inputs'] as const,
};

/** Listen only for changes to the gathered inputs, not query creation elsewhere during render. */
export function subscribeWatchlistInputs(queryClient: QueryClient, onStoreChange: () => void) {
  const inputsHash = hashKey(watchlistQueryKeys.inputs());
  return queryClient.getQueryCache().subscribe((event) => {
    if (
      (event.type === 'updated' || event.type === 'removed') &&
      event.query.queryHash === inputsHash
    ) {
      onStoreChange();
    }
  });
}

/**
 * Streams like `upNextOptions`: a cold grid renders once the first provider
 * with rows settles, and a refetch holds the old inputs until all are back.
 */
export function watchlistOptions(queryClient: QueryClient) {
  return {
    queryKey: watchlistQueryKeys.inputs(),
    queryFn: streamedQuery<WatchlistInputs, WatchlistInputs>({
      // Reading the signal lets streamedQuery stop cache writes after a purge.
      streamFn: ({ signal: _signal }) =>
        streamGather(watchlistGather(appEnv(queryClient), currentUsableProviders())),
      reducer: (_previous, partial) => partial,
      initialValue: NO_WATCHLIST_INPUTS,
      refetchMode: 'replace',
    }),
    staleTime: LIBRARY_STALE_MS,
  };
}

/** Mark the provider entries stale before refetching the gather, including on retry. */
export async function refreshWatchlistInputs(queryClient: QueryClient): Promise<void> {
  const username = getLetterboxdUsername();
  const serializdUsername = getSerializdUsername();
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: traktQueryKeys.watchlistRoot() }),
    queryClient.invalidateQueries({
      queryKey: anilistQueryKeys.currentAnimeEntries(),
    }),
    queryClient.invalidateQueries({
      queryKey: anilistQueryKeys.currentMangaEntries(),
    }),
    // Invalidate the whole Simkl prefix because a prior write can move an item out of
    // plan-to-watch.
    queryClient.invalidateQueries({ queryKey: simklQueryKeys.allItemsRoot() }),
    queryClient.invalidateQueries({ queryKey: hardcoverQueryKeys.libraryRoot() }),
    ...(serializdUsername == null
      ? []
      : [
          queryClient.invalidateQueries({
            queryKey: serializdQueryKeys.watchlist(serializdUsername),
          }),
        ]),
    ...(username == null
      ? []
      : [
          // Invalidate page 1 before an active grid can refetch through it.
          queryClient.invalidateQueries({
            queryKey: letterboxdQueryKeys.watchlist(username),
          }),
          queryClient.invalidateQueries({
            queryKey: letterboxdQueryKeys.watchlistPages(username),
          }),
        ]),
  ]);
  await queryClient.refetchQueries({ queryKey: watchlistQueryKeys.inputs() });
}

/**
 * The raw gathered inputs, suspended. Consumers want *entries*, so they go
 * through `features/watchlist/use-watchlist-entries.ts` — this exists for it
 * and for tests, not as a screen-level hook.
 */
export function useSuspenseWatchlistInputsQuery(): WatchlistInputs {
  const queryClient = useQueryClient();
  // Rebinds after a purge, like `useSuspenseUpNextQuery`.
  useConnectedProviders();
  return useSuspenseQuery(watchlistOptions(queryClient)).data;
}
