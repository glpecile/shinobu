import * as Schema from 'effect/Schema';

import { Provider } from '@/lib/providers/types';
import type { NormalizedDiaryEntry } from '@/types/media';

/**
 * One raw diary review off `GET /user/{username}/diary` (Appendix). Fields are
 * optional/tolerant — the API is unofficial and shapes drift. `showId` is the
 * TMDB id (Serializd's join key, KTD2); `backdate` is the user-set watch instant
 * (the field the server pages by) and `dateAdded` is when the log was created.
 * `episodeNumber` is absent on season-level entries.
 */
export const DiaryReview = Schema.Struct({
  reviewId: Schema.optional(Schema.NullOr(Schema.Union([Schema.Number, Schema.String]))),
  id: Schema.optional(Schema.NullOr(Schema.Union([Schema.Number, Schema.String]))),
  showId: Schema.Number,
  seasonId: Schema.optional(Schema.NullOr(Schema.Number)),
  seasonName: Schema.optional(Schema.NullOr(Schema.String)),
  episodeNumber: Schema.optional(Schema.NullOr(Schema.Number)),
  dateAdded: Schema.String,
  backdate: Schema.optional(Schema.NullOr(Schema.String)),
  like: Schema.optional(Schema.NullOr(Schema.Boolean)),
  showName: Schema.optional(Schema.NullOr(Schema.String)),
  showBannerImage: Schema.optional(Schema.NullOr(Schema.String)),
  showSeasons: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          id: Schema.Number,
          seasonNumber: Schema.optional(Schema.NullOr(Schema.Number)),
          name: Schema.optional(Schema.NullOr(Schema.String)),
          posterPath: Schema.optional(Schema.NullOr(Schema.String)),
        }),
      ),
    ),
  ),
  posterPath: Schema.optional(Schema.NullOr(Schema.String)),
  reviewText: Schema.optional(Schema.Unknown),
  rating: Schema.optional(Schema.Unknown),
  containsSpoiler: Schema.optional(Schema.Unknown),
  isRewatch: Schema.optional(Schema.Unknown),
  isLog: Schema.optional(Schema.Unknown),
  allowsComments: Schema.optional(Schema.Unknown),
});

export type SerializdDiaryReview = typeof DiaryReview.Type;

/** TMDB poster path → a CDN url; '' when absent so metadata can recover it. */
function posterUrl(path?: string | null): string {
  if (path == null || path === '') return '';
  return `https://image.tmdb.org/t/p/w342${path}`;
}

/** `"Season 2"` → `2`, `"Specials"` → `0`; undefined when no number is present. */
function parseSeasonNumber(seasonName?: string): number | undefined {
  if (seasonName == null) return undefined;
  if (/special/i.test(seasonName)) return 0;
  const match = /\d+/.exec(seasonName);
  return match == null ? undefined : Number(match[0]);
}

/**
 * A raw diary review → a `NormalizedDiaryEntry`. The id is the response's review
 * id when present, else a synthesized `serializd:{showId}:{seasonId}:{episode}:
 * {dateAdded}` (Appendix / U2) — stable and unique enough that two same-day logs
 * don't collide. `watchedAt` is the user's `backdate`, so a backdated log sits
 * on the day picked. Season-level entries carry no `episodes`.
 */
export function normalizeDiaryReview(
  raw: SerializdDiaryReview,
  fetchedAt: string,
): NormalizedDiaryEntry {
  const reviewId = raw.reviewId ?? raw.id;
  const id =
    reviewId != null
      ? `serializd-${reviewId}`
      : `serializd:${raw.showId}:${raw.seasonId ?? ''}:${raw.episodeNumber ?? ''}:${raw.dateAdded}`;
  const loggedSeason = raw.showSeasons?.find((season) => season.id === raw.seasonId);
  const season =
    loggedSeason?.seasonNumber ??
    parseSeasonNumber(raw.seasonName ?? loggedSeason?.name ?? undefined);

  return {
    id,
    provider: Provider.Serializd,
    watchedAt: raw.backdate ?? raw.dateAdded,
    liked: raw.like === true,
    ...(raw.episodeNumber != null ? { episodes: [raw.episodeNumber] } : {}),
    ...(season != null ? { season } : {}),
    item: {
      id: `serializd-${raw.showId}`,
      title: raw.showName ?? '',
      coverImage: posterUrl(loggedSeason?.posterPath || raw.posterPath || raw.showBannerImage),
      type: 'TV',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: fetchedAt,
      externalIds: { tmdb: raw.showId },
    },
  };
}
