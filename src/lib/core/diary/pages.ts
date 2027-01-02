import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';

import type { ShinobuEnv } from '@/lib/core/env';
import { cachedAniZipIds, cachedSimklAnimeIds } from '@/lib/core/mapping';
import {
  anilistViewerRead,
  cachedLetterboxdFilm,
  hardcoverViewerRead,
  letterboxdDiaryRead,
  simklLibrary,
} from '@/lib/core/reads';
import { failureMessage } from '@/lib/core/settle';
import { getListActivity } from '@/lib/providers/anilist/reads';
import { getReadingJournal } from '@/lib/providers/hardcover/reads';
import { getDiaryPage } from '@/lib/providers/letterboxd/diary';
import { aniZipTmdbKind } from '@/lib/providers/mapping/anizip';
import { bridgeBooks } from '@/lib/providers/reading-bridge';
import { getSerializdDiary, serializdNextPage } from '@/lib/providers/serializd/diary';
import { simklDiaryEntries } from '@/lib/providers/simkl/diary';
import { getHistory, getMovieHistory } from '@/lib/providers/trakt/reads';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { parseLocalInstant } from '@/lib/time/has-aired';
import { localDay } from '@/lib/time/relative-day';
import type { NormalizedDiaryEntry, NormalizedMediaItem } from '@/types/media';

import {
  filmNameKeys,
  watermarkProviders,
  type DiaryPosture,
  type DiaryProviderState,
} from './merge';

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
  /** The provider has older entries, and a wall keeps this client from them. */
  blocked?: true;
}

export interface DiaryPage {
  slices: Partial<Record<ProviderId, DiarySlice>>;
}

function postureOf(slice: DiarySlice, firstSlice: boolean): DiaryPosture {
  if (slice.error != null && slice.next === 1 && (!firstSlice || slice.entries.length === 0)) {
    return { kind: 'failed', error: slice.error };
  }
  if (slice.next == null) return { kind: 'done', blocked: slice.blocked };
  return { kind: 'paging', next: slice.next, error: slice.error };
}

/**
 * Folds the loaded pages into one state per provider for the merge: every
 * entry fetched so far, and the pagination posture from its latest slice. A
 * provider whose first page threw drops out (`failed`). One whose first page
 * failed in part (Letterboxd with only its RSS logs) gets one retry, then drops
 * out of the watermark with its entries. One whose later page threw keeps its
 * entries and its place in the watermark, so the next advance retries that page
 * instead of exposing a gap.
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

/** The next page param: the watermark provider(s) and their next page, plus any
 *  first page to retry, or undefined when nobody has more (plan 0016 KTD3). */
export function nextDiaryCursor(pages: readonly DiaryPage[]): DiaryCursor | undefined {
  const states = diaryStates(pages);
  const advance = watermarkProviders(states);
  const cursor: DiaryCursor = {};
  for (const { provider, posture } of states) {
    if (posture.kind !== 'paging') continue;
    if (posture.next === 1 || advance.includes(provider)) cursor[provider] = posture.next;
  }
  return Object.keys(cursor).length > 0 ? cursor : undefined;
}

const PAGE_SIZE = 50;

function pageAfter(entries: NormalizedDiaryEntry[], page: number) {
  return entries.length < PAGE_SIZE ? undefined : page + 1;
}

/** One page of the viewer's list activity, for one title when `mediaId` is set. */
function anilistActivity(env: ShinobuEnv, page: number, mediaId?: number) {
  return env.cache
    .getOrFetch(anilistViewerRead(env))
    .pipe(
      Effect.flatMap((viewer) =>
        getListActivity(env.anilist, { viewerId: viewer.id, page, perPage: PAGE_SIZE, mediaId }),
      ),
    );
}

const letterboxdSlice = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  page: number,
): Effect.fn.Return<DiarySlice, unknown> {
  const history: Effect.Effect<DiarySlice, unknown> = getDiaryPage(env.letterboxd, page).pipe(
    Effect.map(({ entries, hasNextPage }) => ({
      entries,
      next: hasNextPage ? page + 1 : undefined,
      readTo: entries.at(-1)?.watchedAt,
    })),
    Effect.catchTag('ProviderBlockedError', () =>
      Effect.succeed<DiarySlice>({ entries: [], next: undefined, blocked: true }),
    ),
  );
  if (page > 1) return yield* history;
  const [recent, first] = yield* Effect.all(
    [
      Effect.result(env.cache.getOrFetch(letterboxdDiaryRead(env))),
      env.platform === 'web'
        ? Effect.succeed<DiarySlice>({ entries: [], next: undefined })
        : Effect.catch(history, (error) =>
            Effect.succeed<DiarySlice>({ entries: [], next: page, error: failureMessage(error) }),
          ),
    ],
    { concurrency: 'unbounded' },
  );
  if (recent._tag === 'Failure') {
    if (first.entries.length === 0) return yield* Effect.fail(recent.failure);
    return first;
  }
  return { ...first, entries: [...recent.success, ...first.entries] };
});

