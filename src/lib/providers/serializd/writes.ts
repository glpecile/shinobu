import * as Effect from 'effect/Effect';
import * as Schema from 'effect/Schema';

import { serializdRoutes } from '@/lib/http/worker-api/serializd';
import type { ProviderError } from '@/lib/providers/errors';
import type { ProviderWriteResult } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';
import type { SerializdDeps } from './deps';
import { decodeSerializdJson, serializdHttp } from './http';
import { isYearBasedSeason, resolveSeasonId } from './season-id';
import { getSerializdShow } from './show';
import { resumeOnSerializd } from './tracking';
import { getSerializdWatchlist } from './watched';

export interface SerializdLogOptions {
  /** Single episode watch. Mutually exclusive with `episodes`. */
  episode?: { season: number; number: number };
  /** A batch (one or more episodes of the same show — e.g. a whole season). */
  episodes?: Array<{ season: number; number: number }>;
  /** ISO instant — the diary entry's `backdate` (R8). Omitted = now. */
  watchedAt?: string;
  tags?: string[];
  liked?: boolean;
  /** Parity rewatch from the fan-out's reconcile step (R10). */
  rewatch?: boolean;
  /** Season ids already read, by season number. A season missing here is read before its write. */
  seasonIds?: ReadonlyMap<number, number | null>;
}

function tagList(options: SerializdLogOptions): string[] {
  return (options.tags ?? []).map((tag) => tag.trim()).filter((tag) => tag !== '');
}

function skip(reason: string): ProviderWriteResult {
  return { status: 'skipped', reason };
}

/**
 * `/show/reviews/add` — the dated diary entry that mirrors how a Shinobu log
 * lands on the other providers (R8). This is what makes a "mark as watched"
 * actually *show up* on serializd.com's diary, not just move progress. Rating /
 * review text are out of scope (Scope Boundaries) so they go out empty.
 * `episode_number` is set for a single-episode log and omitted for a
 * whole-season log (a season-level diary entry), matching what serializd.com's
 * own UI produces.
 */
function addDiaryEntry(
  deps: SerializdDeps,
  params: {
    showId: number;
    seasonId: number;
    episodeNumber?: number;
    backdate: string;
    tags: string[];
    rewatch: boolean;
    liked: boolean;
  },
): Effect.Effect<unknown, ProviderError> {
  return serializdHttp(deps, serializdRoutes.addReview.request(), {
    auth: true,
    body: {
      show_id: params.showId,
      season_id: params.seasonId,
      ...(params.episodeNumber != null ? { episode_number: params.episodeNumber } : {}),
      backdate: params.backdate,
      review_text: '',
      rating: 0,
      contains_spoiler: false,
      is_log: true,
      is_rewatch: params.rewatch,
      tags: params.tags,
      allows_comments: true,
      like: params.liked,
    },
  });
}

/**
 * Write Serializd logs using the item's TMDB id. A partial write can leave progress even when
 * the diary write fails.
 */
