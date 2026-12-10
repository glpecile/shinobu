import * as Clock from 'effect/Clock';
import * as Effect from 'effect/Effect';

import { ProviderDecodeError, type ProviderError } from '@/lib/providers/errors';
import type { SeasonLayout, SeasonSlot } from '@/lib/providers/mapping/season-layout';
import { orderSeasons } from '@/lib/providers/trakt/normalize';
import type { NormalizedMediaItem, NormalizedSeason } from '@/types/media';
import { tmdbRequest } from './api';
import type { TmdbDeps } from './deps';
import {
  normalizeCompanySearch,
  normalizeCreditEpisodes,
  normalizeMovieCatalogue,
  normalizeMultiSearch,
  normalizePersonDetails,
  normalizePersonSearch,
  normalizeStudioDetails,
  normalizeTitleSearch,
  normalizeTvCatalogue,
  normalizeTvEpisode,
  type CreditEpisode,
  type NormalizedPersonDetails,
  type NormalizedStudioDetails,
  type PersonMatch,
  type TmdbCompanyResponse,
  type TmdbCompanySearchResponse,
  type TmdbCreditResponse,
  type TmdbDiscoverResponse,
  type TmdbEpisodeDetails,
  type TmdbEpisodeResponse,
  type TmdbFindResponse,
  type TmdbKind,
  type TmdbMediaCatalogue,
  type TmdbMovieResponse,
  type TmdbPersonResponse,
  type TmdbPersonSearchResponse,
  type TmdbSearchResponse,
  type TmdbTvResponse,
} from './normalize';

/**
 * Bio + full filmography for the person route. Two requests, not
 * `append_to_response=combined_credits`: TMDB 500s that combination for some
 * people (71070) while both halves succeed on their own.
 */
export function getPerson(
  deps: TmdbDeps,
  params: { tmdbId: number },
): Effect.Effect<NormalizedPersonDetails, ProviderError> {
  return Effect.gen(function* () {
    const { person, credits } = yield* Effect.all(
      {
        person: tmdbRequest<TmdbPersonResponse>(deps, `/person/${params.tmdbId}`),
        credits: tmdbRequest<TmdbPersonResponse['combined_credits']>(
          deps,
          `/person/${params.tmdbId}/combined_credits`,
        ),
      },
      { concurrency: 2 },
    );
    const now = yield* Clock.currentTimeMillis;
    return normalizePersonDetails(
      { ...person, combined_credits: credits },
      new Date(now).toISOString(),
    );
  });
}

export function getCreditEpisodes(
  deps: TmdbDeps,
  params: { creditId: string },
): Effect.Effect<CreditEpisode[], ProviderError> {
  return tmdbRequest<TmdbCreditResponse>(
    deps,
    `/credit/${encodeURIComponent(params.creditId)}`,
  ).pipe(Effect.map(normalizeCreditEpisodes));
}

/**
 * Name → candidate people, for credits whose origin carries no TMDB person
 * id (AniList voice actors/staff). The lookup route picks one via
 * `pickPersonMatch`, never the raw top hit.
 */
export function searchPerson(
  deps: TmdbDeps,
  params: { query: string },
): Effect.Effect<PersonMatch[], ProviderError> {
  return tmdbRequest<TmdbPersonSearchResponse>(
    deps,
    `/search/person?query=${encodeURIComponent(params.query)}&include_adult=false`,
  ).pipe(Effect.map(normalizePersonSearch));
}

/**
 * Catalogue record + credits + studios for one movie/show in a single
 * request — the TMDB-primary payload behind every detail screen (plan 0014).
 * `aggregate_credits` on TV keeps cast stable across seasons.
 */