/** One provider's entries on `page`, and its next page. */
const diarySlice = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  provider: ProviderId,
  page: number,
): Effect.fn.Return<DiarySlice, unknown> {
  switch (provider) {
    case Provider.Trakt: {
      const entries = yield* getHistory(env.trakt, { page });
      return { entries, next: pageAfter(entries, page) };
    }
    case Provider.AniList: {
      const { entries, hasNextPage, readTo } = yield* anilistActivity(env, page);
      return { entries, next: hasNextPage ? page + 1 : undefined, readTo };
    }
    case Provider.Letterboxd:
      return yield* letterboxdSlice(env, page);
    case Provider.Serializd: {
      const result = yield* getSerializdDiary(env.serializd, { page });
      return {
        entries: result.entries,
        next: serializdNextPage(result, page),
        readTo: result.readTo,
      };
    }
    // Simkl's diary is projected from an all-items snapshot, so it has no next page.
    case Provider.Simkl:
      return { entries: simklDiaryEntries(yield* simklLibrary(env)), next: undefined };
    case Provider.Hardcover: {
      const viewer = yield* env.cache.getOrFetch(hardcoverViewerRead(env));
      const { entries, hasNextPage } = yield* getReadingJournal(env.hardcover, {
        userId: viewer.id,
        page,
        perPage: PAGE_SIZE,
      });
      return { entries, next: hasNextPage ? page + 1 : undefined };
    }
  }
});

/** Reads one diary page in parallel. Failed slices keep their cursor for retry. Start with page 1 of every provider. */
export function diaryPage(env: ShinobuEnv, cursor: DiaryCursor): Effect.Effect<DiaryPage, unknown> {
  return Effect.forEach(
    Object.entries(cursor) as Array<[ProviderId, number]>,
    ([provider, page]) =>
      diarySlice(env, provider, page).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterrupts(cause)
            ? Effect.failCause(cause)
            : Effect.succeed<DiarySlice>({
                entries: [],
                next: page,
                error: failureMessage(Cause.squash(cause)),
              }),
        ),
        Effect.map((slice) => [provider, slice] as const),
      ),
    { concurrency: 'unbounded' },
  ).pipe(Effect.map((slices) => ({ slices: Object.fromEntries(slices) })));
}

/** ani.zip lookups are cached forever, so this only bounds the cold burst. */
const MAPPING_CONCURRENCY = 4;

/**
 * The AniList ids of the series logs that state no TMDB id. AniList files a
 * sequel cour as its own entry, so without its show's TMDB id the cour's
 * "Ep 3" never collapses with the Serializd or Trakt log of S2E3.
 */
export function unbridgedAniListIds(entries: readonly NormalizedDiaryEntry[]): number[] {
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

/** The TMDB show id of each AniList entry that has one, by AniList id. */
export const showTmdbIds = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  anilistIds: readonly number[],
): Effect.fn.Return<Record<number, number>, unknown> {
  const found: Record<number, number> = {};
  yield* Effect.forEach(
    anilistIds,
    Effect.fnUntraced(function* (anilistId: number) {
      const ids = yield* cachedAniZipIds(env, { anilistId });
      if (ids?.tmdb != null) {
        if (aniZipTmdbKind(ids) === 'tv') found[anilistId] = ids.tmdb;
        return;
      }
      // ani.zip lags a new release by days, so read Simkl as the log path does.
      const simkl = yield* cachedSimklAnimeIds(env, { anilist: anilistId });
      if (simkl?.tmdb != null) found[anilistId] = simkl.tmdb;
    }),
    { concurrency: MAPPING_CONCURRENCY, discard: true },
  );
  return found;
});

/**
 * The slugs of Letterboxd films that state no TMDB id, on a day when another
 * tracker logged only films with other names. One of those can be the same film
 * under another title or year.
 */
