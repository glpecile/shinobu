import {
  keepPreviousData,
  onlineManager,
  useQuery,
  useQueryClient,
  useSuspenseInfiniteQuery,
  useSuspenseQuery,
  type QueryClient,
} from '@tanstack/react-query';
import * as Effect from 'effect/Effect';
import { useSyncExternalStore } from 'react';

import { anilistKeys } from '@/lib/core/query-keys';
import { anilistCurrentMangaRead, anilistViewerRead } from '@/lib/core/reads';
import { searchFuzzy } from '@/lib/providers/fuzzy-search';
import { Provider } from '@/lib/providers/types';
import { sessionFromImplicitRedirect } from '@/lib/providers/anilist/auth';
import { getAnimeRelations, type AnimeRelations } from '@/lib/providers/anilist/relations';
import { getAniListLibrary } from '@/lib/providers/anilist/library';
import {
  getSeasonalAnime,
  searchAniListStaff,
  searchAniListStudio,
  searchMedia,
  type SeasonalAnimePage,
} from '@/lib/providers/anilist/reads';
import { namesMatch, pickPersonMatch } from '@/lib/providers/tmdb/normalize';
import { humanizeEnum, type AniListMangaEntry } from '@/lib/providers/anilist/normalize';
import type { AnimeFormatFilter, AnimeSeasonWindow } from '@/lib/providers/anilist/season';
import type { MediaType, NormalizedMediaItem } from '@/types/media';
import {
  connectProviderSession,
  getProviderSession,
  onSessionChange,
} from '@/state/session/tokens';
import { SEARCH_MIN_QUERY_LENGTH } from './trakt';
import { anilistDeps, anilistTokenStore } from '@/state/deps';
import { appDeps, appEnv, toQuery } from '@/state/env';
import { aniListSessionRevision } from '@/state/session/anilist-revision';

export { anilistDeps };

/**
 * Implicit-grant return leg (plan 0011 decision 1): the whole "exchange" is
 * parsing the redirect fragment — no network call. Persisting the session
 * flips `useConnectedProviders` for every subscriber, exactly like Trakt's
 * code exchange does. Returns false for redirects without a usable token
 * (denied/malformed) so callers can surface the failure.
 */
export function connectAniListFromRedirect(url: string): boolean {
  const session = sessionFromImplicitRedirect(url, Date.now());
  if (session == null) return false;
  connectProviderSession(Provider.AniList, session);
  return true;
}

// Airing schedules shift on the order of days — revisiting a detail screen
// inside this window rides the cache instead of the 30 req/min budget.
const EPISODES_STALE_MS = 5 * 60_000;

function subscribeNothing() {
  return () => {};
}

function useAniListSessionRevision(active = true) {
  return useSyncExternalStore(
    active ? onSessionChange : subscribeNothing,
    aniListSessionRevision,
    () => 0,
  );
}

export const anilistQueryKeys = {
  ...anilistKeys,
  /** The viewer's recorded state for one media, for the current session. */
  entryState: (mediaId: number) => anilistKeys.entryState(mediaId, aniListSessionRevision()),
};

/**
 * A name→id mapping does not change: AniList staff and studio ids are stable
 * for the life of the entry. Same tier as `tmdbQueryKeys.person`, and it is what
 * keeps a sheet that is opened, closed and re-opened off the 30 req/min budget.
 */
const NAME_RESOLUTION_STALE_MS = 24 * 60 * 60_000;

/** Shared personal library for watched marks and progress, without per-title GraphQL reads. */
export function useAniListLibraryQuery(enabled: boolean) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: anilistQueryKeys.library(),
    queryFn: async ({ signal }) => {
      const deps = anilistDeps();
      const viewer = await queryClient.fetchQuery(toQuery(anilistViewerRead(appEnv(queryClient))));
      return Effect.runPromise(getAniListLibrary(deps, viewer.id), { signal });
    },
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
    throwOnError: false,
  });
}

function currentMangaEntriesOptions(queryClient: QueryClient) {
  return toQuery(anilistCurrentMangaRead(appEnv(queryClient)));
}

const NO_MANGA: readonly NormalizedMediaItem[] = [];

/**
 * The whole cached manga list, for the reading bridge's grouping (plan 0117
 * B6). Cache only: it never fetches, so a removal and the grid it came from
 * group against the same list.
 */
export function cachedMangaList(queryClient: QueryClient): readonly NormalizedMediaItem[] {
  return (
    queryClient
      .getQueryData<AniListMangaEntry[]>(anilistQueryKeys.currentMangaEntries())
      ?.map((entry) => entry.item) ?? NO_MANGA
  );
}