export function getMediaCatalogue(
  deps: TmdbDeps,
  params: { kind: TmdbKind; tmdbId: number },
): Effect.Effect<TmdbMediaCatalogue, ProviderError> {
  return Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const nowIso = new Date(now).toISOString();
    const catalogue =
      params.kind === 'movie'
        ? normalizeMovieCatalogue(
            yield* tmdbRequest<TmdbMovieResponse>(
              deps,
              // `release_dates` rides the same document — the digital/physical
              // date is a detail-screen field, never a second round-trip.
              `/movie/${params.tmdbId}?append_to_response=credits,release_dates`,
            ),
            nowIso,
          )
        : normalizeTvCatalogue(
            yield* tmdbRequest<TmdbTvResponse>(
              deps,
              `/tv/${params.tmdbId}?append_to_response=aggregate_credits,external_ids`,
            ),
            nowIso,
          );
    if (catalogue == null) {
      return yield* new ProviderDecodeError({
        provider: 'tmdb',
        detail: `untitled ${params.kind} record for id ${params.tmdbId}`,
      });
    }
    return catalogue;
  });
}

interface TmdbSeasonLayoutResponse {
  origin_country?: string[] | null;
  seasons?: Array<{
    season_number?: number | null;
    episode_count?: number | null;
  } | null> | null;
}

/**
 * How TMDB carves this show into seasons — season numbers and their episode
 * counts, nothing else. The arbiter the anime log fan-out places an ani.zip
 * row against (plan 0027; see `lib/providers/mapping/season-layout.ts`),
 * because ani.zip's seasons are TVDB's and TMDB's frequently aren't.
 *
 * TMDB is the primary source for this rather than Trakt because it needs no
 * user session (the builder token) and because Serializd is TMDB-keyed by
 * construction — its season ids *are* these seasons. Season 0 (specials) rides
 * along; `placeInLayout` drops it.
 */
export function getTvSeasonLayout(
  deps: TmdbDeps,
  params: { tmdbId: number },
): Effect.Effect<SeasonLayout, ProviderError> {
  return tmdbRequest<TmdbSeasonLayoutResponse>(deps, `/tv/${params.tmdbId}`).pipe(
    Effect.map(seasonLayout),
  );
}

function seasonLayout(raw: TmdbSeasonLayoutResponse): SeasonLayout {
  return (raw.seasons ?? []).flatMap((season): SeasonSlot[] => {
    const number = season?.season_number;
    const count = season?.episode_count;
    if (number == null || count == null) return [];
    return [{ season: number, episodeCount: count }];
  });
}

interface TmdbSeasonEpisodeRaw {
  episode_number?: number | null;
  name?: string | null;
  overview?: string | null;
  /** Bare calendar date (`YYYY-MM-DD`) — TMDB carries no air *time*. */
  air_date?: string | null;
  runtime?: number | null;
}

interface TmdbAppendedSeasonRaw {
  episodes?: Array<TmdbSeasonEpisodeRaw | null> | null;
}

/** TMDB rejects more than 20 `append_to_response` values per request. */
const SEASON_APPEND_LIMIT = 20;

const ORIGIN_UTC_OFFSET: Readonly<Record<string, string>> = {
  JP: '+09:00',
  KR: '+09:00',
  CN: '+08:00',
  TW: '+08:00',
  HK: '+08:00',
};

function originAirDate(airDate: string, originCountry: readonly string[] | null | undefined) {
  const offset = ORIGIN_UTC_OFFSET[originCountry?.[0] ?? ''];
  return offset == null ? airDate : new Date(`${airDate}T00:00:00${offset}`).toISOString();
}

function normalizeTmdbSeason(
  number: number,
  episodes: readonly (TmdbSeasonEpisodeRaw | null)[],
  originCountry: readonly string[] | null | undefined,
): NormalizedSeason {
  return {
    number,
    title: number === 0 ? 'Specials' : `Season ${number}`,
    episodes: episodes
      .flatMap((episode) => {
        const episodeNumber = episode?.episode_number;
        if (episode == null || episodeNumber == null) return [];
        return [
          {
            number: episodeNumber,
            title: episode.name || `Episode ${episodeNumber}`,
            ...(episode.overview != null && episode.overview !== ''
              ? { overview: episode.overview }
              : {}),
            ...(episode.air_date != null && episode.air_date !== ''
              ? { firstAired: originAirDate(episode.air_date, originCountry) }
              : {}),
            ...(episode.runtime != null ? { runtime: episode.runtime } : {}),
          },
        ];
      })
      .sort((a, b) => a.number - b.number),
  };
}

/** Seasons 0–19, appended blind to the layout request; TMDB omits the ones a show lacks. */
const FIRST_APPENDED_SEASONS = Array.from({ length: SEASON_APPEND_LIMIT }, (_, index) => index);