export function logToSerializd(
  deps: SerializdDeps,
  item: NormalizedMediaItem,
  options: SerializdLogOptions = {},
): Effect.Effect<ProviderWriteResult, ProviderError> {
  const tmdbId = item.externalIds.tmdb;
  if (tmdbId == null) {
    return Effect.succeed(
      skip(`"${item.title}" has no TMDB id — Serializd needs it as the join key`),
    );
  }

  const episodes =
    options.episodes != null && options.episodes.length > 0
      ? options.episodes
      : options.episode != null
        ? [options.episode]
        : [];
  if (episodes.length === 0) {
    return Effect.succeed(skip('no episode specified to log to Serializd'));
  }

  const backdate = options.watchedAt ?? new Date().toISOString();
  const rewatch = options.rewatch === true;
  const tags = tagList(options);

  // Group episode numbers by season — one watched + diary write per season.
  const bySeason = new Map<number, number[]>();
  for (const episode of episodes) {
    const numbers = bySeason.get(episode.season) ?? [];
    numbers.push(episode.number);
    bySeason.set(episode.season, numbers);
  }

  return Effect.gen(function* () {
    let wroteAny = false;
    let firstSkipReason: string | null = null;

    for (const [seasonNumber, rawNumbers] of bySeason) {
      if (isYearBasedSeason(seasonNumber)) {
        firstSkipReason ??= `season ${seasonNumber} looks year-based (≥2000) — no Serializd equivalent`;
        continue;
      }
      const known = options.seasonIds?.get(seasonNumber);
      const seasonId =
        known !== undefined ? known : yield* resolveSeasonId(deps, { tmdbId, seasonNumber });
      if (seasonId == null) {
        firstSkipReason ??= `Serializd has no season ${seasonNumber} for this show yet (will retry)`;
        continue;
      }

      const numbers = [...new Set(rawNumbers)].sort((a, b) => a - b);

      // Watched first, then the diary entry (R8). A diary failure after a
      // successful watched call propagates as an error — NOT reported as ok.
      yield* serializdHttp(deps, serializdRoutes.addEpisodeLog.request(), {
        auth: true,
        body: {
          episode_numbers: numbers,
          season_id: seasonId,
          show_id: tmdbId,
          should_get_next_episode: false,
        },
      });
      yield* addDiaryEntry(deps, {
        showId: tmdbId,
        seasonId,
        // Episode-level entry for a single episode; season-level otherwise.
        ...(numbers.length === 1 ? { episodeNumber: numbers[0] } : {}),
        backdate,
        tags,
        rewatch,
        liked: options.liked === true,
      });
      wroteAny = true;
    }

    if (!wroteAny) {
      return skip(firstSkipReason ?? 'Serializd could not resolve any logged season yet');
    }
    // The log landed, so a failed resume must not report it as failed: a retry
    // would write a second diary entry. The next log tries the resume again.
    yield* resumeOnSerializd(deps, tmdbId).pipe(Effect.ignore);
    return { status: 'ok' } satisfies ProviderWriteResult;
  });
}

const NO_ELIGIBLE_SEASON = 'Serializd lists no watchlistable season for this show yet';

function watchlistSeasonIds(
  deps: SerializdDeps,
  tmdbId: number,
): Effect.Effect<number[], ProviderError> {
  return Effect.gen(function* () {
    const show = yield* getSerializdShow(deps, { tmdbId });
    const seasonIds: number[] = [];
    for (const season of show.seasons ?? []) {
      const number = season.seasonNumber;
      if (number == null || season.id == null) continue;
      if (number <= 0 || isYearBasedSeason(number)) continue;
      seasonIds.push(season.id);
    }
    return seasonIds;
  });
}

/** Serializd watchlists are season-scoped. Read the season ids before posting. */
export function addToSerializdWatchlist(
  deps: SerializdDeps,
  item: NormalizedMediaItem,
): Effect.Effect<ProviderWriteResult, ProviderError> {
  const tmdbId = item.externalIds.tmdb;
  if (tmdbId == null) {
    return Effect.succeed(
      skip(`"${item.title}" has no TMDB id — Serializd needs it as the join key`),
    );
  }

  return Effect.gen(function* () {
    const seasonIds = yield* watchlistSeasonIds(deps, tmdbId);
    if (seasonIds.length === 0) return skip(NO_ELIGIBLE_SEASON);

    yield* serializdHttp(deps, serializdRoutes.updateWatchlist.request(), {
      auth: true,
      body: { show_id: tmdbId, season_ids: seasonIds },
    });
    return { status: 'ok' } satisfies ProviderWriteResult;
  });
}

/**
 * Removes the seasons that a fresh read of the watchlist returns for the show.
 * Watched seasons and diary entries stay.
 */