/**
 * The manga list as the reading bridge reads it (plan 0117 B6). It shares the
 * reads' cache entry: `fetch` lets it load the list and refresh it after a
 * log, never on focus. `subscribed: false` holds the last answer without
 * re-rendering, for a surface that's mounted while hidden.
 */
export function useMangaListQuery(options: {
  fetch: boolean;
  subscribed?: boolean;
}): readonly NormalizedMediaItem[] {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    ...currentMangaEntriesOptions(queryClient),
    refetchOnWindowFocus: false,
    enabled: options.fetch,
    subscribed: options.subscribed ?? true,
    select: (entries) => entries.map((entry) => entry.item),
  });
  return data ?? NO_MANGA;
}

/**
 * Continue Reading's manga: CURRENT and REPEATING, newest update first. Never
 * PLANNING, which may reach the reading list but no surface that means "you
 * are partway through this".
 */
export async function fetchReadingManga(queryClient: QueryClient): Promise<NormalizedMediaItem[]> {
  const entries = await queryClient.fetchQuery(currentMangaEntriesOptions(queryClient));
  return entries
    .filter((entry) => entry.status === 'CURRENT' || entry.status === 'REPEATING')
    .map((entry) => entry.item);
}

export function findInCurrentMangaCache(
  queryClient: QueryClient,
  id: string,
): NormalizedMediaItem | undefined {
  return queryClient
    .getQueryData<AniListMangaEntry[]>(anilistQueryKeys.currentMangaEntries())
    ?.find((entry) => entry.item.id === id)?.item;
}

/**
 * Popular anime of the given cour ("Summer 2026") — one cache entry shared by
 * the feed's anime row (capped to `FEED_ROW_ITEM_CAP`) and the seasons
 * explorer, which shows the whole page. 50 is AniList's `perPage` ceiling.
 */
export function fetchSeasonalAnime(
  window: AnimeSeasonWindow,
  format: AnimeFormatFilter = 'TV',
  page = 1,
  signal?: AbortSignal,
): Promise<SeasonalAnimePage> {
  return Effect.runPromise(
    getSeasonalAnime(anilistDeps(), {
      season: window.season,
      year: window.year,
      format,
      limit: SEASONAL_PAGE_SIZE,
      page,
    }),
    { signal },
  );
}

/** AniList's catalogue `perPage` ceiling. */
const SEASONAL_PAGE_SIZE = 50;

/**
 * The seasons explorer's read: every page of one cour, behind `onEndReached`.
 * Page 1 is seeded from the home row's cache entry when it is there, so the
 * explorer opened from "View all" paints from cache and spends no request; a
 * cour the row never fetched costs one, like any other.
 */
export function useSuspenseSeasonalAnimePagesQuery(
  window: AnimeSeasonWindow,
  format: AnimeFormatFilter,
) {
  const queryClient = useQueryClient();
  const rowKey = anilistQueryKeys.seasonalAnime(window, format);
  return useSuspenseInfiniteQuery({
    queryKey: anilistQueryKeys.seasonalAnimePages(window, format),
    queryFn: ({ pageParam, signal }) => fetchSeasonalAnime(window, format, pageParam, signal),
    initialPageParam: 1,
    getNextPageParam: (lastPage, _pages, lastPageParam) =>
      lastPage.hasNextPage ? lastPageParam + 1 : undefined,
    initialData: () => {
      const rowPage = queryClient.getQueryData<SeasonalAnimePage>(rowKey);
      return rowPage == null ? undefined : { pages: [rowPage], pageParams: [1] };
    },
    initialDataUpdatedAt: () => queryClient.getQueryState(rowKey)?.dataUpdatedAt,
    staleTime: SEASONAL_STALE_MS,
  });
}

const SEASONAL_STALE_MS = 15 * 60_000;

/**
 * Complete metadata for an AniList card or cold link, sharing the section read.
 * `null` id: nothing to fetch, the query stays idle.
 */
export function useAnimeByIdQuery(
  mediaId: number | null,
  type: MediaType = 'ANIME',
  active = true,
) {
  const queryClient = useQueryClient();
  useAniListSessionRevision(active);
  return useQuery({
    ...anilistRelationsQuery(queryClient, { mediaId: mediaId ?? 0, type }),
    select: (result) => result.item,
    enabled: mediaId != null && active,
    subscribed: active,
  });
}

/**
 * Related, recommended and tag sections share the metadata, progress and
 * episode read. Related cards are not cached as complete detail records.
 */
