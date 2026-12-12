import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';
import * as Effect from 'effect/Effect';

import { getListActivity, getViewer } from '@/lib/providers/anilist/reads';
import { getReadingJournal } from '@/lib/providers/hardcover/reads';
import { bridgeBooks } from '@/lib/providers/reading-bridge';
import { getDiary } from '@/lib/providers/letterboxd/diary';
import { aniZipTmdbKind } from '@/lib/providers/mapping/anizip';
import { getSerializdDiary, serializdNextPage } from '@/lib/providers/serializd/diary';
import { providersForFeed } from '@/lib/providers/routing';
import { simklDiaryEntries } from '@/lib/providers/simkl/diary';
import { getHistory, getMovieHistory } from '@/lib/providers/trakt/reads';
import { Provider, type ProviderId } from '@/lib/providers/types';
import type { DiaryDay, NormalizedDiaryEntry, NormalizedMediaItem } from '@/types/media';
import { groupDiaryEntries, mergeDiaryEntries } from '@/features/diary/merge';
import { useDiaryDates, withDiaryDates } from '@/state/prefs/diary-dates';
import { useConnectedProviders } from '@/state/session';
import { getLetterboxdUsername } from '@/state/session/letterboxd';
import { getSerializdUsername } from '@/state/session/serializd';
import { anilistDeps, anilistQueryKeys, useMangaListQuery } from './anilist';
import { hardcoverDeps, hardcoverViewerQuery } from './hardcover';
import {
  diaryQueryKeys,
  diaryStates,
  nextDiaryCursor,
  type DiaryCursor,
  type DiaryPage,
  type DiarySlice,
} from './diary-pages';
import { letterboxdDeps, letterboxdQueryKeys } from './letterboxd';
import { cachedAniZipIds, cachedSimklAnimeIds } from './mapping';
import { serializdDeps } from './serializd';
import type { ProviderFailure } from './settle';
import { fetchSimklLibrary, simklLibraryQuery, simklQueryKeys } from './simkl';
import { traktDeps } from './trakt';

// History is append-mostly. Cache it across diary and detail navigation to stay within
// provider rate budgets.
const PAGE_SIZE = 50;
const DIARY_STALE_MS = 5 * 60_000;

/** The same RSS window serves the diary and every film's dated plays. */
export function letterboxdDiaryQuery() {
  return {
    queryKey: letterboxdQueryKeys.diary(getLetterboxdUsername() ?? ''),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      Effect.runPromise(getDiary(letterboxdDeps(), { page: 1 }), { signal }),
    staleTime: DIARY_STALE_MS,
    // The unified page settles failures itself; don't delay it with retries.
    retry: false,
  };
}

function pageAfter(entries: NormalizedDiaryEntry[], page: number) {
  return entries.length < PAGE_SIZE ? undefined : page + 1;
}

/**
 * The AniList list-activity page fetcher resolves (and caches forever) the
 * viewer id first, exactly like `fetchCurrentAnimeEntries` — steady-state paging spends
 * one request, not two, of the 30 req/min budget.
 */
