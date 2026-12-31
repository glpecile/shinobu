import type { AniListEpisodeSchedule } from '@/lib/providers/anilist/episodes';
import type { AniZipEpisodes } from '@/lib/providers/mapping/anizip';
import type { SimklEpisodeRow } from '@/lib/providers/simkl/reads';

export type Place = { season: number; number: number };
export type Truth = number | Place | 'special' | undefined;
const DAY = 86_400_000;

export function nearest<T>(
  rows: readonly T[],
  at: number,
  date: (row: T) => number,
): T | undefined {
  if (!Number.isFinite(at)) return undefined;
  const candidates = rows
    .map((row) => ({ row, distance: Math.abs(date(row) - at) }))
    .filter(({ distance }) => distance <= 1.5 * DAY)
    .sort((a, b) => a.distance - b.distance);
  if (candidates.length === 0) return undefined;
  if (candidates.length > 1 && candidates[1].distance - candidates[0].distance < DAY / 4)
    return undefined;
  return candidates[0].row;
}

const airedEpisode = (schedule: AniListEpisodeSchedule, date: string | null | undefined) =>
  nearest(schedule.airing, Date.parse(date ?? ''), (row) => row.airingAt * 1000)?.episode;

const regularRows = (table: AniZipEpisodes) =>
  Object.entries(table)
    .filter(([key, row]) => /^\d+$/.test(key) && Number(key) > 0 && (row?.seasonNumber ?? 0) > 0)
    .sort(([a], [b]) => Number(a) - Number(b));

export function entryTruth(
  schedule: AniListEpisodeSchedule,
  rows: readonly SimklEpisodeRow[],
  n: number,
): Truth {
  const at = (schedule.airing.find((row) => row.episode === n)?.airingAt ?? NaN) * 1000;
  const match = nearest(rows, at, (row) => Date.parse(row.date ?? ''));
  if (match == null || airedEpisode(schedule, match.date) !== n) return undefined;
  return match.type === 'episode' ? (match.episode ?? undefined) : 'special';
}

export function anilistTruth(
  schedule: AniListEpisodeSchedule,
  rows: readonly SimklEpisodeRow[],
  n: number,
): number | undefined {
  const source = rows.find((row) => row.type === 'episode' && row.episode === n);
  const match = airedEpisode(schedule, source?.date);
  return match != null && entryTruth(schedule, rows, match) === n ? match : undefined;
}

export function alignedPrefix(
  schedule: AniListEpisodeSchedule,
  rows: readonly SimklEpisodeRow[],
  now: number,
): boolean {
  const aired = schedule.airing.filter((row) => row.airingAt * 1000 <= now);
  const last = Math.max(0, ...aired.map((row) => row.episode));
  if (last < 1 || aired.length !== last) return false;
  for (let n = 1; n <= last; n++) if (entryTruth(schedule, rows, n) !== n) return false;
  return true;
}

export function tableOffset(
  schedule: AniListEpisodeSchedule,
  table: AniZipEpisodes,
): number | undefined {
  const regular = regularRows(table);
  if (regular.length === 0) return undefined;
  const premiere = Date.parse(table['1']?.airDate ?? '');
  const specials = Object.entries(table).filter(([key]) => key === '0' || /^S\d+$/.test(key));
  const early = specials.some(([, row]) => {
    const day = Date.parse(row?.airDate ?? '');
    return Number.isFinite(day) && !(day > premiere);
  });
  if (!early) return 0;
  if (schedule.episodes == null || schedule.airing.length !== schedule.episodes) return undefined;
  for (const offset of [0, 1]) {
    if (schedule.episodes !== regular.length + offset) continue;
    if (
      offset === 1 &&
      specials.filter(([, row]) => airedEpisode(schedule, row?.airDate) === 1).length !== 1
    )
      continue;
    if (
      regular.every(([key, row]) => airedEpisode(schedule, row?.airDate) === Number(key) + offset)
    )
      return offset;
  }
  return undefined;
}