export function useSuspenseAniListRelationsQuery(params: { mediaId: number; type: MediaType }) {
  const queryClient = useQueryClient();
  useAniListSessionRevision();
  return useSuspenseQuery(anilistRelationsQuery(queryClient, params));
}

export function anilistRelationsQuery(
  queryClient: QueryClient,
  params: { mediaId: number; type: MediaType },
) {
  const { mediaId } = params;
  const withCredits = params.type === 'MANGA';
  const revision = aniListSessionRevision();
  const session = typeof window === 'undefined' ? null : getProviderSession(Provider.AniList);
  return {
    queryKey: [...anilistQueryKeys.relations(mediaId), revision, withCredits],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const result = await Effect.runPromise(
        getAnimeRelations(
          {
            ...anilistDeps(),
            tokens: {
              ...anilistTokenStore,
              get: () => session,
              clear: () => {
                if (getProviderSession(Provider.AniList)?.accessToken === session?.accessToken)
                  anilistTokenStore.clear();
              },
            },
          },
          { mediaId, withCredits },
        ),
        { signal },
      );
      if (result.item != null)
        queryClient.setQueryData(anilistQueryKeys.anime(mediaId), result.item);
      if (result.entryState != null && revision === aniListSessionRevision()) {
        queryClient.setQueryData(anilistQueryKeys.entryState(mediaId), result.entryState);
      }
      return result;
    },
    staleTime: EPISODES_STALE_MS,
  };
}

/**
 * The one series AniList names as an anime's sequel, with the viewer's entry
 * and its episodes, for carrying a log into the next season. Null when AniList
 * names none or several, or a read fails. Give the sheet at most three seconds
 * to find it, without canceling reads shared by detail screens.
 */
