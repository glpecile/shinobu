import * as Effect from 'effect/Effect';

import { aniZipTmdbKind, type AniZipLookup } from '@/lib/providers/mapping/anizip';
import { Provider, type ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import type { ShinobuEnv } from './env';
import {
  cachedAiredPlacement,
  cachedAniListFilmId,
  cachedAniListIdByTitle,
  cachedAniZipIds,
  cachedSimklAnimeIds,
  cachedTmdbAnimeMatch,
  cachedTmdbTvIdByTvdb,
  cachedTraktLookup,
  cachedTraktTextSearch,
} from './mapping';
import { cachedLetterboxdFilm } from './reads';
import { cachedReadingBridge } from './reading-bridge';

/** The item with every external id the connected providers need to log it. */
export const enrichExternalIds = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  item: NormalizedMediaItem,
  connected: readonly ProviderId[],
): Effect.fn.Return<NormalizedMediaItem, unknown> {
  if (item.tmdbTvVariant != null) return item;

  if (item.type === 'BOOK') {
    if (
      item.externalIds.hardcover == null ||
      item.externalIds.anilist != null ||
      !connected.includes(Provider.AniList)
    ) {
      return item;
    }
    const bridge = yield* cachedReadingBridge(env, item);
    if (bridge == null) return item;
    return {
      ...item,
      externalIds: { ...item.externalIds, anilist: bridge.anilistId },
      ...(bridge.volume != null ? { anilistVolume: bridge.volume } : {}),
    };
  }

  let externalIds = { ...item.externalIds };
  let filedAsFilm = false;

  const isAnime = item.type === 'ANIME';
  const isMovieTv = item.type === 'MOVIE' || item.type === 'TV';

  if (
    item.type === 'MOVIE' &&
    externalIds.letterboxd != null &&
    externalIds.trakt == null &&
    externalIds.tmdb == null &&
    externalIds.imdb == null &&
    connected.some((id) => id !== Provider.Letterboxd)
  ) {
    const film = yield* cachedLetterboxdFilm(env, externalIds.letterboxd);
    if (film?.tmdbTvVariant != null) return { ...item, tmdbTvVariant: film.tmdbTvVariant };
    if (film?.externalIds.tmdb != null)
      externalIds = { ...externalIds, tmdb: film.externalIds.tmdb };
  }

  if (
    item.type === 'MOVIE' &&
    externalIds.trakt == null &&
    externalIds.tmdb == null &&
    externalIds.imdb == null &&
    item.title !== '' &&
    (connected.includes(Provider.Trakt) || connected.includes(Provider.Simkl))
  ) {
    const found = yield* cachedTraktTextSearch(env, item.title, item.year);
    if (found != null) {
      externalIds = {
        ...externalIds,
        ...(found.externalIds.trakt != null ? { trakt: found.externalIds.trakt } : {}),
        ...(found.externalIds.tmdb != null ? { tmdb: found.externalIds.tmdb } : {}),
        ...(found.externalIds.imdb != null ? { imdb: found.externalIds.imdb } : {}),
      };
    }
  }

  if (
    isAnime &&
    externalIds.anilist != null &&
    externalIds.trakt == null &&
    externalIds.tmdb == null &&
    externalIds.tvdb == null &&
    (connected.includes(Provider.Trakt) ||
      connected.includes(Provider.Serializd) ||
      connected.includes(Provider.Simkl) ||
      ((item.isFilm === true || item.totalEpisodes === 1) &&
        connected.includes(Provider.Letterboxd)))
  ) {
    const anizip = yield* cachedAniZipIds(env, {
      anilistId: externalIds.anilist,
    });
    // ani.zip lags a new release by days, and Simkl often links it already.
    const simkl =
      anizip?.tvdb != null || anizip?.tmdb != null
        ? null
        : yield* cachedSimklAnimeIds(env, { anilist: externalIds.anilist });
    const bridged = simkl?.tvdb != null || simkl?.tmdb != null ? simkl : anizip;
    const isFilm = item.isFilm === true;
    // AniList files many single works as a one-episode OVA, ONA or special;
    // TMDB and Letterboxd file them as movies.
    const single = !isFilm && item.totalEpisodes === 1;
    // aniZipTmdbKind reads ani.zip's records only; Simkl links a new show's
    // TMDB id before its TVDB id, and a single work's Simkl id isn't a movie's.
    const fromAniZip = bridged != null && bridged === anizip;
    const singleMovieId = !single
      ? undefined
      : fromAniZip && bridged.tmdb != null && aniZipTmdbKind(bridged) === 'movie'
        ? bridged.tmdb
        : bridged?.tvdb == null && bridged?.tmdb == null
          ? yield* Effect.map(cachedTmdbAnimeMatch(env, item), (found) =>
              found?.isFilm === true ? found.tmdbId : undefined,
            )
          : undefined;
    // The bridge gives one TMDB id without its kind (aniZipTmdbKind): a film
    // filed as a show's special carries the show's TV id.
    const bridgedTmdb =
      !fromAniZip || aniZipTmdbKind(bridged) === (isFilm ? 'movie' : 'tv')
        ? bridged?.tmdb
        : undefined;
    const match = isFilm && bridgedTmdb == null ? yield* cachedTmdbAnimeMatch(env, item) : null;
    const placed =
      !isFilm && singleMovieId == null && bridged?.tvdb == null && bridged?.tmdb == null
        ? yield* cachedAiredPlacement(env, externalIds.anilist)
        : null;
    // A film's TVDB id names its parent show, never the film.
    const tvdb = isFilm ? undefined : (bridged?.tvdb ?? placed?.tvdb);
    // ani.zip's themoviedb_id can point to a nonexistent TMDB id (e.g. a sequel cour), so prefer TVDB → TMDB.
    const tmdb =
      match?.tmdbId ??
      (tvdb != null ? ((yield* cachedTmdbTvIdByTvdb(env, tvdb)) ?? bridgedTmdb) : bridgedTmdb);
    // A record's IMDb id names the same work as its TVDB id: a film's only
    // without one, a series' only with one.
    const imdb = (bridged?.tvdb == null) === isFilm ? bridged?.imdb : undefined;
    if (singleMovieId != null) {
      filedAsFilm = true;
      externalIds = {
        ...externalIds,
        tmdb: singleMovieId,
        ...(bridged?.imdb != null ? { imdb: bridged.imdb } : {}),
      };
    } else {
      externalIds = {
        ...externalIds,
        ...(tvdb != null ? { tvdb } : {}),
        ...(tmdb != null ? { tmdb } : {}),
        ...(imdb != null ? { imdb } : {}),
      };
    }
  }

  if (isAnime && externalIds.trakt == null && connected.includes(Provider.Trakt)) {
    const kind = item.isFilm === true || filedAsFilm ? 'movie' : 'show';
    const lookup =
      kind === 'show' && externalIds.tvdb != null
        ? { source: 'tvdb' as const, id: externalIds.tvdb }
        : externalIds.tmdb != null
          ? { source: 'tmdb' as const, id: externalIds.tmdb }
          : externalIds.imdb != null
            ? { source: 'imdb' as const, id: externalIds.imdb }
            : null;
    if (lookup != null) {
      const found = yield* cachedTraktLookup(env, { ...lookup, kind });
      if (found?.externalIds.trakt != null) {
        externalIds = { ...externalIds, trakt: found.externalIds.trakt };
      }
    }
  }

  if (
    isMovieTv &&
    externalIds.anilist == null &&
    (connected.includes(Provider.AniList) || connected.includes(Provider.Simkl))
  ) {
    const lookup: AniZipLookup | null =
      item.type === 'TV' && externalIds.tvdb != null
        ? { tvdbId: externalIds.tvdb }
        : item.type === 'MOVIE' && externalIds.tmdb != null
          ? { tmdbId: externalIds.tmdb }
          : null;
    if (lookup != null) {
      const mapped = yield* cachedAniZipIds(env, lookup);
      // A TMDB lookup also answers for a TV anime that has the movie's number.
      if (
        mapped?.anilist != null &&
        (item.type !== 'MOVIE' || aniZipTmdbKind(mapped) === 'movie')
      ) {
        externalIds = { ...externalIds, anilist: mapped.anilist };
      }
    }
  }

  // ani.zip's TMDB index is TV-oriented and misses many anime films; fall back to an exact-year AniList search.
  if (
    item.type === 'MOVIE' &&
    externalIds.anilist == null &&
    item.title !== '' &&
    item.year != null &&
    connected.includes(Provider.AniList)
  ) {
    const anilistId = yield* cachedAniListFilmId(env, {
      title: item.title,
      year: item.year,
    });
    if (anilistId != null) externalIds = { ...externalIds, anilist: anilistId };
  }

  // ani.zip and the film search both miss an anime that AniList files as a
  // series, ONA or special, often a new or obscure donghua.
  if (
    isMovieTv &&
    externalIds.anilist == null &&
    (connected.includes(Provider.AniList) || connected.includes(Provider.Simkl))
  ) {
    const anilistId = yield* cachedAniListIdByTitle(env, item);
    if (anilistId != null) externalIds = { ...externalIds, anilist: anilistId };
  }

  return { ...item, externalIds, ...(filedAsFilm ? { isFilm: true } : {}) };
});
