import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { TokenStore } from '@/lib/providers/token-store';
import type { NormalizedMediaItem } from '@/types/media';
import type { AniListDeps } from './deps';
import {
  deleteAniListEntry,
  logToAniList,
  planOnAniList,
  setAniListCompletedAt,
  setAniListTrackingStatus,
} from './writes';

const TOKENS: TokenStore = {
  get: () => ({ accessToken: 'tok' }),
  set: () => {},
  clear: () => {},
};

interface EntryFixture {
  /** The MediaList entry id — what an un-watchlist deletes by (plan 0031 R36). */
  id?: number;
  status: string | null;
  progress: number;
  progressVolumes?: number;
  repeat: number;
  /**
   * The four fields the removal guard also has to see (R36.2) — omitted by every
   * add/log fixture, since AniList reports them as null and `getEntryState`
   * normalizes that to "bare".
   */
  score?: number | null;
  notes?: string | null;
  startedAt?: {
    year: number | null;
    month: number | null;
    day: number | null;
  } | null;
  customLists?: unknown;
}

function capturingDeps(
  captured: { variables: unknown },
  state: {
    entry: EntryFixture | null;
    episodes: number | null;
    /** Extra `Media` fields, e.g. a manga's `type` and `chapters`. */
    media?: Record<string, unknown>;
  },
): AniListDeps {
  return {
    tokens: TOKENS,
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        variables: unknown;
      };
      if (body.query.includes('SaveMediaListEntry')) {
        captured.variables = body.variables;
        return Response.json({ data: { SaveMediaListEntry: { id: 1 } } });
      }
      return Response.json({
        data: {
          Media: {
            episodes: state.episodes,
            ...state.media,
            mediaListEntry: state.entry,
          },
        },
      });
    },
  };
}

const FILM: NormalizedMediaItem = {
  id: 'anilist-199',
  title: 'Spirited Away',
  coverImage: '',
  type: 'ANIME',
  isFilm: true,
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-07-14T00:00:00Z',
  externalIds: { anilist: 199 },
};

const BOOK: NormalizedMediaItem = {
  id: 'hardcover-61',
  title: 'NISEMONOGATARI, Part 1: Fake Tale (Light Novel)',
  coverImage: '',
  type: 'BOOK',
  currentProgress: 0,
  progressUnit: 'page',
  lastUpdated: '2026-11-18T00:00:00Z',
  externalIds: { hardcover: 61, anilist: 143703 },
};

async function rereadVolume(entry: EntryFixture, number: number) {
  const captured = { variables: null as unknown };
  await Effect.runPromise(
    logToAniList(
      capturingDeps(captured, {
        entry,
        episodes: null,
        media: { type: 'MANGA', volumes: 2 },
      }),
      { ...BOOK },
      { volume: { number, finished: true }, rewatch: true },
    ),
  );
  return captured.variables;
}

const SERIES: NormalizedMediaItem = {
  id: 'anilist-104578',
  title: 'Attack on Titan Final Season',
  coverImage: '',
  type: 'ANIME',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '2026-07-14T00:00:00Z',
  externalIds: { anilist: 104578 },
};

async function logVariables(
  state: Parameters<typeof capturingDeps>[1],
  item: NormalizedMediaItem,
  options?: Parameters<typeof logToAniList>[2],
) {
  const captured = { variables: null as unknown };
  await Effect.runPromise(logToAniList(capturingDeps(captured, state), item, options));
  return captured.variables;
}