export async function fetchAniListSequel(
  queryClient: QueryClient,
  mediaId: number,
): Promise<AnimeRelations | null> {
  if (!onlineManager.isOnline() || anilistTokenStore.get() == null) return null;
  const revision = aniListSessionRevision();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), 3000);
  });
  try {
    const source = anilistRelationsQuery(queryClient, { mediaId, type: 'ANIME' });
    // The final log invalidates progress. Its relation edges are still useful.
    const cached = queryClient.getQueryData<AnimeRelations>(source.queryKey);
    const entry =
      cached ??
      (await Promise.race([queryClient.fetchQuery({ ...source, retry: false }), deadline]));
    const sequels = (entry?.relations ?? []).filter(
      ({ relation, item }) =>
        relation === humanizeEnum('SEQUEL') && item.type === 'ANIME' && item.isFilm !== true,
    );
    const sequelId = sequels.length === 1 ? sequels[0].item.externalIds.anilist : undefined;
    if (sequelId == null || !onlineManager.isOnline() || revision !== aniListSessionRevision())
      return null;
    const sequel = await Promise.race([
      queryClient.fetchQuery({
        ...anilistRelationsQuery(queryClient, { mediaId: sequelId, type: 'ANIME' }),
        staleTime: 0,
        retry: false,
      }),
      deadline,
    ]);
    return onlineManager.isOnline() && revision === aniListSessionRevision() ? sequel : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Manage Trackers shares the viewer read that list requests already prime. */
export function useAniListViewerQuery(options: { enabled?: boolean } = {}) {
  return useQuery({
    ...toQuery(anilistViewerRead(appDeps)),
    enabled: options.enabled,
  });
}

/**
 * Typo-tolerant title search, `ANIME` for Movies & TV and `MANGA` for the
 * Reading scope — the AniList half of the sectioned search screen. Same enable contract as `useTraktSearchQuery`
 * (the shared minimum-length constant lives there). Never stale: each type is
 * its own entry, and flipping between Titles and Reading must read the cache,
 * not spend the 30 req/min budget.
 * gcTime still drops an
 * entry once nothing shows it.
 */
export function useAniListSearchQuery(params: {
  query: string;
  type: 'ANIME' | 'MANGA';
  limit?: number;
  enabled?: boolean;
}) {
  const query = params.query.trim();
  const limit = params.limit ?? 20;
  const { type } = params;
  return useQuery({
    queryKey: anilistQueryKeys.search(query, limit, type),
    queryFn: ({ signal }) =>
      Effect.runPromise(
        searchFuzzy(query, (search) => searchMedia(anilistDeps(), { query: search, limit, type })),
        { signal },
      ),
    enabled: params.enabled !== false && query.length >= SEARCH_MIN_QUERY_LENGTH,
    // A new query string keeps the last results up while it loads; a new type
    // doesn't, since Titles' anime under the Reading header reads as ignored.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey.at(-1) === type ? previous : undefined,
    staleTime: Number.POSITIVE_INFINITY,
  });
}

export function useAniListStaffSearchQuery(params: { query: string; enabled: boolean }) {
  const query = params.query.trim();
  return useQuery({
    queryKey: anilistQueryKeys.staffSearch(query),
    queryFn: ({ signal }) =>
      Effect.runPromise(searchAniListStaff(anilistDeps(), { name: query, limit: 20 }), { signal }),
    enabled: params.enabled && query.length >= SEARCH_MIN_QUERY_LENGTH,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

/**
 * The viewer's recorded state for one AniList media (entry progress/repeat) —
 * drives rewatch copy and the log reconciliation. Disabled until AniList is
 * connected and the item actually has an anilist id.
 */
export function useAniListEntryStateQuery(params: {
  mediaId: number | undefined;
  enabled?: boolean;
  type?: MediaType;
}) {
  const { mediaId, enabled = true } = params;
  const queryClient = useQueryClient();
  useAniListSessionRevision();
  return useQuery({
    ...anilistRelationsQuery(queryClient, {
      mediaId: mediaId ?? -1,
      type:
        params.type ??
        queryClient.getQueryData<NormalizedMediaItem>(anilistQueryKeys.anime(mediaId ?? -1))
          ?.type ??
        'ANIME',
    }),
    select: (result) => result.entryState,
    enabled: enabled && mediaId != null,
    // Episode navigation shares this read with the accordion. Logs invalidate
    // it immediately; browsing need not recheck unchanged progress every minute.
    staleTime: 5 * 60_000,
  });
}

/**
 * Per-episode air dates and titles for an anime series. Public read, so it
 * works even when AniList is not connected; used both for the detail-screen
 * seasons UI and for gating "Log next episode" when the next episode hasn't
 * aired yet.
 */
export function useAniListEpisodesQuery(params: {
  mediaId: number | undefined;
  enabled?: boolean;
}) {
  const { mediaId, enabled = true } = params;
  const queryClient = useQueryClient();
  useAniListSessionRevision();
  return useQuery({
    ...anilistRelationsQuery(queryClient, { mediaId: mediaId ?? -1, type: 'ANIME' }),
    select: (result) => result.season!,
    enabled: enabled && mediaId != null,
    staleTime: EPISODES_STALE_MS,
  });
}

/**
 * Resolve an AniList staff id on demand. Require an exact folded name or reversed word order
 * before linking.
 */
export function useAniListStaffIdQuery(params: { name: string; enabled?: boolean }) {
  const name = params.name.trim();
  return useQuery({
    queryKey: anilistQueryKeys.staffId(name),
    queryFn: async ({ signal }): Promise<number | null> => {
      const hits = await Effect.runPromise(searchAniListStaff(anilistDeps(), { name }), { signal });
      return exactNameMatchId(hits, name);
    },
    enabled: (params.enabled ?? true) && name !== '',
    staleTime: NAME_RESOLUTION_STALE_MS,
    gcTime: NAME_RESOLUTION_STALE_MS,
  });
}

export function useAniListStudioIdQuery(params: { name: string; enabled?: boolean }) {
  const name = params.name.trim();
  return useQuery({
    queryKey: anilistQueryKeys.studioId(name),
    queryFn: async ({ signal }): Promise<number | null> => {
      const hits = await Effect.runPromise(searchAniListStudio(anilistDeps(), { name }), {
        signal,
      });
      return exactNameMatchId(hits, name);
    },
    enabled: (params.enabled ?? true) && name !== '',
    staleTime: NAME_RESOLUTION_STALE_MS,
    gcTime: NAME_RESOLUTION_STALE_MS,
  });
}

/**
 * `pickPersonMatch` with its top-hit fallback stripped (R13). The matcher's
 * last resort — "the caller opted into name search knowing it's fuzzy" — is
 * right for a lookup route that shows the user what it found and wrong for a
 * link that silently opens a page: most TMDB people simply are not on AniList,
 * so the fallback would deep-link an unrelated staff member far more often than
 * it would be right. Confident match or nothing.
 */
function exactNameMatchId(
  hits: readonly { id: number; name: string }[],
  name: string,
): number | null {
  const match = pickPersonMatch([...hits], name);
  if (match == null || !namesMatch(match.name, name)) return null;
  return match.id;
}

export function useSuspenseAniListEpisodesQuery(params: { mediaId: number }) {
  const { mediaId } = params;
  const queryClient = useQueryClient();
  useAniListSessionRevision();
  return useSuspenseQuery({
    ...anilistRelationsQuery(queryClient, { mediaId, type: 'ANIME' }),
    select: (result) => result.season!,
  });
}
