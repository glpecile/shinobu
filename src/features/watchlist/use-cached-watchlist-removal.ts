import { useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { subscribeWatchlistInputs, watchlistQueryKeys } from '@/state/queries/watchlist';
import { useMangaListQuery } from '@/state/queries/anilist';
import type { NormalizedMediaItem } from '@/types/media';

import { findWatchlistRemoval, type WatchlistRemovalTarget } from './find-watchlist-removal';
import type { WatchlistInputs } from '@/lib/core/watchlist/types';

function subscribeNothing() {
  return () => {};
}

/** Cache-only (never fetches); returns `null` when cold or unheld. */
export function useCachedWatchlistRemoval(
  item: NormalizedMediaItem | null,
  open: boolean,
): WatchlistRemovalTarget | null {
  const queryClient = useQueryClient();
  const subscribed = open && item != null;
  const data = useSyncExternalStore(
    subscribed
      ? (onStoreChange) => subscribeWatchlistInputs(queryClient, onStoreChange)
      : subscribeNothing,
    () => queryClient.getQueryData<WatchlistInputs>(watchlistQueryKeys.inputs()),
    () => undefined,
  );

  const mangaList = useMangaListQuery({ fetch: false, subscribed });

  if (item == null || data == null) return null;
  return findWatchlistRemoval(data, item, mangaList);
}
