import type { AniListEpisodeSchedule } from '@/lib/providers/anilist/episodes';
import {
  simklCombinedRelease,
  simklNumberEvidence,
  type SimklEpisodeRow,
} from '@/lib/providers/simkl/reads';

import type { AniZipCanonicalEpisode, AniZipEpisodeMap, AniZipEpisodeMapping } from './anizip';
import { continuePrequelTable, describeTable, entryNumberFor } from './episode-translation';
import { placeInLayout, type SeasonLayout } from './season-layout';

/** What shows that two episodes are the same. */
export type Evidence = 'ani.zip' | 'air date' | 'combined release' | 'inferred';

/** Why an episode has no link. `reasonText` gives the text for the log. */
export type Reason =
  | 'unverified'
  | 'no-simkl-match'
  | 'no-anilist-id'
  | 'no-record'
  | 'no-rows'
  | 'gaps'
  | 'not-yet'
  | 'season-boundary'
  | 'past-end';

/** An episode as TVDB and TMDB count it. `absolute` counts from the first episode of the show. */
export type SeasonEpisode = Pick<AniZipCanonicalEpisode, 'season' | 'number' | 'absolute'>;

export type Link<T> = { episodes: T[]; evidence: Evidence } | { unknown: Reason };

/**
 * Episodes that are one release on at least one list. Two lists with the same count of
 * episodes pair them in order.
 */
export interface AlignmentRow {
  anilist: number[];
  simkl: Link<number>;
  canonical: Link<SeasonEpisode>;
}

/** The episodes of one AniList entry, from episode 1, in order. */
export type Alignment = readonly AlignmentRow[];

export interface AlignmentFacts {
  table: AniZipEpisodeMapping;
  /** The last episode that the alignment must reach. The table can reach further. */
  through?: number;
  /** The episode count of the entry. */
  total?: number;
  /** The episode lists of Simkl and AniList, with the minutes of a sole AniDB episode. */
  dates?: {
    simkl: readonly SimklEpisodeRow[];
    anilist: AniListEpisodeSchedule;
    soleMinutes: number | null;
  } | null;
  /** The places that the air dates give an entry without a table. */
  aired?: AniZipEpisodeMap | null;
  /** Set when AniList has no later cour. `prequel` is for an entry without a table. */
  lastCour?: { prequel?: 'none' | { table: AniZipEpisodeMap | null; episodes: number } } | null;
}

/** How many episodes past the table a late ani.zip can be. */
const MAX_EXTRAPOLATION = 2;

const unknown = (reason: Reason): { unknown: Reason } => ({ unknown: reason });

function hasRows(table: AniZipEpisodeMapping): table is AniZipEpisodeMap {
  return table != null && table !== 'unverified' && table.size > 0;
}

function seasonEpisode({ season, number, absolute }: SeasonEpisode): SeasonEpisode {
  return { season, number, ...(absolute != null ? { absolute } : {}) };
}

function canonicalLinks(
  { table, total, aired, lastCour }: AlignmentFacts,
  numbers: readonly number[],
): (number: number) => Link<SeasonEpisode> {
  if (table === 'unverified') return () => unknown('unverified');
  if (hasRows(table)) {
    const run = describeTable(table);
    return (number) => {
      const row = table.get(number);
      if (row != null) return { episodes: [seasonEpisode(row)], evidence: 'ani.zip' };
      if (run == null) return unknown('gaps');
      const past = number - run.lastEntryNumber;
      if (past < 1 || past > MAX_EXTRAPOLATION || run.absoluteGap || lastCour == null)
        return unknown('not-yet');
      if (run.spansSeasons) return unknown('season-boundary');
      if (total != null && number > total) return unknown('past-end');
      const { season, lastCanonicalNumber, lastAbsoluteNumber } = run;
      const absolute = lastAbsoluteNumber == null ? undefined : lastAbsoluteNumber + past;
      return {
        episodes: [seasonEpisode({ season, number: lastCanonicalNumber + past, absolute })],
        evidence: 'inferred',
      };
    };
  }
  const miss = unknown(table == null ? 'no-record' : 'no-rows');
  if (aired != null) {
    return (number) => {
      const row = aired.get(number);
      return row == null ? miss : { episodes: [seasonEpisode(row)], evidence: 'air date' };
    };
  }
  const prequel = lastCour?.prequel;
  if (prequel === 'none' && table != null) {
    return (number) => ({
      episodes: [{ season: 1, number, absolute: number }],
      evidence: 'inferred',
    });
  }
  const continued =
    prequel == null || prequel === 'none'
      ? null
      : continuePrequelTable(prequel.table, prequel.episodes, numbers);
  return (number) => {
    const row = continued?.get(number);
    return row == null ? miss : { episodes: [seasonEpisode(row)], evidence: 'inferred' };
  };
}

