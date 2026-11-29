import * as Effect from 'effect/Effect';

import { ProviderAuthError, type ProviderError } from '@/lib/providers/errors';
import { Provider } from '@/lib/providers/types';
import type { NormalizedDiaryEntry } from '@/types/media';
import type { SerializdDeps } from './deps';
import { serializdHttp } from './http';
import { normalizeDiaryReview, type SerializdDiaryReview } from './normalize';
import { isYearBasedSeason } from './season-id';

const provider = Provider.Serializd;

/** One page of the diary plus the server's total-page count (drives paging). */
export interface SerializdDiaryPage {
  entries: NormalizedDiaryEntry[];
  totalPages: number;
  /** The page's oldest `dateAdded`. The server pages by `backdate`, which is no later. */
  readTo?: string;
}

interface RawDiaryResponse {
  reviews?: SerializdDiaryReview[];
  totalPages?: number;
  totalReviews?: number;
}

/**
 * The next page param from a loaded page (R11): pages are 1-indexed, so page
 * `current` has a successor while `current < totalPages`, else `undefined`
 * (exhausted). Unlike Letterboxd's single RSS window this is a real paginated
 * infinite query.
 */
export function serializdNextPage(page: SerializdDiaryPage, current: number): number | undefined {
  return current < page.totalPages ? current + 1 : undefined;
}

/**
 * `GET /user/{username}/diary?page=N` → a normalized page (R11). Works on every
 * platform (native direct, web via the proxy — R13); the `EXPO_OS !== 'web'`
 * Letterboxd gate must NOT be copied. A missing session username is a dead
 * session (reconnect), never a silent empty diary.
 */
export function getSerializdDiary(
  deps: SerializdDeps,
  params: { page: number },
): Effect.Effect<SerializdDiaryPage, ProviderError> {
  return diaryPage(deps, params.page).pipe(
    Effect.map((raw) => {
      const fetchedAt = new Date().toISOString();
      const reviews = raw.reviews ?? [];
      const oldest = Math.min(...reviews.map((review) => Date.parse(review.dateAdded)));
      return {
        entries: reviews.map((review) => normalizeDiaryReview(review, fetchedAt)),
        totalPages: raw.totalPages ?? params.page,
        readTo: Number.isFinite(oldest) ? new Date(oldest).toISOString() : undefined,
      };
    }),
  );
}

function diaryPage(
  deps: SerializdDeps,
  page: number,
): Effect.Effect<RawDiaryResponse, ProviderError> {
  const username = deps.session?.username;
  if (username == null || username === '') {
    return Effect.fail(new ProviderAuthError({ provider, refreshFailed: true }));
  }
  return serializdHttp<RawDiaryResponse>(
    deps,
    `/user/${encodeURIComponent(username)}/diary?page=${page}`,
  );
}

/** Covers a device clock ahead of Serializd's (plan 0124). */
export const SERIALIZD_LANDED_MARGIN_MS = 5 * 60_000;
/** 120 entries, about a month of logs on a busy account, about 10 s of reads (plan 0124). */
export const SERIALIZD_LANDED_PAGE_CAP = 5;

/**
 * Whether a log sent at `sentAt` reached the diary: `true` when every season's entry was added
 * since, `false` when none was, and `null` when only some were or the page cap ran out first.
 * The diary pages by `backdate`, so the read stops below the log's own `backdate`.
 */
export const serializdLogLanded = Effect.fn('serializd.logLanded')(function* (
  deps: SerializdDeps,
  params: {
    tmdbId: number;
    episodes: readonly { season: number; number: number }[];
    sentAt: number;
    backdate?: string;
  },
) {
  // One diary entry per season, as `logToSerializd` writes it: episode-level for a single
  // episode, season-level for more.
  const expected = new Map<number, number | undefined>();
  const counts = new Map<number, Set<number>>();
  for (const { season, number } of params.episodes) {
    if (isYearBasedSeason(season)) continue;
    counts.set(season, (counts.get(season) ?? new Set()).add(number));
  }
  for (const [season, numbers] of counts) {
    expected.set(season, numbers.size === 1 ? [...numbers][0] : undefined);
  }
  if (expected.size === 0) return false;

  const addedSince = params.sentAt - SERIALIZD_LANDED_MARGIN_MS;
  const backdate = params.backdate == null ? Number.NaN : Date.parse(params.backdate);
  const stopBelow =
    (Number.isFinite(backdate) ? Math.min(backdate, params.sentAt) : params.sentAt) -
    SERIALIZD_LANDED_MARGIN_MS;
  const found = new Set<number>();

  for (let page = 1; page <= SERIALIZD_LANDED_PAGE_CAP; page++) {
    const raw = yield* diaryPage(deps, page);
    const reviews = raw.reviews ?? [];
    for (const review of reviews) {
      if (Date.parse(review.dateAdded) < addedSince) continue;
      const entry = normalizeDiaryReview(review, '');
      if (entry.item.externalIds.tmdb !== params.tmdbId || entry.season == null) continue;
      if (!expected.has(entry.season)) continue;
      if (entry.episodes?.[0] === expected.get(entry.season)) found.add(entry.season);
    }
    if (found.size === expected.size) return true;

    const oldest = Math.min(
      ...reviews.map((review) => Date.parse(review.backdate ?? review.dateAdded)),
    );
    if (page >= (raw.totalPages ?? page) || oldest < stopBelow) {
      return found.size === 0 ? false : null;
    }
  }
  return null;
});

/** Whether this loaded diary slice carries the entry for this season's episode. */
export function diaryHasEpisode(
  entries: readonly NormalizedDiaryEntry[],
  params: { tmdbId: number; episodeNumber: number; season: number },
): boolean {
  return entries.some(
    (entry) =>
      entry.item.externalIds.tmdb === params.tmdbId &&
      (entry.episodes ?? []).includes(params.episodeNumber) &&
      entry.season === params.season,
  );
}
