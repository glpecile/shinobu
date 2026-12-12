import {
  experimental_streamedQuery as streamedQuery,
  useQueryClient,
  useSuspenseQuery,
  type QueryClient,
} from '@tanstack/react-query';

import { computeUpNext } from '@/lib/core/up-next/compute';
import { NO_UP_NEXT_INPUTS, upNextGather } from '@/lib/core/up-next/inputs';
import type { UpNextData, UpNextInputs } from '@/lib/core/up-next/types';
import { streamGather } from '@/lib/core/settle';
import { appEnv } from '@/state/env';
import { currentUsableProviders, useConnectedProviders } from '@/state/session';
import { getLetterboxdUsername } from '@/state/session/letterboxd';

import { anilistQueryKeys } from './anilist';
import { letterboxdQueryKeys } from './letterboxd';
import { simklQueryKeys } from './simkl';
import { traktQueryKeys } from './trakt';
import { UP_NEXT_QUERY_ROOT } from './up-next-cache';

/**
 * Cache the raw provider inputs so the render-time clock can move items between sections
 * without a refetch.
 */

export const upNextQueryKeys = {
  all: [...UP_NEXT_QUERY_ROOT],
  inputs: () => [...upNextQueryKeys.all, 'inputs'] as const,
};

/**
 * A cold slot streams: the sections render once the first source with inputs
 * settles, and the rest join as they arrive. `replace` keeps a refetch on the
 * old inputs until every source is back, so a restored or refreshed slot never
 * shrinks to a partial one.
 * Each fetch reads `currentUsableProviders` when it starts.
 */
export function upNextOptions(queryClient: QueryClient) {
  return {
    queryKey: upNextQueryKeys.inputs(),
    queryFn: streamedQuery<UpNextInputs, UpNextInputs>({
      // Reading the signal lets streamedQuery stop cache writes after a purge.
      streamFn: ({ signal: _signal }) =>
        streamGather(upNextGather(appEnv(queryClient), currentUsableProviders())),
      reducer: (_previous, partial) => partial,
      initialValue: NO_UP_NEXT_INPUTS,
      refetchMode: 'replace',
    }),
  };
}

/**
 * Warm the slot without observing it — the app-foreground path (`UpNextPrefetch`).
 * `prefetchQuery` honours the client's `staleTime`, so returning to a still-fresh
 * app is a no-op rather than another run of the fan.
 */
export function prefetchUpNextInputs(queryClient: QueryClient): Promise<void> {
  return queryClient.prefetchQuery(upNextOptions(queryClient));
}

/**
 * Mark the source queries stale before refreshing the gather. Otherwise their fetches can
 * reuse cached data.
 */
export async function refreshUpNextInputs(queryClient: QueryClient): Promise<void> {
  const username = getLetterboxdUsername();
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: traktQueryKeys.watchedShows() }),
    queryClient.invalidateQueries({ queryKey: traktQueryKeys.showProgress(0).slice(0, -1) }),
    queryClient.invalidateQueries({ queryKey: traktQueryKeys.myCalendarRoot() }),
    queryClient.invalidateQueries({ queryKey: simklQueryKeys.allItemsRoot() }),
    queryClient.invalidateQueries({ queryKey: anilistQueryKeys.currentAnimeEntries() }),
    ...(username == null
      ? []
      : [queryClient.invalidateQueries({ queryKey: letterboxdQueryKeys.watchlist(username) })]),
  ]);
  await queryClient.refetchQueries({ queryKey: upNextQueryKeys.inputs() });
}

export interface UpNextResult extends UpNextData {
  errors: UpNextInputs['errors'];
  /**
   * The clock this render's split was computed against — passed down so cards
   * label their badges from the same instant the sections were built from.
   */
  now: Date;
}

/**
 * Both Up Next sections, computed from cached inputs against the caller's
 * `now` — clock state the caller refreshes (`UpNextSection`), so an airing
 * moves sections without a refetch. Suspense variant — mount it under a `SuspenseSection` like every other feed
 * row.
 */
export function useSuspenseUpNextQuery(now: Date): UpNextResult {
  const queryClient = useQueryClient();
  // Re-renders on a session change, which rebinds the observer to a rebuilt
  // query after `purgeProviderQueries` removes this one; observers aren't told.
  useConnectedProviders();
  const { data } = useSuspenseQuery(upNextOptions(queryClient));
  return { ...computeUpNext(data, now), errors: data.errors, now };
}
