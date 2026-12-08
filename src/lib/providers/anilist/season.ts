/** AniList's four cours — the `MediaSeason` enum values its API accepts. */
export type AnimeSeason = 'WINTER' | 'SPRING' | 'SUMMER' | 'FALL';

export interface AnimeSeasonWindow {
  season: AnimeSeason;
  year: number;
}

/**
 * The browse season advances 10 local calendar days before AniList's quarter
 * boundaries (January, April, July, October), so upcoming titles appear early.
 * Airing-instant comparisons stay in lib/time/has-aired.ts.
 */
export function animeSeasonAt(date: Date): { season: AnimeSeason; year: number } {
  const browseDate = new Date(date);
  browseDate.setDate(browseDate.getDate() + 10);
  const month = browseDate.getMonth();
  const season: AnimeSeason =
    month <= 2 ? 'WINTER' : month <= 5 ? 'SPRING' : month <= 8 ? 'SUMMER' : 'FALL';
  return { season, year: browseDate.getFullYear() };
}

/** "Summer 2026" — display form of a season window. */
export function animeSeasonLabel({ season, year }: AnimeSeasonWindow): string {
  const name = season.charAt(0) + season.slice(1).toLowerCase();
  return `${name} ${year}`;
}

export const ANIME_SEASONS: readonly AnimeSeason[] = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];

/**
 * The year range the seasons explorer lets the user step through. AniList's
 * catalogue thins out fast before the 1960s, and one year past the current
 * one covers everything already announced.
 */
export const MIN_ANIME_YEAR = 1960;
export function maxAnimeYear(now: Date): number {
  return now.getFullYear() + 1;
}

/** The same season a year away, except that Fall steps forward to Winter and Winter back to Fall. */
export function stepAnimeYear({ season, year }: AnimeSeasonWindow, step: 1 | -1): AnimeSeasonWindow {
  const [edge, across]: AnimeSeason[] = step === 1 ? ['FALL', 'WINTER'] : ['WINTER', 'FALL'];
  return { season: season === edge ? across : season, year: year + step };
}

/**
 * A season window out of route params (`?season=SUMMER&year=2026`). Anything
 * missing or malformed falls back field-by-field, so a shared link with a typo
 * still opens *a* season instead of a blank screen.
 */
export function parseAnimeSeasonWindow(
  params: { season?: string; year?: string },
  fallback: AnimeSeasonWindow,
): AnimeSeasonWindow {
  const season = ANIME_SEASONS.find((candidate) => candidate === params.season);
  const year = Number(params.year);
  return {
    season: season ?? fallback.season,
    year: Number.isInteger(year) && year >= MIN_ANIME_YEAR ? year : fallback.year,
  };
}

/**
 * The explorer's format narrowing, mapped to AniList's `format` /
 * `format_not` arguments. `TV` is everything but films — the home row's shape,
 * so the explorer opened from the row shares its cache entry.
 */
export type AnimeFormatFilter = 'ALL' | 'TV' | 'MOVIE';
const ANIME_FORMAT_FILTERS: readonly AnimeFormatFilter[] = ['ALL', 'TV', 'MOVIE'];

export function parseAnimeFormatFilter(param: string | undefined): AnimeFormatFilter {
  return ANIME_FORMAT_FILTERS.find((candidate) => candidate === param) ?? 'ALL';
}
