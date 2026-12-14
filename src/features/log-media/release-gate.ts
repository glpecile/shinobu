import { hasAired, parseLocalInstant } from '@/lib/time/has-aired';
import { localDayOffset } from '@/lib/time/relative-day';
import type { NormalizedEpisode, NormalizedMediaItem, ReleaseCalendar } from '@/types/media';

export type FilmReleaseStatus = 'released' | 'unreleased' | 'unknown';

export interface FilmRelease {
  kind: keyof ReleaseCalendar;
  date: string;
}

const RELEASE_PREFIX: Record<keyof ReleaseCalendar, string> = {
  theatrical: 'In theaters',
  digital: 'Digital',
  physical: 'On disc',
};

export function unreleasedFilmLabel(
  release: FilmRelease | undefined,
  now: Date = new Date(),
): string {
  const offset = localDayOffset(release?.date, now);
  if (release == null || offset == null || offset < 0) return 'Not yet released';
  const prefix = RELEASE_PREFIX[release.kind];
  if (offset > 1) return `${prefix} in ${offset} days`;
  return `${prefix} ${offset === 0 ? 'today' : 'tomorrow'}`;
}

function isFilmLike(item: Pick<NormalizedMediaItem, 'type' | 'isFilm'>): boolean {
  return item.type === 'MOVIE' || (item.type === 'ANIME' && item.isFilm === true);
}

/** `releaseDate` (counted as theatrical) and each calendar date that is set. */
export function filmReleases(
  item: Pick<NormalizedMediaItem, 'releaseDate' | 'releaseCalendar'>,
): FilmRelease[] {
  const calendar = item.releaseCalendar;
  const releases: [keyof ReleaseCalendar, string | undefined][] = [
    ['theatrical', calendar?.theatrical],
    ['digital', calendar?.digital],
    ['physical', calendar?.physical],
    ['theatrical', item.releaseDate],
  ];
  return releases.flatMap(([kind, date]) => (date == null || date === '' ? [] : [{ kind, date }]));
}

export function firstRelease(
  item: Pick<NormalizedMediaItem, 'releaseDate' | 'releaseCalendar'>,
): FilmRelease | undefined {
  let first: FilmRelease | undefined;
  let firstTime = Infinity;
  for (const release of filmReleases(item)) {
    const time = parseLocalInstant(release.date)?.getTime();
    if (time != null && time < firstTime) {
      first = release;
      firstTime = time;
    }
  }
  return first;
}

export function filmReleaseStatus(
  item: Pick<NormalizedMediaItem, 'releaseDate' | 'releaseCalendar' | 'year'>,
  now: Date = new Date(),
): FilmReleaseStatus {
  const date = firstRelease(item)?.date;
  if (date != null) {
    return hasAired(date, now) ? 'released' : 'unreleased';
  }
  if (item.year != null && item.year < now.getFullYear()) return 'released';
  return 'unknown';
}

export function watchlistCtaIsPrimary(
  item: Pick<NormalizedMediaItem, 'type' | 'isFilm' | 'releaseDate' | 'releaseCalendar' | 'year'>,
  now: Date = new Date(),
): boolean {
  if (!isFilmLike(item)) return false;
  return filmReleaseStatus(item, now) === 'unknown';
}

export function needsReleaseEnrichment(
  item: Pick<NormalizedMediaItem, 'type' | 'isFilm' | 'releaseDate' | 'releaseCalendar' | 'year'> & {
    id?: string;
  },
  now: Date = new Date(),
): boolean {
  if (!isFilmLike(item)) return false;
  const status = filmReleaseStatus(item, now);
  if (status !== 'unreleased') return status === 'unknown';
  return item.releaseCalendar == null || item.id?.startsWith('trakt-') === true;
}

/** AniList lists undated episodes for both announced and back-catalogue shows. */
export function hasStartedAiring(
  item: Pick<NormalizedMediaItem, 'releaseDate' | 'releaseCalendar' | 'year'>,
  episodes: readonly Pick<NormalizedEpisode, 'firstAired'>[],
  now: Date = new Date(),
): boolean {
  if (episodes.some((episode) => hasAired(episode.firstAired, now))) return true;
  return filmReleaseStatus(item, now) === 'released';
}

export type PreAiringDisplay = 'progress' | 'countdown' | 'hidden';

/** Falls back to earliest episode air date because AniList items carry no releaseDate. */
export function seriesPremiere(
  item: Pick<NormalizedMediaItem, 'releaseDate'>,
  episodes: readonly Pick<NormalizedEpisode, 'firstAired'>[],
): string | undefined {
  if (item.releaseDate != null && item.releaseDate !== '') return item.releaseDate;
  let earliest: string | undefined;
  for (const episode of episodes) {
    const date = episode.firstAired;
    if (date == null || date === '') continue;
    if (earliest == null || date < earliest) earliest = date;
  }
  return earliest;
}

export function preAiringDisplay(
  item: Pick<NormalizedMediaItem, 'type' | 'isFilm' | 'releaseDate' | 'releaseCalendar' | 'year'>,
  episodes: readonly Pick<NormalizedEpisode, 'firstAired'>[] | undefined,
  logged: number,
  now: Date = new Date(),
): PreAiringDisplay {
  if (item.type !== 'TV' && !(item.type === 'ANIME' && item.isFilm !== true)) {
    return 'progress';
  }
  if (logged > 0) return 'progress';
  if (episodes !== undefined && hasStartedAiring(item, episodes, now)) return 'progress';
  const status = filmReleaseStatus(item, now);
  if (status === 'released') return 'progress';
  if (status === 'unreleased') return 'countdown';
  if (episodes === undefined) return 'progress';
  const premiere = seriesPremiere(item, episodes);
  return premiere != null && localDayOffset(premiere, now) != null ? 'countdown' : 'hidden';
}
