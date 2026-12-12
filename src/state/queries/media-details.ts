import {
  useQuery,
  useQueryClient,
  useSuspenseQuery,
  type QueryClient,
} from '@tanstack/react-query';

import { mediaDetailsRead } from '@/lib/core/media-details';
import { mediaDetailsKeys } from '@/lib/core/query-keys';
import { appEnv, toQuery } from '@/state/env';
import { tmdbToken } from '@/state/session/tmdb-token';
import type { NormalizedMediaItem } from '@/types/media';

import { anilistRelationsQuery } from './anilist';
import { seasonsSourceFor, showSeasonsQueryOptions } from './show-seasons';

/** Detail metadata uses one query with TMDB-first provider fallback. */

export const mediaDetailsQueryKeys = {
  ...mediaDetailsKeys,
  details: (item: NormalizedMediaItem | undefined) =>
    mediaDetailsKeys.details(item, tmdbToken() !== ''),
};

/** Shared with cache-only observers so they retain the real query fetcher. */
export function mediaDetailsQuery(queryClient: QueryClient, item: NormalizedMediaItem | undefined) {
  return toQuery(mediaDetailsRead(appEnv(queryClient), item));
}

/**
 * Starts the reads the details screen suspends on (credits, seasons, AniList
 * relations and episodes) together on press, so they run during the push
 * transition instead of after the screen mounts.
 */
export function usePrefetchMediaDetails() {
  const queryClient = useQueryClient();
  return (item: NormalizedMediaItem) => {
    void queryClient.prefetchQuery(mediaDetailsQuery(queryClient, item));
    const anilistId = item.externalIds.anilist;
    if (anilistId != null) {
      void queryClient.prefetchQuery(
        anilistRelationsQuery(queryClient, { mediaId: anilistId, type: item.type }),
      );
    }
    const seasons = item.type === 'TV' ? seasonsSourceFor(item) : null;
    if (seasons != null) void queryClient.prefetchQuery(showSeasonsQueryOptions(seasons));
  };
}

export function useMediaDetailsQuery(item: NormalizedMediaItem | undefined, active = true) {
  const queryClient = useQueryClient();
  return useQuery({
    ...mediaDetailsQuery(queryClient, item),
    enabled: item != null && active,
    subscribed: active,
  });
}

export function useSuspenseMediaDetailsQuery(item: NormalizedMediaItem) {
  const queryClient = useQueryClient();
  return useSuspenseQuery(mediaDetailsQuery(queryClient, item));
}