describe('logToAniList', () => {
  test('films and series move through CURRENT, COMPLETED and REPEATING', async () => {
    const MANGA = {
      ...SERIES,
      id: 'anilist-100',
      type: 'MANGA' as const,
      progressUnit: 'chapter' as const,
      externalIds: { anilist: 100 },
    };
    const cases: {
      state: Parameters<typeof capturingDeps>[1];
      item: NormalizedMediaItem;
      options?: Parameters<typeof logToAniList>[2];
      expected: unknown;
    }[] = [
      {
        state: { entry: null, episodes: 1 },
        item: FILM,
        expected: { mediaId: 199, status: 'COMPLETED' },
      },
      {
        state: { entry: null, episodes: 1 },
        item: FILM,
        options: { completedOn: '2026-11-02' },
        expected: {
          mediaId: 199,
          status: 'COMPLETED',
          completedAt: { year: 2026, month: 11, day: 2 },
        },
      },
      {
        state: {
          entry: { status: 'COMPLETED', progress: 1, repeat: 2 },
          episodes: 1,
        },
        item: FILM,
        options: { rewatch: true },
        expected: { mediaId: 199, status: 'COMPLETED', repeat: 3 },
      },
      {
        state: {
          entry: { status: 'CURRENT', progress: 4, repeat: 0 },
          episodes: 16,
        },
        item: SERIES,
        options: { progress: 5 },
        expected: { mediaId: 104578, status: 'CURRENT', progress: 5 },
      },
      {
        state: {
          entry: { status: 'CURRENT', progress: 15, repeat: 0 },
          episodes: 16,
        },
        item: SERIES,
        options: { progress: 16 },
        expected: { mediaId: 104578, status: 'COMPLETED', progress: 16 },
      },
      {
        state: {
          entry: { status: 'COMPLETED', progress: 16, repeat: 0 },
          episodes: 16,
        },
        item: SERIES,
        options: { progress: 1, rewatch: true },
        expected: { mediaId: 104578, status: 'REPEATING', progress: 1 },
      },
      {
        state: {
          entry: { status: 'REPEATING', progress: 1, repeat: 0 },
          episodes: 16,
        },
        item: SERIES,
        options: { progress: 2 },
        expected: { mediaId: 104578, status: 'REPEATING', progress: 2 },
      },
      {
        state: {
          entry: { status: 'CURRENT', progress: 58, repeat: 0 },
          episodes: null,
          media: { type: 'MANGA', chapters: 59 },
        },
        item: MANGA,
        options: { progress: 59 },
        expected: { mediaId: 100, status: 'COMPLETED', progress: 59 },
      },
    ];
    for (const { state, item, options, expected } of cases) {
      expect(await logVariables(state, item, options)).toEqual(expected);
    }
  });

  test('a bridged book logs volumes: the last completes, a reread repeats, a page log never regresses', async () => {
    expect(
      await logVariables(
        {
          entry: { status: 'CURRENT', progress: 12, repeat: 0 },
          episodes: null,
          media: { type: 'MANGA', chapters: 35, volumes: 2 },
        },
        { ...BOOK },
        { volume: { number: 2, finished: true } },
      ),
    ).toEqual({ mediaId: 143703, status: 'COMPLETED', progressVolumes: 2 });

    expect(
      await rereadVolume({ status: 'COMPLETED', progress: 35, progressVolumes: 2, repeat: 0 }, 1),
    ).toEqual({ mediaId: 143703, status: 'REPEATING', progressVolumes: 1 });
    expect(
      await rereadVolume({ status: 'REPEATING', progress: 35, progressVolumes: 1, repeat: 0 }, 2),
    ).toEqual({
      mediaId: 143703,
      status: 'COMPLETED',
      progressVolumes: 2,
      repeat: 1,
    });
    expect(
      await rereadVolume({ status: 'CURRENT', progress: 12, progressVolumes: 3, repeat: 0 }, 1),
    ).toEqual({ mediaId: 143703, status: 'CURRENT', progressVolumes: 3 });
    expect(
      await rereadVolume({ status: 'COMPLETED', progress: 35, progressVolumes: 2, repeat: 1 }, 2),
    ).toEqual({
      mediaId: 143703,
      status: 'COMPLETED',
      progressVolumes: 2,
      repeat: 2,
    });

    expect(
      await logVariables(
        { entry: null, episodes: null, media: { type: 'MANGA', volumes: 2 } },
        { ...BOOK },
        { volume: { number: 1, finished: false } },
      ),
    ).toEqual({ mediaId: 143703, status: 'CURRENT' });
    expect(
      await logVariables(
        {
          entry: { status: 'COMPLETED', progress: 35, repeat: 0 },
          episodes: null,
          media: { type: 'MANGA', volumes: 2 },
        },
        { ...BOOK },
        { volume: { number: 1, finished: false } },
      ),
    ).toBeNull();
  });

  test('a series log without progress or an item without an anilist id fails loudly', async () => {
    const captured = { variables: null as unknown };
    const noProgress = await Effect.runPromise(
      Effect.result(logToAniList(capturingDeps(captured, { entry: null, episodes: 16 }), SERIES)),
    );
    expect(noProgress._tag).toBe('Failure');
    const noId = await Effect.runPromise(
      Effect.result(
        logToAniList(capturingDeps(captured, { entry: null, episodes: 1 }), {
          ...FILM,
          externalIds: {},
        }),
      ),
    );
    expect(noId._tag).toBe('Failure');
  });
});