export function entryMappingProven(
  schedule: AniListEpisodeSchedule,
  table: AniZipEpisodes,
  rows: readonly SimklEpisodeRow[],
  n: number,
  now: number,
): boolean {
  const offset = tableOffset(schedule, table);
  const premiere = Date.parse(
    rows.find((row) => row.type === 'episode' && row.episode === 1)?.date ?? '',
  );
  const noEarlySpecial =
    Number.isFinite(premiere) &&
    rows.every((row) => row.type === 'episode' || Date.parse(row.date ?? '') > premiere);
  return (
    (offset != null && table[String(n - offset)] != null) ||
    alignedPrefix(schedule, rows, now) ||
    (noEarlySpecial && entryTruth(schedule, rows, n) === n)
  );
}

export function canonicalPlace(
  table: AniZipEpisodes,
  offset: number | undefined,
  n: number,
  layout: readonly { season: number; episodeCount: number }[],
): Truth {
  if (offset == null) return undefined;
  if (n <= offset) return 'special';
  const row = table[String(n - offset)];
  if (row?.seasonNumber == null || row.episodeNumber == null) return undefined;
  if (row.seasonNumber === 0) return 'special';
  const regular = regularRows(table);
  const gap = (absolute: boolean) =>
    regular.some(([key, value], i) => {
      if (i === 0) return false;
      const [previousKey, previous] = regular[i - 1];
      if (Number(key) !== Number(previousKey) + 1) return true;
      if (absolute)
        return value?.absoluteEpisodeNumber !== (previous?.absoluteEpisodeNumber ?? NaN) + 1;
      return (
        value?.seasonNumber === previous?.seasonNumber &&
        value?.episodeNumber !== (previous?.episodeNumber ?? NaN) + 1
      );
    });
  if (gap(false)) return undefined;
  const seasons = layout
    .filter((season) => season.season > 0)
    .toSorted((a, b) => a.season - b.season);
  const named = seasons.find((s) => s.season === row.seasonNumber);
  if (named != null && row.episodeNumber > 0 && row.episodeNumber <= named.episodeCount)
    return { season: row.seasonNumber, number: row.episodeNumber };
  if (row.absoluteEpisodeNumber != null && row.absoluteEpisodeNumber > 0) {
    if (gap(true)) return undefined;
    let absolute = row.absoluteEpisodeNumber;
    for (const season of seasons) {
      if (absolute <= season.episodeCount) return { season: season.season, number: absolute };
      absolute -= season.episodeCount;
    }
    return undefined;
  }
  return undefined;
}

export function continuationPlace(
  table: AniZipEpisodes,
  count: number,
  n: number,
  layout: readonly { season: number; episodeCount: number }[],
): Truth {
  const last = table[String(count)];
  if (last?.seasonNumber == null || last.episodeNumber == null) return undefined;
  for (let i = 1; i <= count; i++) {
    const row = table[String(i)];
    if (
      row?.seasonNumber !== last.seasonNumber ||
      row.episodeNumber !== last.episodeNumber - count + i
    )
      return undefined;
    if (
      last.absoluteEpisodeNumber != null &&
      row.absoluteEpisodeNumber !== last.absoluteEpisodeNumber - count + i
    )
      return undefined;
  }
  return canonicalPlace(
    { '1': { seasonNumber: last.seasonNumber, episodeNumber: last.episodeNumber + n } },
    0,
    1,
    layout,
  );
}

export function verdict(
  expected: Truth,
  actual: readonly (number | Place)[] | undefined,
  skipped: boolean,
  requireMapping: boolean,
): 'wrong-skip' | 'wrong-number' | 'safe-skip' | 'unproved' | 'ok' {
  if (!skipped && actual != null && actual.length !== 1) return 'wrong-number';
  if (expected == null) return skipped ? 'safe-skip' : 'unproved';
  if (skipped) return expected !== 'special' && requireMapping ? 'wrong-skip' : 'safe-skip';
  if (expected === 'special' || JSON.stringify(expected) !== JSON.stringify(actual?.[0]))
    return 'wrong-number';
  return 'ok';
}