function simklLinks({ table, dates }: AlignmentFacts): (number: number) => Link<number> {
  if (table === 'unverified') return () => unknown('unverified');
  if (hasRows(table)) {
    const shifted = [...table.values()].some((row) => row.anidb != null);
    return (number) => {
      const row = table.get(number);
      const simkl = shifted ? row?.anidb : number;
      if (simkl == null) return unknown('unverified');
      return { episodes: [simkl], evidence: row == null ? 'inferred' : 'ani.zip' };
    };
  }
  if (dates == null) return () => unknown('no-simkl-match');
  const evidenceOf = simklNumberEvidence(dates.simkl, dates.anilist);
  return (number) => {
    const evidence = evidenceOf(number);
    return evidence == null ? unknown('no-simkl-match') : { episodes: [number], evidence };
  };
}

function joined(links: readonly Link<SeasonEpisode>[]): Link<SeasonEpisode> {
  const known = links.filter((link) => 'episodes' in link);
  return known.length < links.length
    ? links.find((link) => 'unknown' in link)!
    : { episodes: known.flatMap(({ episodes }) => episodes), evidence: known[0].evidence };
}

/** Links the episodes of one AniList entry to Simkl and to the seasons of its show. */
export function buildAlignment(facts: AlignmentFacts): Alignment {
  const { table, through = 0, dates } = facts;
  const release =
    dates == null ? null : simklCombinedRelease(dates.simkl, dates.anilist, dates.soleMinutes);
  const listed = hasRows(table) ? [...table.keys()] : [];
  const length = Math.max(through, release ?? 0, ...listed);
  const numbers = Array.from({ length }, (_, index) => index + 1);
  const canonical = canonicalLinks(facts, numbers);
  const simkl = simklLinks(facts);
  const rows = numbers.map(
    (number): AlignmentRow => ({
      anilist: [number],
      simkl: simkl(number),
      canonical: canonical(number),
    }),
  );
  if (release == null) return rows;
  return [
    {
      anilist: numbers.slice(0, release),
      simkl: { episodes: [1], evidence: 'combined release' },
      canonical: joined(rows.slice(0, release).map((row) => row.canonical)),
    },
    ...rows.slice(release).map((row) => ({ ...row, simkl: unknown('no-simkl-match') })),
  ];
}

function pairedCanonical({ anilist, canonical }: AlignmentRow, number: number): Link<SeasonEpisode> {
  return 'unknown' in canonical || canonical.episodes.length !== anilist.length
    ? canonical
    : { ...canonical, episodes: [canonical.episodes[anilist.indexOf(number)]] };
}

function rowOf(alignment: Alignment, anilist: number): AlignmentRow | undefined {
  return alignment.find((row) => row.anilist.includes(anilist));
}

/** The season and number of one AniList episode. */
export function canonicalOf(alignment: Alignment, anilist: number): Link<SeasonEpisode> {
  const row = rowOf(alignment, anilist);
  return row == null ? unknown('not-yet') : pairedCanonical(row, anilist);
}

/** Every AniList episode that has a season and number. */
export function canonicalEpisodes(alignment: Alignment): Map<number, SeasonEpisode> {
  return new Map(
    alignment.flatMap((row) =>
      row.anilist.flatMap((number): [number, SeasonEpisode][] => {
        const link = pairedCanonical(row, number);
        return 'unknown' in link ? [] : [[number, link.episodes[0]]];
      }),
    ),
  );
}

/** The AniList episode at each season and number, or null when one has no link. */
export function aniListEpisodesAt(
  alignment: Alignment,
  places: readonly SeasonEpisode[],
): number[] | null {
  const canonical = canonicalEpisodes(alignment);
  const numbers = places.map((place) => entryNumberFor(canonical, place));
  return numbers.every((number) => number != null) ? numbers : null;
}

/** The AniList episodes that Simkl episodes hold, or null when one has no link. */
export function aniListEpisodesOf(
  alignment: Alignment,
  simkl: readonly number[],
): number[] | null {
  const rows = simkl.map((number) =>
    alignment.find((row) => 'episodes' in row.simkl && row.simkl.episodes.includes(number)),
  );
  return rows.every((row) => row != null) ? rows.flatMap((row) => row.anilist) : null;
}