interface WatchlistCalls {
  entryReads: number;
  mutations: unknown[];
}

function watchlistDeps(
  record: WatchlistCalls,
  state: {
    /**
     * A function rather than a value where a test needs the *second* read to
     * answer differently from the first — the only way to prove the guard is a
     * fresh request and not a remembered snapshot (R36.1).
     */
    entry: EntryFixture | null | (() => EntryFixture | null);
    episodes?: number | null;
    deleted?: boolean;
  },
  failure?: 'network',
): AniListDeps {
  return {
    tokens: TOKENS,
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        query: string;
        variables: unknown;
      };
      if (body.query.includes('SaveMediaListEntry')) {
        record.mutations.push(body.variables);
        return Response.json({ data: { SaveMediaListEntry: { id: 1 } } });
      }
      if (body.query.includes('DeleteMediaListEntry')) {
        record.mutations.push(body.variables);
        return Response.json({
          data: { DeleteMediaListEntry: { deleted: state.deleted ?? true } },
        });
      }
      record.entryReads += 1;
      if (failure === 'network') throw new Error('socket hang up');
      return Response.json({
        data: {
          Media: {
            episodes: state.episodes ?? null,
            mediaListEntry: typeof state.entry === 'function' ? state.entry() : state.entry,
          },
        },
      });
    },
  };
}

function calls(): WatchlistCalls {
  return { entryReads: 0, mutations: [] };
}

describe('planOnAniList — the exclusive-status guard (KTD-2)', () => {
  test('writes PLANNING only when there is no entry, and skips any existing entry', async () => {
    const fresh = calls();
    expect(
      await Effect.runPromise(planOnAniList(watchlistDeps(fresh, { entry: null }), SERIES)),
    ).toEqual({ status: 'ok' });
    expect(fresh.mutations).toEqual([{ mediaId: 104578, status: 'PLANNING' }]);

    const skips: { entry: EntryFixture; episodes?: number; reason: string }[] = [
      {
        entry: { status: 'PLANNING', progress: 0, repeat: 0 },
        reason: 'already on your AniList planning list',
      },
      {
        entry: { status: 'CURRENT', progress: 5, repeat: 0 },
        episodes: 24,
        reason: 'AniList already tracks this as CURRENT',
      },
      {
        entry: { status: null, progress: 0, repeat: 0 },
        reason: 'AniList already tracks this',
      },
    ];
    for (const { entry, episodes, reason } of skips) {
      const seen = calls();
      expect(
        await Effect.runPromise(planOnAniList(watchlistDeps(seen, { entry, episodes }), SERIES)),
      ).toEqual({ status: 'skipped', reason });
      expect(seen.mutations).toEqual([]);
    }
  });

  test('a failed guard read or a missing anilist id never falls through to the write', async () => {
    const seen = calls();
    const result = await Effect.runPromise(
      Effect.result(planOnAniList(watchlistDeps(seen, { entry: null }, 'network'), SERIES)),
    );
    if (result._tag !== 'Failure') throw new Error('expected a failure');
    expect(result.failure.message).toContain('could not check your AniList entry');
    expect(seen.mutations).toEqual([]);
    expect(seen.entryReads).toBeGreaterThan(0);

    const noId = calls();
    const missing = await Effect.runPromise(
      Effect.result(
        planOnAniList(watchlistDeps(noId, { entry: null }), {
          ...SERIES,
          externalIds: {},
        }),
      ),
    );
    expect(missing._tag).toBe('Failure');
    expect(noId.entryReads).toBe(0);
    expect(noId.mutations).toEqual([]);
  });
});

