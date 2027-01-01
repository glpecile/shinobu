import type { QueryClient } from '@tanstack/react-query';

import type { DiaryPage } from '@/lib/core/diary/pages';
import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedDiaryEntry, NormalizedMediaItem } from '@/types/media';

/** The infinite diary query fetches one slice per advancing provider on each page. */

/** Keep this prefix specific to the diary feed. Its consumers expect infinite pages. */
export const DIARY_QUERY_ROOT = ['diary'] as const;

export const diaryQueryKeys = {
  /** Every account's feed, apart from the per-film plays — what the persister allowlists. */
  feedRoot: () => [...DIARY_QUERY_ROOT, 'feed'] as const,
  /** Keyed by the active provider set and the username-scoped sessions, so
   *  connecting a tracker or reconnecting as another account is a new query,
   *  never the prior account's entries. */
  feed: (providers: readonly ProviderId[], letterboxdUsername: string, serializdUsername: string) =>
    [
      ...diaryQueryKeys.feedRoot(),
      providers.join(','),
      letterboxdUsername,
      serializdUsername,
    ] as const,
  filmPlays: (providers: readonly ProviderId[], ids: NormalizedMediaItem['externalIds']) =>
    [...DIARY_QUERY_ROOT, 'film-plays', providers.join(','), ids] as const,
  /** The TMDB show ids of the loaded AniList series logs (`showTmdbIds`). */
  showTmdbIds: (anilistIds: readonly number[]) =>
    [...DIARY_QUERY_ROOT, 'show-tmdb-ids', anilistIds.join(',')] as const,
  /** The TMDB ids of the loaded Letterboxd films that lack one (`filmTmdbIds`). */
  filmTmdbIds: (slugs: readonly string[]) =>
    [...DIARY_QUERY_ROOT, 'film-tmdb-ids', slugs.join(',')] as const,
};

export function cachedDiaryEntries(queryClient: QueryClient): NormalizedDiaryEntry[] {
  return queryClient
    .getQueriesData<{ pages?: DiaryPage[] }>({ queryKey: DIARY_QUERY_ROOT })
    .flatMap(([, data]) => data?.pages ?? [])
    .flatMap((page) => Object.values(page?.slices ?? {}))
    .flatMap((slice) => slice?.entries ?? []);
}

/**
 * Resolves a diary row's item from the cached diary query — the details
 * resolution chain (plan 0016 KTD7) extends here after the search-cache step,
 * since diary items sit in no feed slot, no search, no TMDB cache. Returns the
 * embedded item, or undefined on a cold deep link.
 *
 * The `entry?.item?.id` guard is belt-and-braces: a malformed row must degrade
 * to "Not found", never throw — a resolution helper that throws takes the
 * route's ErrorBoundary with it.
 */
export function findInDiaryCache(
  queryClient: QueryClient,
  id: string,
): NormalizedDiaryEntry['item'] | undefined {
  for (const [, data] of queryClient.getQueriesData<{ pages?: DiaryPage[] }>({
    queryKey: DIARY_QUERY_ROOT,
  })) {
    for (const page of Array.isArray(data?.pages) ? data.pages : []) {
      for (const slice of Object.values(page?.slices ?? {})) {
        const found = Array.isArray(slice?.entries)
          ? slice.entries.find((entry) => entry?.item?.id === id)
          : undefined;
        if (found != null) return found.item;
      }
    }
  }
  return undefined;
}