function appendSeasons(numbers: readonly number[]): string {
  return numbers.map((number) => `season/${number}`).join(',');
}

/**
 * Full seasons + episodes for one show — the Trakt-less counterpart of
 * `getShowSeasons` (plan 0034 KTD-8: post-detachment, TMDB is the catalogue
 * substitute for every non-BYO build). The `/tv/{id}` layout call carries
 * seasons 0–19 in its `append_to_response` (20 is TMDB's append cap), so most
 * shows load in one round trip; seasons past 19 follow in further batches.
 * Specials sort last via the shared `orderSeasons`, so both sources hand the
 * accordion an identically shaped list.
 */
export function getTvSeasons(
  deps: TmdbDeps,
  params: { tmdbId: number },
): Effect.Effect<NormalizedSeason[], ProviderError> {
  type Appended = Record<string, TmdbAppendedSeasonRaw | undefined>;
  return Effect.gen(function* () {
    const first = yield* tmdbRequest<TmdbSeasonLayoutResponse & Appended>(
      deps,
      `/tv/${params.tmdbId}?append_to_response=${appendSeasons(FIRST_APPENDED_SEASONS)}`,
    );
    const appended: Appended = { ...first };
    const numbers = seasonLayout(first).map((slot) => slot.season);
    const rest = numbers.filter((number) => !FIRST_APPENDED_SEASONS.includes(number));
    for (let i = 0; i < rest.length; i += SEASON_APPEND_LIMIT) {
      const raw = yield* tmdbRequest<Appended>(
        deps,
        `/tv/${params.tmdbId}?append_to_response=${appendSeasons(rest.slice(i, i + SEASON_APPEND_LIMIT))}`,
      );
      Object.assign(appended, raw);
    }
    return orderSeasons(
      numbers.map((number) =>
        normalizeTmdbSeason(
          number,
          appended[`season/${number}`]?.episodes ?? [],
          first.origin_country,
        ),
      ),
    );
  });
}

/**
 * One episode with its still, rating and the people credited on it — the
 * episode screen's TMDB-first read. `append_to_response=credits` folds the
 * series regulars in beside the top-level guest list, one round-trip. Public
 * catalogue call, builder token only.
 */
export function getTvEpisode(
  deps: TmdbDeps,
  params: { tmdbId: number; season: number; number: number },
): Effect.Effect<TmdbEpisodeDetails, ProviderError> {
  return tmdbRequest<TmdbEpisodeResponse>(
    deps,
    `/tv/${params.tmdbId}/season/${params.season}/episode/${params.number}?append_to_response=credits`,
  ).pipe(Effect.map((raw) => normalizeTvEpisode(raw, params.number)));
}

/**
 * Company profile + its works for the `/studio/[id]` route: one `/company`
 * call and one page of `/discover` per medium, newest first.
 */
export function getStudio(
  deps: TmdbDeps,
  params: { tmdbId: number },
): Effect.Effect<NormalizedStudioDetails, ProviderError> {
  return Effect.gen(function* () {
    const discover = (medium: TmdbKind) =>
      tmdbRequest<TmdbDiscoverResponse>(
        deps,
        `/discover/${medium}?with_companies=${params.tmdbId}&sort_by=${
          medium === 'movie' ? 'primary_release_date' : 'first_air_date'
        }.desc&page=1`,
      );
    const raw = yield* Effect.all(
      {
        company: tmdbRequest<TmdbCompanyResponse>(deps, `/company/${params.tmdbId}`),
        movies: discover('movie'),
        tv: discover('tv'),
      },
      { concurrency: 3 },
    );
    const now = yield* Clock.currentTimeMillis;
    return normalizeStudioDetails(raw, new Date(now).toISOString());
  });
}

/**
 * Title → candidate movies, for items that carry no cross-provider id at all
 * (a Letterboxd watchlist film is slug + title + year). The caller picks the
 * real film with `pickMovieMatch`'s year gate — never the raw top hit —
 * then reads its
 * `externalIds.tmdb`. Unlike the Trakt text-search path, this needs only the
 * builder TMDB token, so a Letterboxd-only user still gets metadata.
 *
 * Pass `year` whenever the caller knows it: TMDB ranks by popularity, so a
 * 2025 film sharing its title with a classic can fall off page 1 entirely and
 * the year gate never sees it. `primary_release_year` is a recall fix, not a
 * substitute for `pickMovieMatch` — TMDB still returns near-year rows.
 */