export function removeFromSerializdWatchlist(
  deps: SerializdDeps,
  item: NormalizedMediaItem,
): Effect.Effect<ProviderWriteResult, ProviderError> {
  const tmdbId = item.externalIds.tmdb;
  if (tmdbId == null) {
    return Effect.succeed(
      skip(`"${item.title}" has no TMDB id — Serializd needs it as the join key`),
    );
  }
  return Effect.gen(function* () {
    const shows = yield* getSerializdWatchlist(deps);
    const listed = shows.find((show) => show.item.externalIds.tmdb === tmdbId);
    if (listed == null) return skip('was not on your watchlist');
    yield* serializdHttp(deps, serializdRoutes.removeWatchlist.request(), {
      auth: true,
      body: { show_id: tmdbId, season_ids: listed.seasonIds, async: false },
    });
    return { status: 'ok' } satisfies ProviderWriteResult;
  });
}

/** The fields `/show/reviews/update` replaces. */
const EditableReview = Schema.Struct({
  reviewText: Schema.NullOr(Schema.String),
  rating: Schema.Number,
  containsSpoiler: Schema.Boolean,
  isRewatch: Schema.Boolean,
  isLog: Schema.Boolean,
  allowsComments: Schema.Boolean,
  episodeNumber: Schema.optional(Schema.NullOr(Schema.Number)),
  backdate: Schema.optional(Schema.NullOr(Schema.String)),
  dateAdded: Schema.String,
  like: Schema.optional(Schema.NullOr(Schema.Boolean)),
});

const ReviewTags = Schema.Struct({ tags: Schema.Array(Schema.String) });

const UNREAD = 'Serializd did not return the whole log, so nothing was sent';

export interface SerializdLogEdit {
  reviewId: number;
  /** ISO instant, or null to keep the date. */
  watchedAt: string | null;
  liked?: boolean;
  /** Applied to the log's current tags. */
  tags?: { add: readonly string[]; remove: readonly string[] };
}

/**
 * Reads the review text, rating, spoiler, rewatch and comments settings, and
 * sends them back unchanged. A failed read sends nothing.
 */
export function editSerializdLog(
  deps: SerializdDeps,
  edit: SerializdLogEdit,
): Effect.Effect<ProviderWriteResult, ProviderError> {
  return Effect.gen(function* () {
    const review = yield* serializdHttp(deps, serializdRoutes.review.request(edit.reviewId), {
      auth: true,
    }).pipe(Effect.flatMap(decodeSerializdJson(EditableReview, UNREAD)));
    const current = yield* getSerializdReviewTags(deps, edit.reviewId);
    const changes = edit.tags;
    const tags =
      changes == null
        ? current
        : [
            ...current.filter((tag) => !changes.remove.includes(tag)),
            ...changes.add.filter((tag) => !current.includes(tag)),
          ];
    yield* serializdHttp(deps, serializdRoutes.updateReview.request(), {
      auth: true,
      body: {
        review_id: edit.reviewId,
        review_text: review.reviewText ?? '',
        rating: review.rating,
        contains_spoiler: review.containsSpoiler,
        backdate: edit.watchedAt ?? review.backdate ?? review.dateAdded,
        is_log: review.isLog,
        is_rewatch: review.isRewatch,
        episode_number: review.episodeNumber ?? null,
        tags: tags.map((tag) => tag.trim()).filter((tag) => tag !== ''),
        allows_comments: review.allowsComments,
        like: edit.liked ?? review.like === true,
      },
    });
    return { status: 'ok' } satisfies ProviderWriteResult;
  });
}

/** The current tags of a Serializd log, for the edit sheet. */
export function getSerializdReviewTags(
  deps: SerializdDeps,
  reviewId: number,
): Effect.Effect<readonly string[], ProviderError> {
  return serializdHttp(deps, serializdRoutes.reviewTags.request(reviewId), { auth: true }).pipe(
    Effect.flatMap(decodeSerializdJson(ReviewTags, 'unrecognized review tags')),
    Effect.map((result) => result.tags),
  );
}