describe('deleteAniListEntry — only a bare PLANNING entry is deletable (R36)', () => {
  test('a bare PLANNING entry is deleted by the id the guard read returned', async () => {
    const seen = calls();
    const result = await Effect.runPromise(
      deleteAniListEntry(
        watchlistDeps(seen, {
          entry: { id: 88_214, status: 'PLANNING', progress: 0, repeat: 0 },
        }),
        { mediaId: 104578 },
      ),
    );
    expect(result).toEqual({ status: 'ok' });
    expect(seen.mutations).toEqual([{ id: 88_214 }]);
    expect(seen.entryReads).toBe(1);

    const blank = calls();
    expect(
      await Effect.runPromise(
        deleteAniListEntry(
          watchlistDeps(blank, {
            entry: {
              id: 88_216,
              status: 'PLANNING',
              progress: 0,
              repeat: 0,
              score: 0,
              notes: '   ',
              startedAt: { year: null, month: null, day: null },
              customLists: { Rewatching: false },
            },
          }),
          { mediaId: 104578 },
        ),
      ),
    ).toEqual({ status: 'ok' });
    expect(blank.mutations).toEqual([{ id: 88_216 }]);
  });

  test('anything else is a reasoned skip with no mutation', async () => {
    const refusals: { entry: EntryFixture | null; reason: string }[] = [
      { entry: null, reason: 'wasn’t on your AniList list' },
      {
        entry: { status: 'PLANNING', progress: 0, repeat: 0 },
        reason: 'your AniList entry has no id to remove by',
      },
      {
        entry: { id: 1, status: 'CURRENT', progress: 5, repeat: 0 },
        reason: 'removing would delete your whole AniList entry, which is CURRENT',
      },
      {
        entry: { id: 1, status: null, progress: 0, repeat: 0 },
        reason: 'removing would delete your whole AniList entry, which is not a planning entry',
      },
      {
        entry: { id: 1, status: 'PLANNING', progress: 2, repeat: 0 },
        reason: 'removing would delete your whole AniList entry, which has recorded progress',
      },
      {
        entry: { id: 1, status: 'PLANNING', progress: 0, repeat: 1 },
        reason: 'removing would delete your whole AniList entry, which records a rewatch',
      },
      {
        entry: {
          id: 1,
          status: 'PLANNING',
          progress: 0,
          repeat: 0,
          score: 8.5,
        },
        reason: 'removing would delete your whole AniList entry, which carries a score',
      },
      {
        entry: {
          id: 1,
          status: 'PLANNING',
          progress: 0,
          repeat: 0,
          notes: 'lent by a friend',
        },
        reason: 'removing would delete your whole AniList entry, which carries notes',
      },
      {
        entry: {
          id: 1,
          status: 'PLANNING',
          progress: 0,
          repeat: 0,
          startedAt: { year: 2026, month: null, day: null },
        },
        reason: 'removing would delete your whole AniList entry, which has a start date',
      },
      {
        entry: {
          id: 1,
          status: 'PLANNING',
          progress: 0,
          repeat: 0,
          customLists: { 'Winter 2026': true },
        },
        reason: 'removing would delete your whole AniList entry, which is on a custom list',
      },
    ];

    for (const refusal of refusals) {
      const seen = calls();
      const result = await Effect.runPromise(
        deleteAniListEntry(watchlistDeps(seen, { entry: refusal.entry }), {
          mediaId: 104578,
        }),
      );
      expect(result).toEqual({ status: 'skipped', reason: refusal.reason });
      expect(seen.mutations).toEqual([]);
    }

    const explicit = calls();
    expect(
      await Effect.runPromise(
        deleteAniListEntry(
          watchlistDeps(explicit, {
            entry: { id: 88_214, status: 'COMPLETED', progress: 24, repeat: 0 },
          }),
          { mediaId: 104578, allowDestructive: false },
        ),
      ),
    ).toEqual({
      status: 'skipped',
      reason: 'removing would delete your whole AniList entry, which is COMPLETED',
    });
    expect(explicit.mutations).toEqual([]);
  });

  test('a failed guard read issues no mutation, and deleted: false is an error', async () => {
    for (const allowDestructive of [false, true]) {
      const seen = calls();
      const result = await Effect.runPromise(
        Effect.result(
          deleteAniListEntry(
            watchlistDeps(
              seen,
              {
                entry: {
                  id: 88_214,
                  status: allowDestructive ? 'CURRENT' : 'PLANNING',
                  progress: 0,
                  repeat: 0,
                },
              },
              'network',
            ),
            { mediaId: 104578, allowDestructive },
          ),
        ),
      );
      if (result._tag !== 'Failure') throw new Error('expected a failure');
      expect(result.failure.message).toContain('could not check your AniList entry');
      expect(seen.mutations).toEqual([]);
      expect(seen.entryReads).toBeGreaterThan(0);
    }

    const result = await Effect.runPromise(
      Effect.result(
        deleteAniListEntry(
          watchlistDeps(calls(), {
            entry: { id: 88_214, status: 'PLANNING', progress: 0, repeat: 0 },
            deleted: false,
          }),
          { mediaId: 104578 },
        ),
      ),
    );
    expect(result._tag).toBe('Failure');
  });

  test('a stale PLANNING snapshot never authorizes a delete — every call re-reads', async () => {
    // The 10:05 scenario from R36.1: the surface's cached snapshot says
    // PLANNING/0 with entry id 700, but the user started the show on anilist.co
    // since. The guard must issue its own request each time and honour *that*
    // answer, so the second removal refuses rather than destroying the progress.
    const seen = calls();
    const entries: (EntryFixture | null)[] = [
      { id: 700, status: 'PLANNING', progress: 0, repeat: 0 },
      { id: 700, status: 'CURRENT', progress: 3, repeat: 0 },
    ];
    let read = 0;
    const deps = watchlistDeps(seen, {
      entry: () => entries[Math.min(read++, entries.length - 1)] ?? null,
    });

    const first = await Effect.runPromise(deleteAniListEntry(deps, { mediaId: 104578 }));
    const second = await Effect.runPromise(deleteAniListEntry(deps, { mediaId: 104578 }));

    expect(first).toEqual({ status: 'ok' });
    expect(second).toEqual({
      status: 'skipped',
      reason: 'removing would delete your whole AniList entry, which is CURRENT',
    });
    expect(seen.entryReads).toBe(2);
    expect(seen.mutations).toEqual([{ id: 700 }]);
  });

  test('allowDestructive deletes a CURRENT entry by the fresh read id, still not one without an id', async () => {
    const seen = calls();
    const result = await Effect.runPromise(
      deleteAniListEntry(
        watchlistDeps(seen, {
          entry: {
            id: 88_214,
            status: 'CURRENT',
            progress: 7,
            repeat: 1,
            score: 82,
            notes: 'best girl',
          },
        }),
        { mediaId: 104578, allowDestructive: true },
      ),
    );
    expect(result).toEqual({ status: 'ok' });
    expect(seen.mutations).toEqual([{ id: 88_214 }]);
    expect(seen.entryReads).toBe(1);

    const noId = calls();
    expect(
      await Effect.runPromise(
        deleteAniListEntry(
          watchlistDeps(noId, {
            entry: { status: 'CURRENT', progress: 7, repeat: 0 },
          }),
          { mediaId: 104578, allowDestructive: true },
        ),
      ),
    ).toEqual({
      status: 'skipped',
      reason: 'your AniList entry has no id to remove by',
    });
    expect(noId.mutations).toEqual([]);
  });
});

