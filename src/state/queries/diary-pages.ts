import type { QueryClient } from '@tanstack/react-query';

import {
  watermarkProviders,
  type DiaryPosture,
  type DiaryProviderState,
} from '@/features/diary/merge';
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
};

export type DiaryCursor = Partial<Record<ProviderId, number>>;

export interface DiarySlice {
  entries: NormalizedDiaryEntry[];
  /** The page to fetch after this one; undefined once exhausted. A failed
   *  fetch keeps its own page so the next advance retries it. */
  next: number | undefined;
  /** How far back the provider's own page order has read: past entries the
   *  normalizer dropped (AniList), or the oldest `dateAdded` while entries sit
   *  on older backdates (Serializd). The merge prefers it over the entries. */
  readTo?: string;
  /** The fetch failed — data, never a thrown query (partial-failure contract). */
  error?: string;
}

export interface DiaryPage {
  slices: Partial<Record<ProviderId, DiarySlice>>;
}

function postureOf(slice: DiarySlice, firstPage: boolean): DiaryPosture {
  if (slice.error != null && firstPage) return { kind: 'failed', error: slice.error };
  if (slice.next == null) return { kind: 'done' };
  return { kind: 'paging', next: slice.next, error: slice.error };
}

/**
 * Folds the loaded pages into one state per provider for the merge: every
 * entry fetched so far, and the pagination posture from its latest slice. A
 * provider whose first page threw drops out (`failed`); one whose later page
 * threw keeps its entries and its place in the watermark, so the next advance
 * retries that page instead of exposing a gap.
 */
export function diaryStates(pages: readonly DiaryPage[]): DiaryProviderState[] {
  const byProvider = new Map<ProviderId, DiaryProviderState>();
  for (const page of pages) {
    for (const [provider, slice] of Object.entries(page.slices) as Array<
      [ProviderId, DiarySlice]
    >) {
      const previous = byProvider.get(provider);
      const entries = previous?.entries ?? [];
      for (const entry of slice.entries) entries.push(entry);
      // The oldest across pages: one page's oldest can be newer than an earlier
      // page's (AniList merges list updates under their first id).
      const readTo =
        previous?.readTo != null && (slice.readTo == null || previous.readTo < slice.readTo)
          ? previous.readTo
          : slice.readTo;
      byProvider.set(provider, {
        provider,
        entries,
        readTo,
        posture: postureOf(slice, previous == null),
      });
    }
  }
  return [...byProvider.values()];
}

/** The next page param: the watermark provider(s) and their next page, or
 *  undefined when nobody has more (plan 0016 KTD3). */
export function nextDiaryCursor(pages: readonly DiaryPage[]): DiaryCursor | undefined {
  const states = diaryStates(pages);
  const advance = watermarkProviders(states);
  const cursor: DiaryCursor = {};
  for (const { provider, posture } of states) {
    if (posture.kind === 'paging' && advance.includes(provider)) cursor[provider] = posture.next;
  }
  return Object.keys(cursor).length > 0 ? cursor : undefined;
}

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
