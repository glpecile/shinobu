import type { QueryClient } from '@tanstack/react-query';

import { SEARCH_QUERY_ROOTS } from '@/lib/core/query-keys';
import type { NormalizedMediaItem } from '@/types/media';

export { SEARCH_QUERY_ROOTS };

/**
 * Resolves a tapped search result from the cached search queries — the step in
 * the details resolution chain (plan 0009) that covers items belonging to no
 * feed row. Both providers are scanned: **manga appears in no feed row at
 * all**, so before plan 0024 U8 (AniList root missing here) every manga result
 * opened straight into "Not found". Cold deep links to TMDB ids fetch instead
 * (`resolve-item.ts`); tracker-keyed ones still miss.
 */
export function findInSearchCache(
  queryClient: QueryClient,
  id: string,
): NormalizedMediaItem | undefined {
  for (const root of Object.values(SEARCH_QUERY_ROOTS)) {
    for (const [, data] of queryClient.getQueriesData<NormalizedMediaItem[]>({ queryKey: root })) {
      // `item?.id`, for the reason spelled out in `diary-pages.ts`: these roots
      // are prefixes, so a sibling query landing under one gets scanned here
      // too, and a resolution helper must degrade to "Not found" rather than
      // throw and take the route's ErrorBoundary with it.
      const found = Array.isArray(data) ? data.find((item) => item?.id === id) : undefined;
      if (found != null) return found;
    }
  }
  return undefined;
}