/**
 * The Simkl episodes that a log of AniList episodes saves. Simkl saves a release with its last
 * episode. `unfinished` is the release of a log that leaves that episode out.
 */
export function simklEpisodesOf(
  alignment: Alignment,
  anilist: readonly number[],
): { episodes: number[] } | { unknown: Reason } | { unfinished: AlignmentRow } {
  const rows = [...new Set(anilist.map((number) => rowOf(alignment, number)))];
  const episodes: number[] = [];
  for (const row of rows) {
    if (row == null) return unknown('no-simkl-match');
    if ('unknown' in row.simkl) return row.simkl;
    if (anilist.includes(row.anilist[row.anilist.length - 1])) episodes.push(...row.simkl.episodes);
  }
  return episodes.length === 0 && rows[0] != null ? { unfinished: rows[0] } : { episodes };
}

export type EpisodePlaces =
  { ok: true; episodes: { season: number; number: number }[] } | { ok: false; reason: string };

/** The places of AniList episodes in the seasons of a tracker. Places all of them or none. */
export function placeEntryEpisodes(
  alignment: Alignment,
  anilist: readonly number[],
  layout: SeasonLayout | null,
): EpisodePlaces {
  const miss = (reason: string): EpisodePlaces => ({ ok: false, reason });
  const links = anilist.map((number) => ({ number, link: canonicalOf(alignment, number) }));
  for (const { number, link } of links)
    if ('unknown' in link) return miss(reasonText(link.unknown, number));
  if (layout == null) return miss('couldn’t read this show’s season list to place the episode');
  const run = describeTable(canonicalEpisodes(alignment));
  if (run == null) return miss(reasonText('gaps'));
  const episodes: { season: number; number: number }[] = [];
  for (const { link } of links) {
    if ('unknown' in link) continue;
    for (const { season, number, absolute } of link.episodes) {
      const place = placeInLayout(layout, {
        season,
        number,
        ...(absolute != null && !run.absoluteGap ? { absolute } : {}),
      });
      if (place == null)
        return miss(`this show has no season ${season} episode ${number} to log against`);
      episodes.push(place);
    }
  }
  return episodes.length === 0 ? miss('no episodes to map') : { ok: true, episodes };
}

/** Whether Simkl has an AniList episode as watched. Without a link it compares the same number. */
export function watchedOnSimkl(
  alignment: Alignment | undefined,
  anilist: number,
  watchedKeys: ReadonlySet<string>,
): boolean {
  const link = rowOf(alignment ?? [], anilist)?.simkl;
  const episodes = link != null && 'episodes' in link ? link.episodes : [anilist];
  return episodes.every((episode) => watchedKeys.has(`1-${episode}`));
}

/** The places that an AniList progress, or a Simkl one, has watched. */
export function watchedKeysInLayout(
  layout: SeasonLayout | null | undefined,
  alignment: Alignment | null | undefined,
  progress: number,
  simklProgress = false,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const row of alignment ?? []) {
    for (const number of row.anilist) {
      const watched = simklProgress
        ? 'episodes' in row.simkl && Math.max(...row.simkl.episodes) <= progress
        : number <= progress;
      const link = pairedCanonical(row, number);
      if (!watched || 'unknown' in link) continue;
      const place = placeInLayout(layout, link.episodes[0]);
      if (place != null) keys.add(`${place.season}-${place.number}`);
    }
  }
  return keys;
}

const UNVERIFIED = 'ani.zip could not verify episode alignment for this entry';

/** The text that the log shows for an episode without a link. */
export function reasonText(reason: Reason, episode?: number): string {
  switch (reason) {
    case 'unverified':
    case 'no-simkl-match':
      return UNVERIFIED;
    case 'no-anilist-id':
      return 'no AniList id to resolve a canonical season from';
    case 'no-record':
      return 'no ani.zip season mapping for this entry';
    case 'no-rows':
      return 'ani.zip has no episode mapping for this entry yet';
    case 'gaps':
      return 'ani.zip’s episode numbering for this entry has gaps — the season can’t be resolved safely';
    case 'not-yet':
      return `ani.zip has no season mapping for episode ${episode} of this entry yet`;
    case 'season-boundary':
      return 'this entry’s episodes cross a season boundary — Shinobu won’t guess past the last mapped one';
    case 'past-end':
      return `episode ${episode} is past this entry’s episodes — no season mapping`;
  }
}

/** The text for a release that Simkl has as one episode, when the log leaves its end out. */
export function unfinishedText(release: AlignmentRow): string {
  return `Simkl has this release as one episode. Log episode ${release.anilist[release.anilist.length - 1]} to save it there`;
}