async function fetchAniListActivityPage(
  queryClient: QueryClient,
  page: number,
  mediaId?: number,
  signal?: AbortSignal,
): Promise<{ entries: NormalizedDiaryEntry[]; hasNextPage: boolean; readTo?: string }> {
  const deps = anilistDeps();
  const viewer = await queryClient.fetchQuery({
    queryKey: anilistQueryKeys.viewer(),
    queryFn: ({ signal: viewerSignal }) =>
      Effect.runPromise(getViewer(deps), { signal: viewerSignal }),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
  return Effect.runPromise(
    getListActivity(deps, { viewerId: viewer.id, page, perPage: PAGE_SIZE, mediaId }),
    { signal },
  );
}

/** ani.zip lookups are cached forever, so this only bounds the cold burst. */
const MAPPING_CONCURRENCY = 4;

/**
 * The AniList ids of the series logs that state no TMDB id. AniList files a
 * sequel cour as its own entry, so without its show's TMDB id the cour's
 * "Ep 3" never collapses with the Serializd or Trakt log of S2E3.
 */
function unbridgedAniListIds(entries: readonly NormalizedDiaryEntry[]): number[] {
  const ids = new Set<number>();
  for (const { provider, item } of entries) {
    const { anilist, tmdb } = item.externalIds;
    if (
      provider === Provider.AniList &&
      item.type === 'ANIME' &&
      item.isFilm !== true &&
      tmdb == null &&
      anilist != null
    ) {
      ids.add(anilist);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

async function showTmdbIds(
  queryClient: QueryClient,
  anilistIds: readonly number[],
): Promise<Record<number, number>> {
  const found: Record<number, number> = {};
  await Effect.runPromise(
    Effect.forEach(
      anilistIds,
      (anilistId) =>
        Effect.promise(async () => {
          const ids = await cachedAniZipIds(queryClient, { anilistId });
          if (ids?.tmdb != null) {
            if (aniZipTmdbKind(ids) === 'tv') found[anilistId] = ids.tmdb;
            return;
          }
          // ani.zip lags a new release by days, so read Simkl as the log path does.
          const simkl = await cachedSimklAnimeIds(queryClient, { anilist: anilistId });
          if (simkl?.tmdb != null) found[anilistId] = simkl.tmdb;
        }),
      { concurrency: MAPPING_CONCURRENCY, discard: true },
    ),
  );
  return found;
}

/**
 * A journal book that is a volume of a work on the AniList list carries the
 * entry's id, so the day can show the work once (plan 0117 B6). It runs on
 * render, so a list that loads after the journal still bridges.
 */
function withBridgedBooks(
  entries: NormalizedDiaryEntry[],
  list: readonly NormalizedMediaItem[],
): NormalizedDiaryEntry[] {
  const bridged = bridgeBooks(
    entries.map((entry) => entry.item),
    list,
  );
  if (bridged.size === 0) return entries;
  return entries.map((entry) => {
    const grouping = bridged.get(entry.item.id);
    return grouping == null
      ? entry
      : { ...entry, item: { ...entry.item, bridgedAniList: grouping } };
  });
}

function withShowTmdbIds(
  entries: NormalizedDiaryEntry[],
  tmdbByAniList: Record<number, number> | undefined,
): NormalizedDiaryEntry[] {
  if (tmdbByAniList == null) return entries;
  return entries.map((entry) => {
    const { anilist, tmdb } = entry.item.externalIds;
    const showTmdb = anilist == null || tmdb != null ? undefined : tmdbByAniList[anilist];
    return showTmdb == null
      ? entry
      : {
          ...entry,
          item: { ...entry.item, externalIds: { ...entry.item.externalIds, tmdb: showTmdb } },
        };
  });
}

type FetchSlice = (
  queryClient: QueryClient,
  page: number,
  signal?: AbortSignal,
) => Promise<Pick<DiarySlice, 'entries' | 'next' | 'readTo'>>;

const FETCH_SLICE: Record<ProviderId, FetchSlice> = {
  trakt: async (_queryClient, page, signal) => {
    const entries = await Effect.runPromise(getHistory(traktDeps(), { page }), { signal });
    return { entries, next: pageAfter(entries, page) };
  },
  anilist: async (queryClient, page, signal) => {
    const { entries, hasNextPage, readTo } = await fetchAniListActivityPage(
      queryClient,
      page,
      undefined,
      signal,
    );
    return { entries, next: hasNextPage ? page + 1 : undefined, readTo };
  },
  // Letterboxd supplies one RSS window. Deeper HTML pages are Cloudflare-walled.
  letterboxd: async (queryClient) => ({
    entries: await queryClient.fetchQuery(letterboxdDiaryQuery()),
    next: undefined,
  }),
  serializd: async (_queryClient, page, signal) => {
    const result = await Effect.runPromise(getSerializdDiary(serializdDeps(), { page }), {
      signal,
    });
    return {
      entries: result.entries,
      next: serializdNextPage(result, page),
      readTo: result.readTo,
    };
  },
  // Simkl's diary is projected from an all-items snapshot, so it has no next page.
  simkl: async (queryClient) => ({
    entries: simklDiaryEntries(await fetchSimklLibrary(queryClient, simklLibraryQuery())),
    next: undefined,
  }),
  hardcover: async (queryClient, page, signal) => {
    const viewer = await queryClient.fetchQuery(hardcoverViewerQuery());
    const { entries, hasNextPage } = await Effect.runPromise(
      getReadingJournal(hardcoverDeps(), { userId: viewer.id, page, perPage: PAGE_SIZE }),
      { signal },
    );
    return { entries, next: hasNextPage ? page + 1 : undefined };
  },
};

/**
 * One diary page: the cursor's providers fetched in parallel, each failure
 * settled into its slice rather than thrown (partial-failure contract — one
 * provider down never blanks the others, and the banner names it). A failed
 * slice keeps its page so the next advance retries it. No automatic retry
 * here: the banner's Retry and pull-to-refresh replay the query.
 */
async function fetchDiaryPage(
  queryClient: QueryClient,
  cursor: DiaryCursor,
  signal?: AbortSignal,
): Promise<DiaryPage> {
  const slices = await Promise.all(
    (Object.entries(cursor) as Array<[ProviderId, number]>).map(
      async ([provider, page]): Promise<[ProviderId, DiarySlice]> => {
        try {
          return [provider, await FETCH_SLICE[provider](queryClient, page, signal)];
        } catch (error: unknown) {
          if (signal?.aborted) throw error;
          const message = error instanceof Error ? error.message : String(error);
          return [provider, { entries: [], next: page, error: message }];
        }
      },
    ),
  );
  return { slices: Object.fromEntries(slices) };
}

/** Everything the feed derives from its pages alone. */
function selectDiaryFeed(data: InfiniteData<DiaryPage, DiaryCursor>) {
  const states = diaryStates(data.pages);
  const merged = mergeDiaryEntries(states);
  return {
    states,
    merged,
    anilistIds: unbridgedAniListIds(merged),
    hasBook: merged.some((entry) => entry.item.type === 'BOOK'),
  };
}

const NO_STATES: ReturnType<typeof diaryStates> = [];
const NO_ENTRIES: NormalizedDiaryEntry[] = [];
const NO_ANILIST_IDS: number[] = [];

/** Read on every render. */
function useDeviceTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Merge independently paged providers behind a watermark to keep the diary in reverse
 * chronological order.
 */
export function useDiaryFeedQuery(): DiaryFeedResult {
  const connected = useConnectedProviders();
  const queryClient = useQueryClient();
  // Device-local zone drives day grouping + headers (plan 0016 R4).
  const timeZone = useDeviceTimeZone();
  const diaryDates = useDiaryDates();

  const readable = providersForFeed(connected);
  // The server snapshot has no readable providers, keeping username reads out of SSR.
  const letterboxdUsername = readable.includes(Provider.Letterboxd)
    ? (getLetterboxdUsername() ?? '')
    : '';
  const serializdUsername = readable.includes(Provider.Serializd)
    ? (getSerializdUsername() ?? '')
    : '';
  const usernames: Partial<Record<ProviderId, string>> = {
    letterboxd: letterboxdUsername,
    serializd: serializdUsername,
  };
  const active = readable.filter((provider) => usernames[provider] !== '');

  const query = useInfiniteQuery({
    queryKey: diaryQueryKeys.feed(active, letterboxdUsername, serializdUsername),
    queryFn: ({ pageParam, signal }) => fetchDiaryPage(queryClient, pageParam, signal),
    initialPageParam: Object.fromEntries(active.map((provider) => [provider, 1])) as DiaryCursor,
    getNextPageParam: (_last, pages) => nextDiaryCursor(pages),
    select: selectDiaryFeed,
    staleTime: DIARY_STALE_MS,
    enabled: active.length > 0,
  });

  const states = query.data?.states ?? NO_STATES;
  const merged = query.data?.merged ?? NO_ENTRIES;
  const anilistIds = query.data?.anilistIds ?? NO_ANILIST_IDS;
  const { data: tmdbByAniList } = useQuery({
    queryKey: diaryQueryKeys.showTmdbIds(anilistIds),
    queryFn: () => showTmdbIds(queryClient, anilistIds),
    enabled: anilistIds.length > 0,
    staleTime: DIARY_STALE_MS,
    // A new page adds ids; the rows already collapsed stay collapsed meanwhile.
    placeholderData: keepPreviousData,
  });

  // Shares Continue Reading's manga list read and its cache entry, and fetches
  // it only once a loaded page holds a book to bridge.
  const mangaList = useMangaListQuery({
    fetch: active.includes(Provider.AniList) && (query.data?.hasBook ?? false),
  });

  const bridged = withBridgedBooks(withShowTmdbIds(merged, tmdbByAniList), mangaList);
  const allFailed = active.length > 0 && states.every((state) => state.posture.kind === 'failed');
  const errors = states.flatMap(({ provider, posture }) =>
    posture.kind === 'done' || posture.error == null ? [] : [{ provider, message: posture.error }],
  );

  const days = groupDiaryEntries(withDiaryDates(bridged, diaryDates), timeZone);
  return {
    days,
    timeZone,
    activeProviders: active,
    entryCount: merged.length,
    isLoading: query.isLoading,
    allFailed,
    errors,
    hasNextPage: query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    fetchNextPage: () => {
      void query.fetchNextPage({ cancelRefetch: false });
    },
    // Refresh the shared reads before the unified page asks for them.
    refetch: async () => {
      await queryClient.cancelQueries({ queryKey: letterboxdQueryKeys.diaryRoot() });
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: simklQueryKeys.allItemsRoot(),
          refetchType: 'none',
        }),
        queryClient.invalidateQueries({
          queryKey: letterboxdQueryKeys.diaryRoot(),
          refetchType: 'none',
        }),
      ]);
      return query.refetch();
    },
  };
}

export interface DiaryFeedResult {
  days: DiaryDay[];
  timeZone: string;
  activeProviders: ProviderId[];
  entryCount: number;
  isLoading: boolean;
  allFailed: boolean;
  errors: ProviderFailure[];
  hasNextPage: boolean;
  isFetchingNextPage: boolean;
  /** Advances only the watermark provider(s), never every cursor at once. */
  fetchNextPage: () => void;
  refetch: () => Promise<unknown>;
}

/**
 * Every logged play of one film, from the providers that date each play:
 * Trakt's per-movie history, AniList's activity for the title, and
 * Letterboxd's RSS window. Simkl keeps only the latest play, which
 * `useWatchedInfo` already carries. Under the diary root, so the log fan-out's
 * diary invalidation refreshes it too. A failing leg drops out; the others
 * still answer.
 */
export function useFilmPlaysQuery(item: NormalizedMediaItem) {
  const queryClient = useQueryClient();
  const providers = providersForFeed(useConnectedProviders());
  const { trakt, anilist, tmdb, letterboxd } = item.externalIds;
  const diaryDates = useDiaryDates();

  return useQuery({
    // Only the ids the fetch reads: the catalogue merge adds others (IMDb) once
    // TMDB answers, which would otherwise refetch every play.
    queryKey: diaryQueryKeys.filmPlays(providers, { trakt, anilist, tmdb, letterboxd }),
    queryFn: async ({ signal }) => {
      const settled = await Promise.allSettled([
        providers.includes(Provider.Trakt) && trakt != null
          ? Effect.runPromise(getMovieHistory(traktDeps(), { traktId: trakt }), { signal })
          : [],
        providers.includes(Provider.AniList) && anilist != null
          ? fetchAniListActivityPage(queryClient, 1, anilist, signal).then(
              (result) => result.entries,
            )
          : [],
        providers.includes(Provider.Letterboxd) && (tmdb != null || letterboxd != null)
          ? queryClient
              .fetchQuery(letterboxdDiaryQuery())
              .then((entries) =>
                entries.filter(
                  (entry) =>
                    (tmdb != null && entry.item.externalIds.tmdb === tmdb) ||
                    (letterboxd != null && entry.item.externalIds.letterboxd === letterboxd),
                ),
              )
          : [],
      ]);
      return settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
    },
    select: (plays) => withDiaryDates(plays, diaryDates),
    enabled: item.type === 'MOVIE' || item.isFilm === true,
    staleTime: DIARY_STALE_MS,
  });
}
