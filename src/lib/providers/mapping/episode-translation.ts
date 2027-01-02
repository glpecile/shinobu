import type { AniListEpisodeSchedule } from '@/lib/providers/anilist/episodes';
import type { NormalizedSeason } from '@/types/media';

import type { AniZipEpisodeMap } from './anizip';

interface MappedTable {
  season: number;
  /** True when the table crosses a canonical season boundary — no extrapolating. */
  spansSeasons: boolean;
  absoluteGap: boolean;
  /** Highest entry-relative episode the table actually carries. */
  lastEntryNumber: number;
  /** Its canonical episode number — the base every extrapolation counts from. */
  lastCanonicalNumber: number;
  /** And its absolute position, so an extrapolated row can be placed too. */
  lastAbsoluteNumber?: number;
}

/** Reads the run of episodes that a table holds. Null for an empty table and for one with gaps. */
export function describeTable(map: AniZipEpisodeMap): MappedTable | null {
  const rows = [...map.entries()].sort(([a], [b]) => a - b);
  if (rows.length === 0) return null;

  const season = rows[0][1].season;
  let spansSeasons = false;
  let absoluteGap = false;
  for (let index = 1; index < rows.length; index++) {
    const [entryNumber, canonical] = rows[index];
    const [previousEntry, previousCanonical] = rows[index - 1];
    if (entryNumber !== previousEntry + 1) return null;

    const currentAbsolute = canonical.absolute;
    const previousAbsolute = previousCanonical.absolute;
    if (
      currentAbsolute != null &&
      previousAbsolute != null &&
      currentAbsolute !== previousAbsolute + 1
    ) {
      absoluteGap = true;
    }
    if (
      canonical.season === previousCanonical.season &&
      canonical.number !== previousCanonical.number + 1
    ) {
      return null;
    }

    if (canonical.season !== season) spansSeasons = true;
  }
  if (absoluteGap && spansSeasons) return null;

  const [lastEntryNumber, lastCanonical] = rows[rows.length - 1];
  return {
    season,
    spansSeasons,
    absoluteGap,
    lastEntryNumber,
    lastCanonicalNumber: lastCanonical.number,
    ...(lastCanonical.absolute != null ? { lastAbsoluteNumber: lastCanonical.absolute } : {}),
  };
}

/**
 * A split-cour sequel that ani.zip hasn't mapped yet continues its prequel's
 * numbering, so entry episode n is the prequel's last row plus n. Only a
 * gap-free prequel table that reaches the prequel's final episode qualifies.
 * `placeInLayout` still checks every row against the tracker's seasons. These
 * invented rows carry no absolute number: crossing into another season needs
 * the sequel's own mapping, since the trackers' season lengths may differ.
 */
export function continuePrequelTable(
  prequel: AniZipEpisodeMap | null,
  prequelEpisodes: number,
  entryNumbers: readonly number[],
): AniZipEpisodeMap | null {
  if (prequel == null) return null;
  const table = describeTable(prequel);
  if (table == null || table.absoluteGap || table.lastEntryNumber !== prequelEpisodes) {
    return null;
  }
  const last = prequel.get(table.lastEntryNumber);
  if (last == null) return null;
  return new Map(
    entryNumbers.map((entryNumber) => [
      entryNumber,
      {
        season: last.season,
        number: last.number + entryNumber,
      },
    ]),
  );
}

const AIR_DATE_TOLERANCE_MS = 36 * 60 * 60_000;
const SAME_RUN_GAP_MS = 45 * 24 * 60 * 60_000;

/**
 * Places a whole AniList entry in a show's regular seasons by air date. Null unless the show
 * has one consecutive run of episodes on the entry's dates, one for each entry episode. Null
 * too when season 0 has no episodes, a special shares those dates, the run starts a season, or
 * another episode of the season airs within `SAME_RUN_GAP_MS` of the run.
 */
export function placeByAirDate(
  schedule: AniListEpisodeSchedule,
  seasons: readonly NormalizedSeason[],
): AniZipEpisodeMap | null {
  const airing = [...schedule.airing].sort((a, b) => a.episode - b.episode);
  if (airing.length === 0 || airing.length !== schedule.episodes) return null;
  if (seasons.some((season) => season.number === 0 && season.episodes.length === 0)) return null;
  const near = (firstAired: string | undefined, airingAt: number) =>
    Math.abs(Date.parse(firstAired ?? '') - airingAt * 1000) <= AIR_DATE_TOLERANCE_MS;
  const rows = seasons.flatMap((season) =>
    season.episodes
      .filter(({ firstAired }) => airing.some(({ airingAt }) => near(firstAired, airingAt)))
      .map(({ number, firstAired }) => ({ season: season.number, number, firstAired })),
  );
  const isRun =
    rows.length === airing.length &&
    airing.every(
      ({ episode, airingAt }, index) =>
        episode === index + 1 &&
        near(rows[index].firstAired, airingAt) &&
        rows[index].season === rows[0].season &&
        rows[index].number === rows[0].number + index,
    );
  if (!isRun || rows[0].season === 0) return null;
  const { season, number } = rows[0];
  const others = (seasons.find((candidate) => candidate.number === season)?.episodes ?? []).filter(
    (episode) => episode.number < number || episode.number >= number + rows.length,
  );
  const airsClose = others.some((other) =>
    rows.some(
      (row) =>
        Math.abs(Date.parse(other.firstAired ?? '') - Date.parse(row.firstAired ?? '')) <=
        SAME_RUN_GAP_MS,
    ),
  );
  const hasDatedPrevious = others.some(
    (other) => other.number === number - 1 && !Number.isNaN(Date.parse(other.firstAired ?? '')),
  );
  if (airsClose || !hasDatedPrevious) return null;
  return new Map(rows.map(({ season, number }, index) => [index + 1, { season, number }]));
}

/**
 * Reverse the ani.zip table: canonical `{season, number}` → the AniDB-derived
 * entry number AniList and Simkl's anime catalog count by (plan 0034 KTD-6). Two axes,
 * mirroring `placeInLayout`'s forward direction: the TVDB `{season, number}`
 * pair first, then the gap-free `absolute` axis for the single-continuous-season case
 * (a tracker that keeps one season yields canonical `{1, absolute}`). `null` on
 * a miss *or* an ambiguous match — a wrong episode number is worse than no
 * write.
 */
export function entryNumberFor(
  map: AniZipEpisodeMap,
  episode: { season: number; number: number },
): number | null {
  let direct: number | undefined;
  let absolute: number | null | undefined;
  for (const [entryNumber, row] of map) {
    if (row.season === episode.season && row.number === episode.number) {
      if (direct != null) return null;
      direct = entryNumber;
    }
    if (episode.season === 1 && row.season > 1 && row.absolute === episode.number) {
      absolute = absolute === undefined ? entryNumber : null;
    }
  }
  if (direct != null) return direct;
  if (absolute == null) return null;
  const table = describeTable(map);
  return table == null || table.absoluteGap ? null : absolute;
}
