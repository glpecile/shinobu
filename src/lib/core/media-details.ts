import * as Effect from 'effect/Effect';

import {
  getMediaDetails,
  type MediaDetails,
  type MediaDetailsDeps,
} from '@/lib/providers/media-details';
import { aniZipTmdbKind } from '@/lib/providers/mapping/anizip';
import type { NormalizedMediaItem } from '@/types/media';

import type { CachedRead, ProviderDeps, ShinobuEnv } from './env';
import {
  cachedAniZipIds,
  cachedTmdbAnimeMatch,
  cachedTmdbMovieIdByTitle,
  cachedTmdbTvIdByTvdb,
} from './mapping';
import { mediaDetailsKeys } from './query-keys';

// Display metadata churns slowly; an hour keeps back-navigation free. Kept
// cached as long, so reopening a title within the hour skips the skeleton.
const DETAILS_STALE_TIME_MS = 60 * 60 * 1000;

/**
 * The TMDB id the composer should use. TV anime arrive with only an AniList
 * id — bridge ani.zip → TVDB → TMDB `/find` (both legs forever-cached).
 * Anime films map straight through ani.zip's own TMDB (movie) id, unless the
 * record has a TVDB id (then it is a show's id). When
 * ani.zip has neither, a strict title match can find it, and `isFilm` says
 * TMDB filed it as a movie.
 */
const resolveTmdbId = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  item: NormalizedMediaItem,
): Effect.fn.Return<{ tmdbId: number; isFilm?: boolean } | undefined, unknown> {
  if (item.externalIds.tmdb != null) return { tmdbId: item.externalIds.tmdb };
  if (item.tmdbTvVariant != null) return undefined;
  if (env.tmdb.token === '') return undefined;

  // Letterboxd film pages resolve their own typed relationship. Other id-less
  // movies use title/year only when no exact tracker identity is available.
  if (
    item.type === 'MOVIE' &&
    item.externalIds.letterboxd == null &&
    item.externalIds.trakt == null &&
    item.title !== ''
  ) {
    const tmdbId = yield* cachedTmdbMovieIdByTitle(env, {
      title: item.title,
      year: item.year,
    });
    return tmdbId == null ? undefined : { tmdbId };
  }

  if (item.type !== 'ANIME' || item.externalIds.anilist == null) return undefined;

  const ids = yield* cachedAniZipIds(env, {
    anilistId: item.externalIds.anilist,
  });
  if (item.isFilm === true && ids?.tmdb != null && aniZipTmdbKind(ids) === 'movie')
    return { tmdbId: ids.tmdb };
  if (item.isFilm !== true && ids?.tvdb != null) {
    const tmdbId = yield* cachedTmdbTvIdByTvdb(env, ids.tvdb);
    if (tmdbId != null) return { tmdbId };
  }
  return (yield* cachedTmdbAnimeMatch(env, item)) ?? undefined;
});

/**
 * Which provider legs `getMediaDetails` gets, resolved once per call so the
 * gate is one function rather than inlined at the call site (plan 0034
 * KTD-8). `tmdb`/`trakt` are each null exactly when their credential is
 * absent — `getMediaDetails`'s failover already tolerates either leg missing,
 * so a Trakt-less build (no BYO creds post-detachment) simply has one fewer
 * failover source instead of a doomed unauthenticated request.
 */
export function mediaDetailsDeps(env: ProviderDeps): MediaDetailsDeps {
  return {
    tmdb: env.tmdb.token !== '' ? env.tmdb : null,
    trakt: env.trakt.clientId !== '' ? env.trakt : null,
    anilist: env.anilist,
    hardcover: env.hardcover,
  };
}

export function mediaDetailsRead(
  env: ShinobuEnv,
  item: NormalizedMediaItem | undefined,
): CachedRead<MediaDetails> {
  return {
    key: mediaDetailsKeys.details(item, env.tmdb.token !== ''),
    run: () =>
      Effect.gen(function* () {
        if (item == null) {
          return yield* Effect.fail(new Error('media-details query ran without an item'));
        }
        const tmdb = yield* resolveTmdbId(env, item);
        const isFilm = tmdb?.isFilm === true ? true : item.isFilm;
        return yield* getMediaDetails(mediaDetailsDeps(env), {
          type: item.type,
          ...(item.tmdbTvVariant != null ? { tmdbTvVariant: item.tmdbTvVariant } : {}),
          ...(isFilm != null ? { isFilm } : {}),
          ...(tmdb != null ? { tmdbId: tmdb.tmdbId } : {}),
          ...(item.externalIds.trakt != null ? { traktId: item.externalIds.trakt } : {}),
          ...(item.externalIds.anilist != null ? { anilistId: item.externalIds.anilist } : {}),
          ...(item.externalIds.hardcover != null
            ? { hardcoverId: item.externalIds.hardcover }
            : {}),
        });
      }),
    staleMs: DETAILS_STALE_TIME_MS,
    gcMs: DETAILS_STALE_TIME_MS,
  };
}
