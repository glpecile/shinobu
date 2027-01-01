import type { NormalizedMediaItem } from '@/types/media';

/**
 * Progress matching keys every list title against every library on each pass,
 * and Hermes runs the Unicode normalize and regexes slowly.
 * ponytail: unbounded, one entry per distinct title seen this session; cap it
 * if memory ever shows it.
 */
const titleKeys = new Map<string, string>();

/**
 * Case- and accent-insensitive title key. Punctuation and separators
 * collapse to single spaces so "WALL·E" and "Wall-E" compare equal, while
 * genuinely different titles ("The Odyssey" vs "2001: A Space Odyssey") stay
 * apart.
 */
export function titleKey(title: string): string {
  let key = titleKeys.get(title);
  if (key == null) {
    key = title
      .normalize('NFD')
      .replace(/(?=[\p{Mn}\u02B9-\u02C1])\p{Diacritic}/gu, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
    titleKeys.set(title, key);
  }
  return key;
}

/** Match the title and year with enough evidence to address the same movie in a provider write. */
export function pickMovieMatch(
  results: readonly NormalizedMediaItem[],
  year: number | undefined,
  title?: string,
): NormalizedMediaItem | null {
  const movies = results.filter((result) => result.type === 'MOVIE');
  if (year == null) return movies[0] ?? null;

  const wanted = title == null || title === '' ? null : titleKey(title);
  const titleMatches = (movie: NormalizedMediaItem) =>
    wanted == null || titleKey(movie.title) === wanted;

  const exactYear = movies.filter((movie) => movie.year === year);
  if (exactYear.length > 0) {
    return exactYear.find(titleMatches) ?? exactYear[0] ?? null;
  }

  const nearby = movies.filter((movie) => movie.year != null && Math.abs(movie.year - year) <= 1);
  const exactTitled = nearby.filter(titleMatches);
  const candidates = exactTitled.length > 0 ? exactTitled : nearby;
  return candidates.length === 1 ? (candidates[0] ?? null) : null;
}

/**
 * Match an anime film by title and year. Use AniList's format and title aliases when narrowing
 * results.
 */
export function pickAnimeFilmMatch(
  results: readonly NormalizedMediaItem[],
  year: number | undefined,
  title: string,
): NormalizedMediaItem | null {
  if (year == null) return null;
  const films = results.filter((result) => result.isFilm === true && result.year === year);
  const wanted = titleKey(title);
  return films.find((film) => titleKey(film.title) === wanted) ?? films[0] ?? null;
}

type AnimeNames = Pick<NormalizedMediaItem, 'title' | 'titles'>;

/** Every name a title goes by, as `titleKey`s, without AniList's "(2026)" disambiguator. */
export function nameKeys(item: AnimeNames): Set<string> {
  return new Set(
    [item.title, ...Object.values(item.titles ?? {})]
      .map((name) => titleKey(name.replace(/\s*\(\d{4}\)$/, '')))
      .filter((name) => name !== ''),
  );
}

/**
 * Whether an AniList entry and a TMDB record are one title when ani.zip maps
 * neither, often a new or obscure donghua. There is no corroborating id, so
 * only an exact match counts: the same year and a shared name (AniList
 * appends "(2026)" to disambiguate remakes). A film matches a movie and a
 * series a show. A single-episode entry also matches a movie, because TMDB
 * often files one as a film (Undetectable Box, AniList ONA 165933, TMDB
 * movie 901323).
 */
function isSameAnime(
  entry: AnimeNames & Pick<NormalizedMediaItem, 'year' | 'isFilm' | 'totalEpisodes'>,
  record: AnimeNames & Pick<NormalizedMediaItem, 'year' | 'type'>,
): boolean {
  if (entry.year == null || record.year !== entry.year) return false;
  const types =
    entry.isFilm === true ? ['MOVIE'] : entry.totalEpisodes === 1 ? ['TV', 'MOVIE'] : ['TV'];
  if (!types.includes(record.type)) return false;
  const names = nameKeys(entry);
  return [...nameKeys(record)].some((name) => names.has(name));
}

/** The one TMDB record that `isSameAnime` pairs with an AniList entry, or null. */
export function pickAnimeTmdbMatch(
  results: readonly NormalizedMediaItem[],
  entry: AnimeNames & Pick<NormalizedMediaItem, 'year' | 'isFilm' | 'totalEpisodes'>,
): NormalizedMediaItem | null {
  const matches = results.filter((result) => isSameAnime(entry, result));
  return matches.length === 1 ? (matches[0] ?? null) : null;
}

/** The one AniList entry that `isSameAnime` pairs with a TMDB record, or null. */
export function pickAniListMatch(
  results: readonly NormalizedMediaItem[],
  record: AnimeNames & Pick<NormalizedMediaItem, 'year' | 'type'>,
): NormalizedMediaItem | null {
  const matches = results.filter(
    (result) => result.type === 'ANIME' && isSameAnime(result, record),
  );
  return matches.length === 1 ? (matches[0] ?? null) : null;
}