export function searchMovie(
  deps: TmdbDeps,
  params: { query: string; year?: number | undefined },
): Effect.Effect<NormalizedMediaItem[], ProviderError> {
  return Effect.gen(function* () {
    const yearParam = params.year == null ? '' : `&primary_release_year=${params.year}`;
    const raw = yield* tmdbRequest<TmdbSearchResponse>(
      deps,
      `/search/movie?query=${encodeURIComponent(params.query)}&include_adult=false${yearParam}`,
    );
    const now = yield* Clock.currentTimeMillis;
    return normalizeTitleSearch(raw, 'movie', new Date(now).toISOString());
  });
}

/**
 * Free-text movie+TV search for the search tab — one `/search/multi` call,
 * people dropped in normalization. This is the section's primary source
 * post-detachment (plan 0034): it needs only the builder token, so search
 * works with zero trackers connected and no Trakt client key in the build.
 */
export function searchTitles(
  deps: TmdbDeps,
  params: { query: string },
): Effect.Effect<NormalizedMediaItem[], ProviderError> {
  return Effect.gen(function* () {
    const raw = yield* tmdbRequest<TmdbSearchResponse>(
      deps,
      `/search/multi?query=${encodeURIComponent(params.query)}&include_adult=false`,
    );
    const now = yield* Clock.currentTimeMillis;
    return normalizeMultiSearch(raw, new Date(now).toISOString());
  });
}

/** Name → candidate companies, for studios without a TMDB id (AniList's). */
export function searchCompany(
  deps: TmdbDeps,
  params: { query: string },
): Effect.Effect<PersonMatch[], ProviderError> {
  return tmdbRequest<TmdbCompanySearchResponse>(
    deps,
    `/search/company?query=${encodeURIComponent(params.query)}`,
  ).pipe(Effect.map(normalizeCompanySearch));
}

/**
 * TVDB → TMDB id bridge for TV anime: ani.zip maps most TV anime to TVDB,
 * not TMDB, and `/find` closes the gap. Null when TMDB doesn't index it.
 */
export function findByTvdbId(
  deps: TmdbDeps,
  params: { tvdbId: number },
): Effect.Effect<number | null, ProviderError> {
  return tmdbRequest<TmdbFindResponse>(deps, `/find/${params.tvdbId}?external_source=tvdb_id`).pipe(
    Effect.map((response) => response.tv_results?.[0]?.id ?? null),
  );
}

/** The TMDB movie or show behind an IMDb title id, or null when TMDB has no match. */
export function findByImdbId(
  deps: TmdbDeps,
  params: { imdbId: string },
): Effect.Effect<{ kind: TmdbKind; tmdbId: number } | null, ProviderError> {
  return tmdbRequest<TmdbFindResponse>(
    deps,
    `/find/${encodeURIComponent(params.imdbId)}?external_source=imdb_id`,
  ).pipe(
    Effect.map((response) => {
      const movie = response.movie_results?.[0]?.id;
      if (movie != null) return { kind: 'movie' as const, tmdbId: movie };
      const tv = response.tv_results?.[0]?.id;
      return tv != null ? { kind: 'tv' as const, tmdbId: tv } : null;
    }),
  );
}

/** The TMDB person behind an incoming `imdb.com/name/` link, or null when TMDB has no match. */
export function getPersonByImdbId(
  deps: TmdbDeps,
  params: { imdbId: string },
): Effect.Effect<NormalizedPersonDetails | null, ProviderError> {
  return tmdbRequest<TmdbFindResponse>(
    deps,
    `/find/${encodeURIComponent(params.imdbId)}?external_source=imdb_id`,
  ).pipe(
    Effect.flatMap((response) => {
      const tmdbId = response.person_results?.[0]?.id;
      return tmdbId == null ? Effect.succeed(null) : getPerson(deps, { tmdbId });
    }),
  );
}