describe('setAniListTrackingStatus', () => {
  test('a watched entry sends only the status, and a rewatch is a skip', async () => {
    const current = calls();
    const repeating = calls();
    await Effect.runPromise(
      setAniListTrackingStatus(
        watchlistDeps(current, {
          entry: { status: 'CURRENT', progress: 5, repeat: 1 },
          episodes: 24,
        }),
        SERIES,
        'paused',
      ),
    );
    const skipped = await Effect.runPromise(
      setAniListTrackingStatus(
        watchlistDeps(repeating, {
          entry: { status: 'REPEATING', progress: 3, repeat: 1 },
          episodes: 24,
        }),
        SERIES,
        'dropped',
      ),
    );
    expect(current.mutations).toEqual([{ mediaId: 104578, status: 'PAUSED' }]);
    expect(skipped).toEqual({
      status: 'skipped',
      reason: 'AniList tracks this as a rewatch',
    });
    expect(repeating.mutations).toEqual([]);
  });
});

describe('setAniListCompletedAt', () => {
  test('updates the list entry by its id, and a film off the list sends nothing', async () => {
    const onList: { variables: unknown } = { variables: null };
    await Effect.runPromise(
      setAniListCompletedAt(
        capturingDeps(onList, {
          entry: { id: 77, status: 'COMPLETED', progress: 1, repeat: 0 },
          episodes: 1,
        }),
        199,
        '2026-11-20',
      ),
    );
    expect(onList.variables).toEqual({
      id: 77,
      completedAt: { year: 2026, month: 11, day: 20 },
    });

    const offList: { variables: unknown } = { variables: null };
    const exit = await Effect.runPromiseExit(
      setAniListCompletedAt(
        capturingDeps(offList, { entry: null, episodes: 1 }),
        199,
        '2026-11-20',
      ),
    );
    expect(exit._tag).toBe('Failure');
    expect(offList.variables).toBeNull();
  });
});
