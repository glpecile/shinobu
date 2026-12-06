import { describe, expect, test } from 'bun:test';

import type { AniZipEpisodeMap } from './anizip';
import { continuePrequelTable, entryNumberFor, translateEntryEpisodes } from './episode-translation';
import type { SeasonLayout } from './season-layout';

/**
 * Entry-relative 1..n → canonical `season`, starting at `firstCanonical` and
 * `firstAbsolute`. Mirrors an ani.zip table: every row carries both the TVDB
 * pair and the absolute position.
 */
function table(
  season: number,
  entryNumbers: readonly number[],
  firstCanonical = 1,
  firstAbsolute = firstCanonical,
): AniZipEpisodeMap {
  return new Map(
    entryNumbers.map((entryNumber, index) => [
      entryNumber,
      {
        season,
        number: firstCanonical + index,
        absolute: firstAbsolute + index,
      },
    ]),
  );
}

/** A real layout, probed 2026-07-27 (both trackers agreed). */
const ONE_CONTINUOUS_SEASON: SeasonLayout = [{ season: 1, episodeCount: 24 }];

const SEQUEL_TABLE = table(2, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], 1, 13);

describe('translateEntryEpisodes', () => {
  test('a batch resolves every episode into the destination’s numbering', () => {
    expect(
      translateEntryEpisodes(SEQUEL_TABLE, [1, 2, 3], {
        layout: ONE_CONTINUOUS_SEASON,
      }),
    ).toEqual({
      ok: true,
      episodes: [
        { season: 1, number: 13 },
        { season: 1, number: 14 },
        { season: 1, number: 15 },
      ],
    });
  });

  test('the just-aired episode extrapolates, then still gets placed', () => {
    // Entry 12 isn't in the table yet; projected to S02E12 / absolute 24, then
    // placed into the single continuous season as episode 24.
    expect(translateEntryEpisodes(SEQUEL_TABLE, [12], { layout: ONE_CONTINUOUS_SEASON })).toEqual({
      ok: true,
      episodes: [{ season: 1, number: 24 }],
    });
  });

  test('a long-runner resolves against the destination instead of being refused', () => {
    // One AniList entry, a TVDB table that crosses a season boundary. The rows
    // it carries are real data — only guessing *past* the boundary is barred.
    const longRunner: AniZipEpisodeMap = new Map([
      ...table(1, [1, 2, 3, 4]),
      [5, { season: 2, number: 1, absolute: 5 }],
      [6, { season: 2, number: 2, absolute: 6 }],
    ]);

    expect(
      translateEntryEpisodes(longRunner, [5], {
        layout: [
          { season: 1, episodeCount: 4 },
          { season: 2, episodeCount: 12 },
        ],
      }),
    ).toEqual({ ok: true, episodes: [{ season: 2, number: 1 }] });
  });

  test('but a boundary-crossing table still refuses to extrapolate past its end', () => {
    const longRunner: AniZipEpisodeMap = new Map([
      ...table(1, [1, 2, 3, 4]),
      [5, { season: 2, number: 1, absolute: 5 }],
    ]);

    const result = translateEntryEpisodes(longRunner, [6], {
      layout: [
        { season: 1, episodeCount: 4 },
        { season: 2, episodeCount: 12 },
      ],
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toContain('season boundary');
  });

  test('past the distance bound is a miss, not a farther guess', () => {
    const result = translateEntryEpisodes(SEQUEL_TABLE, [14], {
      layout: ONE_CONTINUOUS_SEASON,
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toContain('no season mapping for episode 14');
  });

  test("the entry's declared episode count caps extrapolation independently", () => {
    // 13 is only two past the table's end, but the entry only has 12 episodes.
    const result = translateEntryEpisodes(SEQUEL_TABLE, [13], {
      layout: ONE_CONTINUOUS_SEASON,
      declaredEpisodeCount: 12,
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toContain('past this entry');

    // Inside the declared count, the same distance still resolves.
    expect(
      translateEntryEpisodes(SEQUEL_TABLE, [12], {
        layout: ONE_CONTINUOUS_SEASON,
        declaredEpisodeCount: 12,
      }),
    ).toEqual({ ok: true, episodes: [{ season: 1, number: 24 }] });
  });

  test('a gapped table is untrustworthy even for an episode it does carry', () => {
    const gapped: AniZipEpisodeMap = new Map([
      ...table(2, [1, 2, 3, 4]),
      ...table(2, [6, 7, 8, 9, 10, 11], 6, 6),
    ]);

    const result = translateEntryEpisodes(gapped, [3], {
      layout: ONE_CONTINUOUS_SEASON,
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toContain('gaps');
  });

  test('an absolute gap keeps direct season numbers usable in both directions', () => {
    const rows: AniZipEpisodeMap = new Map([
      [1, { season: 1, number: 16, absolute: 16 }],
      [2, { season: 1, number: 17, absolute: 18 }],
      [3, { season: 1, number: 18, absolute: 19 }],
    ]);
    expect(translateEntryEpisodes(rows, [3], { layout: ONE_CONTINUOUS_SEASON })).toEqual({
      ok: true,
      episodes: [{ season: 1, number: 18 }],
    });
    expect(entryNumberFor(rows, { season: 1, number: 18 })).toBe(3);
    expect(entryNumberFor(rows, { season: 1, number: 19 })).toBeNull();
    expect(translateEntryEpisodes(rows, [4], { layout: ONE_CONTINUOUS_SEASON }).ok).toBe(false);
  });

  test('a season-one table shifted in absolute does not steal the next cour via absolute', () => {
    const shifted: AniZipEpisodeMap = new Map([
      [2, { season: 1, number: 1, absolute: 2 }],
      [3, { season: 1, number: 2, absolute: 3 }],
    ]);
    expect(entryNumberFor(shifted, { season: 1, number: 2 })).toBe(3);
    expect(entryNumberFor(shifted, { season: 1, number: 3 })).toBeNull();
  });

  test('a season-number gap is rejected even when absolute numbers stay consecutive', () => {
    const gappedSeason: AniZipEpisodeMap = new Map([
      [1, { season: 1, number: 1, absolute: 1 }],
      [2, { season: 1, number: 3, absolute: 2 }],
      [3, { season: 1, number: 4, absolute: 3 }],
    ]);
    const result = translateEntryEpisodes(gappedSeason, [2], { layout: ONE_CONTINUOUS_SEASON });
    expect(result.ok === false && result.reason).toContain('gaps');
  });

  test('an episode the destination simply does not have is a miss', () => {
    // Mapped to episode 24 absolute, but this show only holds 12.
    const result = translateEntryEpisodes(SEQUEL_TABLE, [11], {
      layout: [{ season: 1, episodeCount: 12 }],
    });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toContain('no season');
  });

  test('an unreadable season layout is a miss, never a raw TVDB write', () => {
    const result = translateEntryEpisodes(SEQUEL_TABLE, [1], { layout: null });
    expect(result.ok).toBe(false);
    expect(result.ok === false && result.reason).toContain('season list');
  });

  test('a missing or empty map is an honest miss', () => {
    expect(translateEntryEpisodes(null, [1], { layout: ONE_CONTINUOUS_SEASON })).toEqual({
      ok: false,
      reason: 'no ani.zip season mapping for this entry',
    });
    expect(translateEntryEpisodes(new Map(), [1], { layout: ONE_CONTINUOUS_SEASON }).ok).toBe(
      false,
    );
    expect(translateEntryEpisodes(SEQUEL_TABLE, [], { layout: ONE_CONTINUOUS_SEASON }).ok).toBe(
      false,
    );
  });

  test('all-or-nothing: one unmappable episode fails the whole batch', () => {
    const result = translateEntryEpisodes(SEQUEL_TABLE, [11, 20], {
      layout: ONE_CONTINUOUS_SEASON,
    });
    expect(result.ok).toBe(false);
  });

  test('an episode below the table start never resolves by extrapolation', () => {
    expect(
      translateEntryEpisodes(table(2, [3, 4, 5], 3, 15), [1], {
        layout: ONE_CONTINUOUS_SEASON,
      }).ok,
    ).toBe(false);
  });
});

// Koori no Jouheki (2026): AniList splits the 28 episodes TMDB keeps in one
// season into two entries, and ani.zip had no rows for the second one.
describe('continuePrequelTable', () => {
  const firstCour = table(1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]);

  test('a second cour continues where its prequel’s table ends', () => {
    expect(
      translateEntryEpisodes(continuePrequelTable(firstCour, 14, [3]), [3], {
        layout: [{ season: 1, episodeCount: 28 }],
      }),
    ).toEqual({ ok: true, episodes: [{ season: 1, number: 17 }] });
  });

  test('a prequel table that stops short of its last episode continues nothing', () => {
    expect(continuePrequelTable(firstCour, 24, [3])).toBeNull();
  });

  test('a sequel crossing a season boundary skips instead of projecting absolute numbering', () => {
    const prequel = table(
      2,
      Array.from({ length: 12 }, (_, i) => i + 1),
      13,
      38,
    );
    const translated = translateEntryEpisodes(continuePrequelTable(prequel, 12, [1]), [1], {
      layout: [
        { season: 1, episodeCount: 23 },
        { season: 2, episodeCount: 24 },
        { season: 3, episodeCount: 5 },
      ],
    });
    expect(translated.ok).toBe(false);
  });
});
