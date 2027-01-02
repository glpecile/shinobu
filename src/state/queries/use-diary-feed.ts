import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';

import { groupDiaryEntries, mergeDiaryEntries } from '@/lib/core/diary/merge';
import {
  diaryPage,
  diaryStates,
  filmPlays,
  filmTmdbIds,
  nextDiaryCursor,
  showTmdbIds,
  unbridgedAniListIds,
  unbridgedFilmSlugs,
  withBridgedBooks,
  withFilmTmdbIds,
  withShowTmdbIds,
  type DiaryCursor,
  type DiaryPage,
} from '@/lib/core/diary/pages';
import { DIARY_STALE_MS } from '@/lib/core/reads';
import type { ProviderFailure } from '@/lib/core/settle';
import { providersForFeed } from '@/lib/providers/routing';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { appEnv, runCore } from '@/state/env';
import { useDiaryDates, withDiaryDates } from '@/state/prefs/diary-dates';
import { useConnectedProviders } from '@/state/session';
import { letterboxdDiaryUrl } from '@/lib/providers/letterboxd/diary';
import { getLetterboxdUsername } from '@/state/session/letterboxd';
import { getSerializdUsername } from '@/state/session/serializd';
import type { DiaryDay, NormalizedDiaryEntry, NormalizedMediaItem } from '@/types/media';

import { useMangaListQuery } from './anilist';
import { diaryQueryKeys } from './diary-pages';
import { letterboxdQueryKeys } from './letterboxd';
import { simklQueryKeys } from './simkl';

/** Everything the feed derives from its pages alone. */
function selectDiaryFeed(data: InfiniteData<DiaryPage, DiaryCursor>) {
  const states = diaryStates(data.pages);
  const merged = mergeDiaryEntries(states);
  return {
    states,
    merged,
    anilistIds: unbridgedAniListIds(merged),
    filmSlugs: unbridgedFilmSlugs(merged),
    hasBook: merged.some((entry) => entry.item.type === 'BOOK'),
  };
}

const NO_STATES: ReturnType<typeof diaryStates> = [];
const NO_ENTRIES: NormalizedDiaryEntry[] = [];
const NO_ANILIST_IDS: number[] = [];
const NO_FILM_SLUGS: string[] = [];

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
  const env = appEnv(queryClient);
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
    queryFn: ({ pageParam, signal }) => runCore(diaryPage(env, pageParam), signal),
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
    queryFn: () => runCore(showTmdbIds(env, anilistIds)),
    enabled: anilistIds.length > 0,
    staleTime: DIARY_STALE_MS,
    // A new page adds ids; the rows already collapsed stay collapsed meanwhile.
    placeholderData: keepPreviousData,
  });
  const filmSlugs = query.data?.filmSlugs ?? NO_FILM_SLUGS;
  const { data: tmdbBySlug } = useQuery({
    queryKey: diaryQueryKeys.filmTmdbIds(filmSlugs),
    queryFn: () => runCore(filmTmdbIds(env, filmSlugs)),
    enabled: filmSlugs.length > 0,
    staleTime: DIARY_STALE_MS,
    placeholderData: keepPreviousData,
  });

  // Shares Continue Reading's manga list read and its cache entry, and fetches
  // it only once a loaded page holds a book to bridge.
  const mangaList = useMangaListQuery({
    fetch: active.includes(Provider.AniList) && (query.data?.hasBook ?? false),
  });

  const bridged = withBridgedBooks(
    withFilmTmdbIds(withShowTmdbIds(merged, tmdbByAniList), tmdbBySlug),
    mangaList,
  );
  const allFailed =
    active.length > 0 &&
    states.every(({ posture, entries }) => posture.kind === 'failed' && entries.length === 0);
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
    blockedDiaryUrl:
      query.hasNextPage ||
      !states.some(({ posture }) => posture.kind === 'done' && posture.blocked === true)
        ? null
        : letterboxdDiaryUrl(letterboxdUsername),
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
  /** The Letterboxd diary, once every page loaded but a wall hides its older logs. */
  blockedDiaryUrl: string | null;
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
    queryFn: ({ signal }) => runCore(filmPlays(appEnv(queryClient), item, providers), signal),
    select: (plays) => withDiaryDates(plays, diaryDates),
    enabled: item.type === 'MOVIE' || item.isFilm === true,
    staleTime: DIARY_STALE_MS,
  });
}
