import type { HttpFetch } from '@/lib/http/types';
import type { AniListEpisodeSchedule } from '@/lib/providers/anilist/episodes';

const ANIZIP_MAPPINGS_URL = 'https://api.ani.zip/mappings';

/**
 * Identity bridge for one anime across provider id spaces — the `mappings`
 * block of an ani.zip document (the API face of the community anime-lists
 * dataset, plan 0011 decision 5).
 */
export interface AniZipIds {
  anilist?: number;
  tvdb?: number;
  tmdb?: number;
  imdb?: string;
  mal?: number;
  /** "TV" | "MOVIE" | … as anime-lists classifies it. */
  type?: string;
}

/**
 * Which TMDB id space a record's `tmdb` is in. ani.zip keeps one TMDB id per
 * anime without its kind, and movie and TV ids share numbers. A record tied
 * to a TVDB show carries that show's TV id, a film filed as its special
 * included; a record without one carries a movie id.
 */
export function aniZipTmdbKind(ids: { tvdb?: number | undefined }): 'movie' | 'tv' {
  return ids.tvdb != null ? 'tv' : 'movie';
}

export type AniZipLookup = { anilistId: number } | { tvdbId: number } | { tmdbId: number };

/**
 * One canonical `{season, number}` pair — the numbering Trakt and Serializd
 * (via TMDB) speak, as opposed to an AniList entry's own 1..n episodes.
 * ani.zip's `seasonNumber` is TVDB-derived (plan 0027 KTD6).
 */
export interface AniZipCanonicalEpisode {
  season: number;
  number: number;
  /**
   * The episode's position counting from the show's very first episode,
   * ignoring seasons entirely. Load-bearing, not a nicety: TVDB splits anime
   * into broadcast seasons while Trakt and TMDB overwhelmingly keep one
   * continuous season, so for many shows this — not `{season, number}` — is
   * what the trackers can actually resolve.
   */
  absolute?: number;
  anidb?: number;
}

/** Entry-relative episode number → its canonical `{season, number}`. */
export type AniZipEpisodeMap = ReadonlyMap<number, AniZipCanonicalEpisode>;
export type AniZipEpisodeMapping = AniZipEpisodeMap | 'unverified' | null;

export function anilistEpisodeNumberForAniDb(
  map: AniZipEpisodeMap | null | undefined,
  number: number,
): number | undefined {
  for (const [entryNumber, row] of map ?? []) {
    if ((row.anidb ?? entryNumber) === number) return entryNumber;
  }
  return undefined;
}

/** Simkl anime diary links carry AniDB episode numbers. */
export function episodeForAniDbNumber(
  map: AniZipEpisodeMap | null | undefined,
  number: number,
): AniZipCanonicalEpisode | undefined {
  const entryNumber = anilistEpisodeNumberForAniDb(map, number);
  return entryNumber == null ? undefined : map?.get(entryNumber);
}

interface AniZipResponse {
  mappings?: {
    anilist_id?: number | null;
    thetvdb_id?: number | null;
    /** ani.zip sends TMDB ids as strings. */
    themoviedb_id?: string | number | null;
    imdb_id?: string | null;
    mal_id?: number | null;
    type?: string | null;
  } | null;
}

/**
 * The per-episode half of the same document. Deliberately a separate interface
 * from `AniZipResponse`: the ids decode stays byte-for-byte what it was, so the
 * feed path never starts retaining this block (plan 0027 KTD1).
 */
export type AniZipEpisodes = Record<
  string,
  | {
      seasonNumber?: number | null;
      episodeNumber?: number | null;
      absoluteEpisodeNumber?: number | null;
      airDate?: string | null;
      /** Minutes. */
      length?: number | null;
    }
  | null
  | undefined
>;

interface AniZipEpisodesResponse {
  episodes?: AniZipEpisodes | null;
}

function queryFor(lookup: AniZipLookup): string {
  if ('anilistId' in lookup) return `anilist_id=${lookup.anilistId}`;
  if ('tvdbId' in lookup) return `thetvdb_id=${lookup.tvdbId}`;
  return `themoviedb_id=${lookup.tmdbId}`;
}

/** One lookup's body, or null when ani.zip has no mapping for it. Other failures throw. */
async function readMapping<A>(fetch: HttpFetch, lookup: AniZipLookup): Promise<A | null> {
  const response = await fetch(`${ANIZIP_MAPPINGS_URL}?${queryFor(lookup)}`);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`ani.zip mappings ${response.status}`);
  return (await response.json()) as A;
}

/**
 * One mapping lookup: `null` means ani.zip confirmed no mapping, through a
 * 404 or an absent `mappings` block. Other failures throw so callers don't
 * cache them as misses. Responses can be ~1 MB (the per-episode table); only
 * `mappings` is decoded. Callers cache results (mappings don't churn), see
 * `lib/core/enrich.ts`.
 */