export function unbridgedFilmSlugs(entries: readonly NormalizedDiaryEntry[]): string[] {
  const namesByDay = new Map<string, Set<string>>();
  for (const { provider, item, watchedAt } of entries) {
    if (provider === Provider.Letterboxd || (item.type !== 'MOVIE' && !item.isFilm)) continue;
    const instant = parseLocalInstant(watchedAt);
    if (instant == null) continue;
    const day = localDay(instant);
    const names = namesByDay.get(day) ?? new Set<string>();
    for (const name of filmNameKeys(item)) names.add(name);
    namesByDay.set(day, names);
  }
  if (namesByDay.size === 0) return [];
  const slugs = new Set<string>();
  for (const { provider, item, watchedAt } of entries) {
    const { letterboxd, tmdb } = item.externalIds;
    if (provider !== Provider.Letterboxd || letterboxd == null || tmdb != null) continue;
    const names = namesByDay.get(watchedAt);
    if (names != null && !filmNameKeys(item).some((name) => names.has(name))) slugs.add(letterboxd);
  }
  return [...slugs].sort();
}

/** The TMDB id of each film that its Letterboxd page names, by slug. */
export const filmTmdbIds = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  slugs: readonly string[],
): Effect.fn.Return<Record<string, number>, unknown> {
  const found: Record<string, number> = {};
  yield* Effect.forEach(
    slugs,
    Effect.fnUntraced(function* (slug: string) {
      const tmdb = (yield* cachedLetterboxdFilm(env, slug))?.externalIds.tmdb;
      if (tmdb != null) found[slug] = tmdb;
    }),
    { concurrency: MAPPING_CONCURRENCY, discard: true },
  );
  return found;
});

/** Adds the AniList work id to journal books that are volumes of that work. */
export function withBridgedBooks(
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

function withTmdbIds(
  entries: NormalizedDiaryEntry[],
  tmdbOf: (ids: NormalizedMediaItem['externalIds']) => number | undefined,
): NormalizedDiaryEntry[] {
  return entries.map((entry) => {
    const ids = entry.item.externalIds;
    const tmdb = ids.tmdb == null ? tmdbOf(ids) : undefined;
    return tmdb == null
      ? entry
      : { ...entry, item: { ...entry.item, externalIds: { ...ids, tmdb } } };
  });
}

export function withShowTmdbIds(
  entries: NormalizedDiaryEntry[],
  tmdbByAniList: Record<number, number> | undefined,
): NormalizedDiaryEntry[] {
  if (tmdbByAniList == null) return entries;
  return withTmdbIds(entries, ({ anilist }) =>
    anilist == null ? undefined : tmdbByAniList[anilist],
  );
}

export function withFilmTmdbIds(
  entries: NormalizedDiaryEntry[],
  tmdbBySlug: Record<string, number> | undefined,
): NormalizedDiaryEntry[] {
  if (tmdbBySlug == null) return entries;
  return withTmdbIds(entries, ({ letterboxd }) =>
    letterboxd == null ? undefined : tmdbBySlug[letterboxd],
  );
}

/**
 * Every logged play of one film, from the providers that date each play:
 * Trakt's per-movie history, AniList's activity for the title, and
 * Letterboxd's RSS window. A failing leg drops out; the others still answer.
 */
export function filmPlays(
  env: ShinobuEnv,
  item: NormalizedMediaItem,
  providers: readonly ProviderId[],
): Effect.Effect<NormalizedDiaryEntry[]> {
  const { trakt, anilist, tmdb, letterboxd } = item.externalIds;
  const legs: Effect.Effect<NormalizedDiaryEntry[], unknown>[] = [];
  if (providers.includes(Provider.Trakt) && trakt != null) {
    legs.push(getMovieHistory(env.trakt, { traktId: trakt }));
  }
  if (providers.includes(Provider.AniList) && anilist != null) {
    legs.push(Effect.map(anilistActivity(env, 1, anilist), (result) => result.entries));
  }
  if (providers.includes(Provider.Letterboxd) && (tmdb != null || letterboxd != null)) {
    legs.push(
      Effect.map(env.cache.getOrFetch(letterboxdDiaryRead(env)), (entries) =>
        entries.filter(
          (entry) =>
            (tmdb != null && entry.item.externalIds.tmdb === tmdb) ||
            (letterboxd != null && entry.item.externalIds.letterboxd === letterboxd),
        ),
      ),
    );
  }
  return Effect.forEach(
    legs,
    (leg) => leg.pipe(Effect.catch(() => Effect.succeed<NormalizedDiaryEntry[]>([]))),
    { concurrency: 'unbounded' },
  ).pipe(Effect.map((plays) => plays.flat()));
}