export async function fetchAniZipIds(
  fetch: HttpFetch,
  lookup: AniZipLookup,
): Promise<AniZipIds | null> {
  const mappings = (await readMapping<AniZipResponse>(fetch, lookup))?.mappings;
  if (mappings == null) return null;

  const tmdb = Number(mappings.themoviedb_id);
  return {
    ...(mappings.anilist_id != null ? { anilist: mappings.anilist_id } : {}),
    ...(mappings.thetvdb_id != null ? { tvdb: mappings.thetvdb_id } : {}),
    ...(Number.isFinite(tmdb) && tmdb > 0 ? { tmdb } : {}),
    ...(mappings.imdb_id != null ? { imdb: mappings.imdb_id } : {}),
    ...(mappings.mal_id != null ? { mal: mappings.mal_id } : {}),
    ...(mappings.type != null ? { type: mappings.type } : {}),
  };
}

export async function fetchAniZipEpisodes(fetch: HttpFetch, lookup: AniZipLookup) {
  return (await readMapping<AniZipEpisodesResponse>(fetch, lookup))?.episodes ?? null;
}

/** The minutes of an entry that ani.zip lists as one regular episode, or null. */
export async function fetchAniZipSoleEpisodeMinutes(
  fetch: HttpFetch,
  lookup: AniZipLookup,
): Promise<number | null> {
  const episodes = (await fetchAniZipEpisodes(fetch, lookup)) ?? {};
  const regular = Object.keys(episodes).filter((key) => /^[1-9]\d*$/.test(key));
  return regular.length === 1 ? (episodes[regular[0]]?.length ?? null) : null;
}

const DAY_MS = 86_400_000;

function airDay(date: string | null | undefined): number {
  return Math.floor(Date.parse(date ?? '') / DAY_MS);
}

/** Map AniList entry episodes to canonical numbers. An unverified table cannot seed fallbacks. */
export async function buildAniZipEpisodeMap(
  episodes: AniZipEpisodes,
  loadSchedule?: () => Promise<AniListEpisodeSchedule | null>,
): Promise<AniZipEpisodeMapping> {
  const map = new Map<number, AniZipCanonicalEpisode>();
  for (const [key, episode] of Object.entries(episodes)) {
    const entryNumber = Number(key);
    if (!Number.isInteger(entryNumber) || entryNumber < 1) continue;
    const season = episode?.seasonNumber;
    const number = episode?.episodeNumber;
    if (season == null || number == null) continue;
    if (!Number.isInteger(season) || !Number.isInteger(number)) continue;
    const absolute = episode?.absoluteEpisodeNumber;
    map.set(entryNumber, {
      season,
      number,
      ...(absolute != null && Number.isInteger(absolute) && absolute > 0 ? { absolute } : {}),
    });
  }

  const premiere = airDay(episodes['1']?.airDate);
  const earlySpecials = Object.entries(episodes)
    .filter(([key]) => key === '0' || /^S\d+$/.test(key))
    .map(([, episode]) => airDay(episode?.airDate))
    .filter((day) => Number.isFinite(day) && (!Number.isFinite(premiere) || day <= premiere));
  if (earlySpecials.length === 0) return map;
  if (map.size === 0) return 'unverified';

  const schedule = await loadSchedule?.();
  const count = schedule?.episodes;
  if (schedule == null || count == null || schedule.airing.length !== count) return 'unverified';

  const days = new Map(
    schedule.airing.map(({ episode, airingAt }) => [
      episode,
      Math.floor((airingAt * 1000) / DAY_MS),
    ]),
  );
  const matches = (entry: number, day: number) =>
    Math.abs((days.get(entry) ?? Number.NaN) - day) <= 1;
  const uniqueMatch = (entry: number, day: number) =>
    matches(entry, day) &&
    schedule.airing.filter(({ episode }) => matches(episode, day)).length === 1;
  const regularMatches = (offset: number) => {
    for (let key = 1; key <= map.size; key++) {
      const day = airDay(episodes[key]?.airDate);
      const entry = key + offset;
      if (!map.has(key) || !(offset === 0 ? matches(entry, day) : uniqueMatch(entry, day))) {
        return false;
      }
    }
    return true;
  };
  if (count === map.size && regularMatches(0)) return map;
  if (
    count === map.size + 1 &&
    earlySpecials.filter((day) => uniqueMatch(1, day)).length === 1 &&
    regularMatches(1)
  ) {
    return new Map([...map].map(([key, row]) => [key + 1, { ...row, anidb: key }]));
  }
  return 'unverified';
}

/** Map AniList entry episodes to canonical numbers. An unverified table cannot seed fallbacks. */
export async function fetchAniZipEpisodeMap(
  fetch: HttpFetch,
  lookup: AniZipLookup,
  loadSchedule?: () => Promise<AniListEpisodeSchedule | null>,
): Promise<AniZipEpisodeMapping> {
  const episodes = await fetchAniZipEpisodes(fetch, lookup);
  return episodes == null ? null : buildAniZipEpisodeMap(episodes, loadSchedule);
}
