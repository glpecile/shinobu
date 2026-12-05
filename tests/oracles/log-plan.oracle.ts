/**
 * This oracle owns the plan that `planLogWrite` makes for one log: which
 * trackers it skips, which it writes, and whether the log is a rewatch. It is
 * checked on the plan, and on the write set that `fanOutLog` sends from it. It
 * owns `src/features/log-media/use-log-media.ts#planLogWrite` and
 * `src/features/log-media/reconcile.ts#reconcileLogTargets`.
 *
 * ```ts
 * // trakt has the film, anilist says nothing (its read failed)
 * planLogWrite(qc, { item: animeFilm }, ['trakt', 'anilist'])
 * // → rewatch to both: the failed read has no say, and the log is still sent to it
 * planLogWrite(qc, { item: animeFilm }, ['trakt', 'anilist']) // trakt lacks it, anilist has it
 * // → anilist skipped, trakt logs a first watch
 * planLogWrite(qc, { item, retryOf: { rewatch: false, unanswered: ['letterboxd'] } }, connected)
 * // → letterboxd is not re-sent: its read cannot prove the first send missed
 * planLogWrite(qc, { item, retryOf, replay: 'r1' }, connected)
 * // → a target whose read failed is in `unread` and is not written
 * ```
 *
 * Why does a tracker that is down change nothing for the others? On a first
 * log, each tracker answers "has this watch" with yes, no, or nothing. A read
 * that fails must answer nothing, not "no": a "no" makes the log a first
 * watch, so a timeout on one tracker would skip every tracker that has the
 * watch and lose the rewatch. An unreadable tracker is written but has no say
 * in first watch vs. rewatch (`planLogWrite`).
 *
 * The mechanism has three parts. The answer is what a tracker's read returns
 * for this item: yes or no where the read applies, "no" where it has nothing
 * to ask (Letterboxd for an episode, Hardcover without a book id), and
 * nothing for a tracker that has no read (Simkl, AniList for a book) or whose
 * read failed. The round is a first log, a retry, or a replay. The write set
 * is the trackers that a recording adapter is called for.
 *
 * A1. For every first log (no `retryOf`, no `replay`), a tracker whose
 * watch-state read fails has no say in first watch vs. rewatch, and it is
 * still written. Authority: `planLogWrite` comment "A provider that can't
 * report its state (null) is written but has no say in catch-up vs.
 * rewatch", and commit f935919b (#369) "keep unreadable providers out of the
 * rewatch decision".
 * A2. For every first log in which every read answers or has no read, and at
 * least one tracker answers: if any answering tracker lacks the watch, those
 * log and the answering trackers that have it skip; if none lacks it, every
 * target rewatches. Authority: `reconcile.ts#reconcileLogTargets` and
 * `reconcile.test.ts`. Failed reads belong to A1.
 * A3. For every retry (`retryOf`, no `replay`), the round's rewatch decision
 * is kept. A first-watch retry skips a target whose fresh read shows the
 * watch. It sends an unanswered target again only where its read proves
 * absence (`logReadProvesAbsence`: Trakt, AniList, Serializd). It sends a
 * target whose read says nothing only if the target is in `retryOf.unsent`.
 * Authority: `planLogWrite` comments "A retry keeps its round's rewatch
 * decision" and "An unanswered write may have landed", and `routing.ts:379`.
 * A4. For every replay (`replay` set), a target whose read fails with a
 * transient error is in `unread` and is not written. Authority: the replay
 * comments in `planLogWrite`; `use-log-media.test.ts` "a replay waits..." cases.
 * A5. For every log, each target ends with exactly one entry across
 * `skipped` and the write outcomes, and the targets are the connected
 * trackers that the item routes to. Authority: README "Log once" ("Each
 * tracker reports its own result"), the `ProviderWriteReport` doc in
 * `fan-out.ts`.
 *
 * The model reads the registry facts (which tracker supports which type, who
 * carries a book) and the worlds the driver builds. It never calls
 * `routing.ts`. The driver stubs `fetch` to throw, replaces every transport
 * and read module with a fake, and writes only through recording fake
 * adapters. It observes one `plan` value per history.
 *
 * Limits. Simkl has no watch-state read, so it always answers nothing. Decision
 * by Gian (GitHub glpecile), 2026-12-05: a rewatch retry sends an unanswered
 * target again, and this is not a priority. Decision by Gian (GitHub
 * glpecile), 2026-12-05: a 5xx with a status is a service-side error, so the
 * write did not land; the oracle fails reads only with a status-less network
 * error. Mapping skips (a later season with no mapped cour) and multi-episode
 * Serializd batches are not generated. Real adapters are never called.
 */
import * as Effect from 'effect/Effect';
import * as fc from 'fast-check';
import { QueryClient } from '@tanstack/react-query';
import { differs, oracleProperty, pass, violation } from '@tanstack/oracles';
import type { Observation } from '@tanstack/oracles';
import { vi } from 'vitest';

const nothing = () => Promise.resolve(null);
// The AniList entry a read returns. A list that has the watch is completed, repeating, or caught up
// to the highest episode; one that lacks it has no entry, a planned one, or one behind that episode.
const anilistEntry = () => {
  const { has, shape, anilistMax } = world;
  if (has.anilist) {
    return [
      { status: 'COMPLETED', progress: world.episodic ? 0 : 12 },
      { status: 'REPEATING', progress: anilistMax },
      world.episodic
        ? { status: 'CURRENT', progress: anilistMax }
        : { status: 'COMPLETED', progress: anilistMax },
    ][shape % 3];
  }
  return [
    null,
    { status: 'PLANNING', progress: 0 },
    { status: 'CURRENT', progress: anilistMax - 1 },
  ][shape % 3];
};
const { fetchCalls, world, store } = vi.hoisted(() => {
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    calls.push(String(input));
    throw new Error('oracle: network blocked');
  }) as unknown as typeof fetch;
  return {
    fetchCalls: calls,
    world: {
      has: {} as Record<string, boolean>,
      fail: new Set<string>(),
      keys: [] as string[],
      shape: 0,
      anilistMax: 1,
      episodic: false,
      traktId: 0 as number | undefined,
      mediaId: 0 as number | undefined,
    },
    store: new Map<string, string>(),
  };
});

vi.mock('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => store.get(key),
    set: (key: string, value: string) => store.set(key, value),
    remove: (key: string) => store.delete(key),
    getAllKeys: () => [...store.keys()],
    addOnValueChangedListener: () => ({ remove() {} }),
  }),
}));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios },
}));
vi.mock('@/lib/http/client', () => ({
  httpFetch: async () => {
    fetchCalls.push('http-transport');
    throw new Error('oracle: network blocked');
  },
}));
vi.mock('@/lib/providers/serializd/transport', () => ({
  serializdBaseUrl: 'https://api.test',
  serializdFetch: async (input: unknown) => {
    if (world.fail.has('serializd')) throw new TypeError('Network request failed');
    if (!String(input).includes('/diary')) return new Response('', { status: 404 });
    const reviews = world.has.serializd
      ? [
          {
            showId: 20,
            episodeNumber: 1,
            seasonName: 'Season 1',
            dateAdded: '2999-01-01T00:00:02Z',
            backdate: '2999-01-01T00:00:01Z',
          },
        ]
      : [];
    return Response.json({ reviews, totalPages: 1 });
  },
}));
vi.mock('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));
vi.mock('@/lib/providers/trakt/reads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/providers/trakt/reads')>();
  const { ProviderNetworkError } = await import('@/lib/providers/errors');
  const down = () => Effect.fail(new ProviderNetworkError({ provider: 'trakt', cause: 'down' }));
  return {
    ...actual,
    getWatchedMovies: (deps: unknown) =>
      deps == null
        ? Effect.die('oracle: a Trakt read got no deps')
        : world.fail.has('trakt')
        ? down()
        : Effect.succeed(
            world.has.trakt ? [{ externalIds: { trakt: 1, tmdb: 2, imdb: 'tt1' } }] : [],
          ),
    getShowWatchedProgress: (deps: unknown, params: { traktId?: number }) =>
      deps == null || params?.traktId !== world.traktId
        ? Effect.die('oracle: a Trakt progress read got no deps or the wrong show')
        : world.fail.has('trakt')
        ? down()
        : Effect.succeed({ watchedKeys: new Set(world.has.trakt ? world.keys : []) }),
  };
});
vi.mock('@/lib/providers/anilist/reads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/providers/anilist/reads')>();
  const { ProviderNetworkError } = await import('@/lib/providers/errors');
  return {
    ...actual,
    getEntryState: (deps: unknown, params: { mediaId?: number }) =>
      deps == null || params?.mediaId !== world.mediaId
        ? Effect.die('oracle: an AniList read got no deps or the wrong media')
        : world.fail.has('anilist')
        ? Effect.fail(new ProviderNetworkError({ provider: 'anilist', cause: 'down' }))
        : Effect.succeed({
            total: 12,
            volumes: null,
            entry: anilistEntry(),
          }),
  };
});
vi.mock('@/lib/providers/hardcover/reads', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/providers/hardcover/reads')>();
  const { ProviderNetworkError } = await import('@/lib/providers/errors');
  return {
    ...actual,
    getBookEntry: () =>
      world.fail.has('hardcover')
        ? Effect.fail(new ProviderNetworkError({ provider: 'hardcover', cause: 'down' }))
        : Effect.succeed(
            world.has.hardcover ? { id: 1, statusId: 3, openRead: null, finishedOn: [] } : null,
          ),
  };
});
vi.mock('@/lib/providers/letterboxd/watched', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/providers/letterboxd/watched')>();
  const { ProviderNetworkError } = await import('@/lib/providers/errors');
  return {
    ...actual,
    getLetterboxdFilmWatch: (_deps: unknown, item: object) =>
      world.fail.has('letterboxd')
        ? Effect.fail(new ProviderNetworkError({ provider: 'letterboxd', cause: 'down' }))
        : Effect.succeed(world.has.letterboxd ? { ...item, currentProgress: 1 } : null),
    resolveFilmSlug: () => Effect.succeed('film'),
  };
});
vi.mock('@/state/queries/mapping', () => {
  const seasonOne = new Map(
    Array.from({ length: 12 }, (_, i) => [i + 1, { season: 1, number: i + 1, absolute: i + 1 }]),
  );
  return {
    cachedAniZipIds: nothing,
    cachedAniListFilmId: nothing,
    cachedAniListIdByTitle: nothing,
    cachedTraktLookup: nothing,
    cachedTraktTextSearch: nothing,
    cachedTmdbMovieIdByTitle: nothing,
    cachedAniZipEpisodeMap: () => Promise.resolve(seasonOne),
    cachedSeasonLayout: () => Promise.resolve([{ season: 1, episodeCount: 12 }]),
    cachedAniListPrequel: () => Promise.resolve('none'),
    cachedSimklAnimeIds: nothing,
    cachedTmdbAnimeMatch: nothing,
    cachedAniListLaterCours: () => Promise.resolve([]),
    cachedTmdbTvIdByTvdb: nothing,
  };
});

const { planLogWrite, withMappingSkips, withUnconfirmed, withUnread } =
  await import('@/features/log-media/use-log-media');
const { fanOutLog } = await import('@/features/log-media/fan-out');
const { setProviderSession } = await import('@/state/session/tokens');
setProviderSession('serializd', { accessToken: 'tok', username: 'glp' });
setProviderSession('letterboxd', { accessToken: '', username: 'glptest' });

type P = 'trakt' | 'anilist' | 'simkl' | 'serializd' | 'letterboxd' | 'hardcover';
const PROVIDERS: readonly P[] = [
  'trakt',
  'anilist',
  'simkl',
  'serializd',
  'letterboxd',
  'hardcover',
];

// Registry facts, written from the README's tracker table, not from routing.ts.
const SUPPORTS: Record<P, readonly string[]> = {
  trakt: ['TV', 'MOVIE'],
  anilist: ['ANIME', 'MANGA'],
  simkl: ['TV', 'MOVIE', 'ANIME'],
  serializd: ['TV'],
  letterboxd: ['MOVIE'],
  hardcover: ['BOOK'],
};
// Only these trackers' reads can prove that a write did not land.
const PROVES_ABSENCE: readonly P[] = ['trakt', 'anilist', 'serializd'];

const base = { coverImage: '', currentProgress: 0, progressUnit: 'episode', lastUpdated: '' } as const;
type ItemName =
  | 'movie'
  | 'movieTraktOnly'
  | 'movieTmdbOnly'
  | 'movieImdbOnly'
  | 'movieOther'
  | 'tv'
  | 'tvSingle'
  | 'tvEmptyBatch'
  | 'tvNoTrakt'
  | 'tvNoTmdb'
  | 'animeFilm'
  | 'animeSeries'
  | 'animeOnly'
  | 'animeNoAnilist'
  | 'manga'
  | 'bookVolume';
type Item = Parameters<typeof planLogWrite>[1]['item'];
interface ItemCase {
  item: Item;
  intent: {
    episodes?: { season: number; number: number }[];
    episode?: { season: number; number: number };
    entryEpisodes?: number[];
  };
}
const ITEMS: Record<ItemName, ItemCase> = {
  movie: {
    item: {
      ...base,
      id: 'm',
      title: 'Movie',
      type: 'MOVIE',
      externalIds: { trakt: 1, tmdb: 2, letterboxd: 'film' },
    },
    intent: {},
  },
  movieTraktOnly: {
    item: { ...base, id: 'm1', title: 'Movie', type: 'MOVIE', externalIds: { trakt: 1 } },
    intent: {},
  },
  movieTmdbOnly: {
    item: { ...base, id: 'm2', title: 'Movie', type: 'MOVIE', externalIds: { tmdb: 2 } },
    intent: {},
  },
  movieImdbOnly: {
    item: { ...base, id: 'm3', title: 'Movie', type: 'MOVIE', externalIds: { imdb: 'tt1' } },
    intent: {},
  },
  movieOther: {
    item: {
      ...base,
      id: 'm4',
      title: 'Movie',
      type: 'MOVIE',
      externalIds: { trakt: 7, tmdb: 8, imdb: 'tt9' },
    },
    intent: {},
  },
  tvSingle: {
    item: { ...base, id: 't3', title: 'Show', type: 'TV', externalIds: { trakt: 10, tmdb: 20 } },
    intent: { episode: { season: 1, number: 1 } },
  },
  tvEmptyBatch: {
    item: { ...base, id: 't4', title: 'Show', type: 'TV', externalIds: { trakt: 10, tmdb: 20 } },
    intent: { episodes: [], episode: { season: 1, number: 1 } },
  },
  tvNoTrakt: {
    item: { ...base, id: 't1', title: 'Show', type: 'TV', externalIds: { tmdb: 20 } },
    intent: { episodes: [{ season: 1, number: 1 }] },
  },
  tvNoTmdb: {
    item: { ...base, id: 't2', title: 'Show', type: 'TV', externalIds: { trakt: 10 } },
    intent: { episodes: [{ season: 1, number: 1 }] },
  },
  animeOnly: {
    item: { ...base, id: 'ao', title: 'AnimeO', type: 'ANIME', externalIds: { anilist: 32 } },
    intent: { entryEpisodes: [1, 2] },
  },
  animeNoAnilist: {
    item: { ...base, id: 'an', title: 'AnimeN', type: 'ANIME', externalIds: { trakt: 10, tmdb: 20 } },
    intent: { episodes: [{ season: 1, number: 1 }] },
  },
  tv: {
    item: { ...base, id: 't', title: 'Show', type: 'TV', externalIds: { trakt: 10, tmdb: 20 } },
    intent: { episodes: [{ season: 1, number: 1 }] },
  },
  animeFilm: {
    item: {
      ...base,
      id: 'af',
      title: 'AnimeFilm',
      type: 'ANIME',
      isFilm: true,
      externalIds: { anilist: 31, trakt: 1, tmdb: 2 },
    },
    intent: {},
  },
  animeSeries: {
    item: {
      ...base,
      id: 'a',
      title: 'AnimeS',
      type: 'ANIME',
      externalIds: { anilist: 30, trakt: 10, tmdb: 20, tvdb: 5 },
    },
    intent: { entryEpisodes: [1] },
  },
  manga: {
    item: {
      ...base,
      id: 'mg',
      title: 'Manga',
      type: 'MANGA',
      progressUnit: 'chapter' as const,
      externalIds: { anilist: 40 },
    },
    intent: {},
  },
  bookVolume: {
    item: {
      ...base,
      id: 'bv',
      title: 'BookVol',
      type: 'BOOK',
      anilistVolume: 3,
      externalIds: { hardcover: 50, anilist: 41 },
    },
    intent: {},
  },
};
const ITEM_NAMES = Object.keys(ITEMS) as ItemName[];

type Kind = 'first' | 'retry' | 'replay';
type Role = 'out' | 'unsent' | 'unanswered' | 'plain';
type Failures = 'none' | 'some' | 'free';

interface History {
  kind: Kind;
  item: ItemName;
  platform: 'ios' | 'web';
  connected: P[];
  has: Record<P, boolean>;
  fail: Record<P, boolean>;
  pick: number;
  shape: number;
  rewatch: boolean;
  roles: Record<P, Role>;
}

interface Plan {
  kind: Kind;
  item: ItemName;
  platform: 'ios' | 'web';
  connected: P[];
  routed: P[];
  has: Record<P, boolean>;
  failed: P[];
  selected: P[];
  shape: number;
  rewatch: boolean;
  roles: Record<P, Role>;
}

const perProvider = <T>(arb: fc.Arbitrary<T>): fc.Arbitrary<Record<P, T>> =>
  fc.record({
    trakt: arb,
    anilist: arb,
    simkl: arb,
    serializd: arb,
    letterboxd: arb,
    hardcover: arb,
  });

const historyArbitrary = (kinds: readonly Kind[]): fc.Arbitrary<History> =>
  fc.record({
    kind: fc.constantFrom(...kinds),
    item: fc.constantFrom(...ITEM_NAMES),
    platform: fc.constantFrom('ios' as const, 'web' as const),
    connected: fc.shuffledSubarray([...PROVIDERS]),
    has: perProvider(fc.boolean()),
    fail: perProvider(fc.boolean()),
    pick: fc.nat(5),
    shape: fc.nat(2),
    rewatch: fc.boolean(),
    roles: perProvider(fc.constantFrom<Role>('out', 'unsent', 'unanswered', 'plain')),
  });

// ---- the model: pure, from the registry facts and the stated promises ----

const typesOf = (name: ItemName): string[] => {
  const { item } = ITEMS[name];
  const ids: Record<string, unknown> = item.externalIds;
  const film = item.isFilm === true;
  if (item.type === 'ANIME') {
    const crossIds = ids.trakt != null || ids.tmdb != null || ids.tvdb != null;
    return ['ANIME', ...(crossIds ? [film ? 'MOVIE' : 'TV'] : [])];
  }
  if (item.type === 'BOOK' && ids.anilist != null) return ['BOOK', 'MANGA'];
  return [item.type];
};

const carries = (name: ItemName, tracker: P): boolean => {
  const { item } = ITEMS[name];
  const ids: Record<string, unknown> = item.externalIds;
  if (item.type === 'BOOK') {
    if (tracker === 'hardcover') return ids.hardcover != null;
    return tracker === 'anilist' && ids.anilist != null && item.anilistVolume != null;
  }
  if (item.type === 'MANGA') return tracker === 'anilist' && ids.anilist != null;
  return true;
};

/** The connected trackers the item routes to; Letterboxd on the web is a manual link. */
const routedFor = (name: ItemName, connected: readonly P[], platform: string): P[] =>
  connected.filter(
    (tracker) =>
      SUPPORTS[tracker].some((type) => typesOf(name).includes(type)) &&
      carries(name, tracker) &&
      !(tracker === 'letterboxd' && platform === 'web'),
  );

/**
 * What a tracker's read gives. `real`: it answers yes or no, or fails.
 * `absent`: the read has nothing to ask, so it answers no. `unreadable`: no read exists.
 */
const readOf = (name: ItemName, tracker: P): 'real' | 'absent' | 'unprovable' | 'unreadable' => {
  const { item, intent } = ITEMS[name];
  const ids: Record<string, unknown> = item.externalIds;
  const batch = intent.episodes?.length ?? 0;
  const episodic = batch > 0 || intent.episode != null || intent.entryEpisodes != null;
  if (tracker === 'simkl') return 'unreadable';
  if (tracker === 'anilist' && item.type === 'BOOK') return 'unreadable';
  if (tracker === 'letterboxd' && (episodic || (ids.letterboxd == null && ids.tmdb == null)))
    return 'absent';
  if (tracker === 'serializd' && (ids.tmdb == null || !(episodic && (batch > 0 ? batch : 1) === 1)))
    return 'absent';
  if (tracker === 'hardcover' && ids.hardcover == null) return 'absent';
  if (tracker === 'anilist' && ids.anilist == null) return 'absent';
  if (tracker === 'trakt' && !readsFilm(name) && ids.trakt == null) return 'unprovable';
  return 'real';
};

// The film Trakt's read lists as watched: an item names it by any one of these ids.
const WATCHED_FILM = { trakt: 1, tmdb: 2, imdb: 'tt1' };
const namesWatchedFilm = (name: ItemName): boolean => {
  const ids: Record<string, unknown> = ITEMS[name].item.externalIds;
  return Object.entries(WATCHED_FILM).some(([key, id]) => ids[key] === id);
};
const readsFilm = (name: ItemName): boolean =>
  ITEMS[name].item.isFilm === true || ITEMS[name].item.type === 'MOVIE';

type Answer = boolean | null;
const answerOf = (plan: Plan, tracker: P): Answer => {
  const read = readOf(plan.item, tracker);
  if (read === 'unreadable') return null;
  if (read === 'absent') return false;
  // Trakt can still write an episode by its tmdb id, so a retry cannot rule the watch out.
  if (read === 'unprovable') return plan.kind === 'first' ? false : null;
  if (plan.failed.includes(tracker)) return null;
  if (tracker === 'trakt' && readsFilm(plan.item)) {
    return plan.has.trakt && namesWatchedFilm(plan.item);
  }
  return plan.has[tracker];
};

interface Expected {
  targets: P[];
  /** The first-log verdict on the trackers that answered. */
  first: { skipped: P[]; writeTargets: P[]; rewatch: boolean; answered: number };
  /** The retry verdict: the sent set, the skipped set, the kept decision. */
  retry: { skipped: P[]; sent: P[]; rewatch: boolean };
  /** The replay verdict: reads that failed and so wait. */
  replay: { unread: P[] };
}

const model = (plan: Plan): Expected => {
  const targets = plan.routed;
  const answers = targets.map((tracker) => ({ tracker, answer: answerOf(plan, tracker) }));
  const answering = answers.filter((a): a is { tracker: P; answer: boolean } => a.answer != null);
  const anyLacks = answering.some((a) => !a.answer);
  const firstSkipped = anyLacks ? answering.filter((a) => a.answer).map((a) => a.tracker) : [];
  const first = {
    skipped: firstSkipped,
    writeTargets: targets.filter((tracker) => !firstSkipped.includes(tracker)),
    rewatch: answering.length > 0 && !anyLacks,
    answered: answering.length,
  };

  const inRound = answers.filter((a) => plan.selected.includes(a.tracker));
  const retrySkipped: P[] = [];
  const retrySent: P[] = [];
  for (const { tracker, answer } of inRound) {
    if (plan.rewatch) retrySent.push(tracker);
    else if (answer === true) retrySkipped.push(tracker);
    else if (answer === false) {
      const mayHaveLanded = plan.roles[tracker] === 'unanswered';
      if (!mayHaveLanded || PROVES_ABSENCE.includes(tracker)) retrySent.push(tracker);
    } else if (plan.roles[tracker] === 'unsent') retrySent.push(tracker);
  }

  return {
    targets,
    first,
    retry: { skipped: retrySkipped, sent: retrySent, rewatch: plan.rewatch },
    replay: {
      unread: inRound
        .filter(({ tracker }) => readOf(plan.item, tracker) === 'real')
        .map((a) => a.tracker)
        .filter((tracker) => plan.failed.includes(tracker)),
    },
  };
};

/** A history becomes a plan; legality lives here, never in a filter. */
const resolver =
  (failures: Failures) =>
  (h: History): Plan => {
    const routed = routedFor(h.item, h.connected, h.platform);
    const retried = h.kind !== 'first';
    let selected = retried ? routed.filter((tracker) => h.roles[tracker] !== 'out') : [];
    if (retried && selected.length === 0) selected = routed.slice(0, 1);
    const roles = { ...h.roles };
    for (const tracker of selected) if (roles[tracker] === 'out') roles[tracker] = 'plain';
    for (const tracker of PROVIDERS) if (!selected.includes(tracker)) roles[tracker] = 'out';
    const failed: P[] =
      failures === 'none' ? [] : PROVIDERS.filter((tracker) => h.fail[tracker]);
    if (failures === 'some') {
      const readable = (retried ? selected : routed).filter(
        (tracker) => readOf(h.item, tracker) === 'real',
      );
      const forced = readable[h.pick % Math.max(readable.length, 1)];
      if (forced != null && !failed.includes(forced)) failed.push(forced);
    }
    return {
      kind: h.kind,
      item: h.item,
      platform: h.platform,
      connected: h.connected,
      routed: retried ? selected : routed,
      has: h.has,
      failed,
      selected,
      shape: h.shape,
      rewatch: h.rewatch,
      roles,
    };
  };

// ---- the driver: production's planner, fake world, recording adapters ----

interface Seen {
  targets: P[];
  skipped: P[];
  writeTargets: P[];
  rewatch: boolean;
  unconfirmed: P[];
  unread: P[];
  sent: P[];
  outcomes: P[];
}

const driver = async (
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
): Promise<void> => {
  process.env.EXPO_OS = plan.platform;
  world.has = { ...plan.has };
  world.fail = new Set(plan.failed);
  world.keys = ['1-1', '1-2', '1-3'];
  const { item, intent } = ITEMS[plan.item];
  world.shape = plan.shape;
  world.traktId = item.externalIds.trakt;
  world.mediaId = item.externalIds.anilist;
  world.episodic = intent.entryEpisodes != null;
  world.anilistMax = Math.max(
    ...(intent.entryEpisodes ?? intent.episodes?.map((episode) => episode.number) ?? [1]),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const connected = [...plan.routed];
  const firstSend = { at: 1, backdate: 1 };
  const listed = (role: Role) => plan.selected.filter((tracker) => plan.roles[tracker] === role);
  const retryFields =
    plan.kind === 'first'
      ? {}
      : {
          providers: plan.selected,
          retryOf: {
            rewatch: plan.rewatch,
            unsent: listed('unsent'),
            unanswered: listed('unanswered'),
            firstSend,
          },
          ...(plan.kind === 'replay' ? { replay: 'r1' } : {}),
        };
  // A retry or a replay reads fresh. A first log that ran before it, on a world that said the
  // opposite, must leave nothing behind that the retry's read could reuse.
  if (plan.kind !== 'first') {
    const real = { has: world.has, fail: world.fail };
    world.has = Object.fromEntries(PROVIDERS.map((tracker) => [tracker, !plan.has[tracker]]));
    world.fail = new Set();
    await planLogWrite(queryClient, { ...intent, item } as Parameters<typeof planLogWrite>[1], connected)
      .then(() => undefined)
      .catch(() => undefined);
    world.has = real.has;
    world.fail = real.fail;
  }
  try {
    const written = await planLogWrite(
      queryClient,
      { ...intent, item, ...retryFields } as Parameters<typeof planLogWrite>[1],
      connected,
    );
    const sent: P[] = [];
    const recording = Object.fromEntries(
      PROVIDERS.map((tracker) => [
        tracker,
        async () => {
          sent.push(tracker);
          return { status: 'ok' as const };
        },
      ]),
    );
    const report = await fanOutLog(
      withUnread(
        withUnconfirmed(withMappingSkips(recording, written.mappingSkips), written.unconfirmed),
        written.unread,
      ),
      written.writeTargets,
      written.variables,
    );
    const seen: Seen = {
      targets: [...written.targets] as P[],
      skipped: [...written.skipped] as P[],
      writeTargets: [...written.writeTargets] as P[],
      rewatch: written.rewatch,
      unconfirmed: [...written.unconfirmed] as P[],
      unread: [...written.unread.keys()] as P[],
      sent,
      outcomes: report.outcomes.map((outcome) => outcome.provider as P),
    };
    observe('plan', seen);
  } catch (error) {
    observe('error', String(error));
  }
  if (fetchCalls.length > 0) throw new Error(`a network call was attempted: ${fetchCalls[0]}`);
};

// ---- checks ----

const sorted = <T extends string>(list: readonly T[]): T[] => [...list].sort();
const seenOf = (observations: ReadonlyArray<Observation>): Seen | string => {
  const error = observations.find((o) => o.checkpoint === 'error');
  if (error) return String(error.value);
  return observations.find((o) => o.checkpoint === 'plan')?.value as Seen;
};

const LAW = {
  A1: 'a failed read has no say',
  A2: 'the answering trackers decide first watch vs. rewatch',
  A3: 'a retry keeps its round and re-sends only on proof',
  A4: 'a replay waits on a failed read',
  A5: 'each target ends with one entry',
} as const;

/** The first-log comparison that A1 and A2 share, under each one's own law. */
const checkFirst =
  (law: string) =>
  (_plan: Plan, observations: ReadonlyArray<Observation>, expected: Expected) => {
    const seen = seenOf(observations);
    if (typeof seen === 'string') return violation('error', seen, law);
    return (
      differs('plan.skipped', law, sorted(seen.skipped), sorted(expected.first.skipped)) ??
      differs(
        'plan.writeTargets',
        law,
        sorted(seen.writeTargets),
        sorted(expected.first.writeTargets),
      ) ??
      differs('plan.rewatch', law, seen.rewatch, expected.first.rewatch) ??
      pass
    );
  };

// ---- histories ----

const record = <T>(value: (tracker: P) => T): Record<P, T> =>
  Object.fromEntries(PROVIDERS.map((tracker) => [tracker, value(tracker)])) as Record<P, T>;

interface Scene {
  item: ItemName;
  platform?: 'ios' | 'web';
  connected: P[];
  has?: P[];
  fail?: P[];
  pick?: number;
  shape?: number;
  rewatch?: boolean;
  unsent?: P[];
  unanswered?: P[];
  plain?: P[];
}

/** A constructed history: the scene overrides every field the law reads. */
const scene =
  (s: Scene) =>
  (generated: History): History => ({
    ...generated,
    item: s.item,
    platform: s.platform ?? 'ios',
    connected: s.connected,
    has: record((tracker) => s.has?.includes(tracker) ?? false),
    fail: record((tracker) => s.fail?.includes(tracker) ?? false),
    pick: s.pick ?? 0,
    shape: s.shape ?? 0,
    rewatch: s.rewatch ?? false,
    roles: record((tracker) =>
      s.unsent?.includes(tracker)
        ? 'unsent'
        : s.unanswered?.includes(tracker)
          ? 'unanswered'
          : s.plain?.includes(tracker)
            ? 'plain'
            : 'out',
    ),
  });

const FILM: P[] = ['trakt', 'anilist'];
const roundOf = (kind: Kind) => (build: (generated: History) => History) => (generated: History) =>
  ({ ...build(generated), kind }) satisfies History;
const first = roundOf('first');
const retry = roundOf('retry');
const replay = roundOf('replay');

const reachedBy =
  (names: (plan: Plan, expected: Expected) => Record<string, boolean>) =>
  (plan: Plan, _trace: ReadonlyArray<Observation>, expected: Expected) =>
    Object.entries(names(plan, expected))
      .filter(([, entered]) => entered)
      .map(([name]) => name);

// A failed read must still be written; this trace drops that tracker from the write set.
const droppedFailedRead = (trace: ReadonlyArray<Observation>, plan: Plan) => {
  const seen = trace.find((o) => o.checkpoint === 'plan')?.value as Seen | undefined;
  const dropped = plan.failed.find((tracker) => seen?.writeTargets.includes(tracker));
  if (seen == null || dropped == null) return undefined;
  return [
    {
      checkpoint: 'plan',
      value: {
        ...seen,
        skipped: [...seen.skipped, dropped],
        writeTargets: seen.writeTargets.filter((tracker) => tracker !== dropped),
      },
    },
  ];
};

// ---- A1 ----

oracleProperty<History, Expected, Plan>({
  id: 'log-plan/a1-failed-read-has-no-say',
  owns: [
    'src/features/log-media/use-log-media.ts#planLogWrite',
    'src/features/log-media/reconcile.ts#reconcileLogTargets',
  ],
  law: {
    statement:
      'For every first log, a tracker whose watch-state read fails has no say in first watch vs. rewatch, and it is still written.',
    authority:
      'use-log-media.ts planLogWrite: "A provider that can\'t report its state (null) is written but has no say in catch-up vs. rewatch"; commit f935919b (#369) "keep unreadable providers out of the rewatch decision".',
    limits:
      'Failures are status-less network errors. Simkl and AniList books never read. Mapping skips are not generated.',
  },
  histories: {
    arbitrary: historyArbitrary(['first']),
    runs: 100,
    fixedSeeds: [1],
    states: [
      'a failed read beside a tracker that has it',
      'a failed read beside a tracker that lacks it',
      'a failed read and no other answer',
      'a failed read beside a Simkl log',
    ],
    constructed: [
      {
        name: 'anilist is down, trakt has the film',
        enters: ['a failed read beside a tracker that has it'],
        build: first(scene({ item: 'animeFilm', connected: FILM, has: ['trakt'], fail: ['anilist'], pick: 1 })),
      },
      {
        name: 'anilist is down, trakt lacks the film',
        enters: ['a failed read beside a tracker that lacks it'],
        build: first(scene({ item: 'animeFilm', connected: FILM, fail: ['anilist'], pick: 1 })),
      },
      {
        name: 'anilist is down and nobody else answers',
        enters: ['a failed read and no other answer'],
        build: first(scene({ item: 'manga', connected: ['anilist'], has: ['anilist'], pick: 0 })),
      },
      {
        name: 'letterboxd is down beside a Simkl log and a holder',
        enters: ['a failed read beside a Simkl log'],
        build: first(
          scene({ item: 'movie', connected: ['simkl', 'trakt', 'letterboxd'], has: ['trakt'], pick: 1 }),
        ),
      },
    ],
  },
  resolve: resolver('some'),
  model,
  reached: reachedBy((plan, expected) => {
    const failedRead = plan.failed.filter(
      (tracker) => plan.routed.includes(tracker) && readOf(plan.item, tracker) === 'real',
    );
    const others = plan.routed.filter(
      (tracker) => !failedRead.includes(tracker) && answerOf(plan, tracker) != null,
    );
    return {
      'a failed read beside a tracker that has it':
        failedRead.length > 0 && others.some((tracker) => answerOf(plan, tracker) === true),
      'a failed read beside a tracker that lacks it':
        failedRead.length > 0 && others.some((tracker) => answerOf(plan, tracker) === false),
      'a failed read and no other answer': failedRead.length > 0 && others.length === 0,
      'a failed read beside a Simkl log':
        failedRead.length > 0 && expected.targets.includes('simkl'),
    };
  }),
  driver,
  check: checkFirst(LAW.A1),
  calibrations: [
    {
      name: 'a tracker whose read failed is dropped from the write set',
      law: LAW.A1,
      history: { constructed: 'anilist is down, trakt lacks the film' },
      corrupt: droppedFailedRead,
    },
  ],
});

// ---- A2 ----

oracleProperty<History, Expected, Plan>({
  id: 'log-plan/a2-answering-trackers-decide',
  owns: [
    'src/features/log-media/use-log-media.ts#planLogWrite',
    'src/features/log-media/reconcile.ts#reconcileLogTargets',
  ],
  law: {
    statement:
      'For every first log with at least one answered read: if any answering tracker lacks the watch, those log and the answering trackers that have it skip; if none lacks it, every target rewatches.',
    authority: 'reconcile.ts reconcileLogTargets; reconcile.test.ts.',
    limits:
      'Reads never fail here (A1 covers failures). A log that no tracker answers is not judged.',
  },
  histories: {
    arbitrary: historyArbitrary(['first']),
    runs: 100,
    fixedSeeds: [1],
    states: [
      'every answering tracker has the watch',
      'one answering tracker lacks the watch',
      'a Simkl tracker beside the answering ones',
      'a watched film that the item names by one id',
      'a watched film that the item names by no id',
      'an AniList list that has the watch',
      'an AniList list that lacks the watch',
      'a tracker with nothing to ask',
      'a silent tracker beside an answering one',
    ],
    constructed: [
      {
        name: 'both film trackers have it',
        enters: ['every answering tracker has the watch'],
        build: first(scene({ item: 'animeFilm', connected: FILM, has: FILM })),
      },
      {
        name: 'only trakt has the film',
        enters: ['one answering tracker lacks the watch'],
        build: first(scene({ item: 'animeFilm', connected: FILM, has: ['trakt'] })),
      },
      {
        name: 'simkl logs beside a rewatching tracker',
        enters: ['a Simkl tracker beside the answering ones', 'every answering tracker has the watch'],
        build: first(scene({ item: 'movie', connected: ['simkl', 'trakt'], has: ['trakt'] })),
      },
      {
        name: 'movieTraktOnly is named by the watched film',
        enters: ['a watched film that the item names by one id'],
        build: first(scene({ item: 'movieTraktOnly', connected: ['trakt', 'letterboxd'], has: ['trakt', 'letterboxd'] })),
      },
      {
        name: 'movieTmdbOnly is named by the watched film',
        enters: ['a watched film that the item names by one id'],
        build: first(scene({ item: 'movieTmdbOnly', connected: ['trakt', 'letterboxd'], has: ['trakt', 'letterboxd'] })),
      },
      {
        name: 'movieImdbOnly is named by the watched film',
        enters: ['a watched film that the item names by one id'],
        build: first(scene({ item: 'movieImdbOnly', connected: ['trakt', 'letterboxd'], has: ['trakt', 'letterboxd'] })),
      },
      {
        name: 'movieOther is named by no watched film',
        enters: ['a watched film that the item names by no id', 'one answering tracker lacks the watch'],
        build: first(scene({ item: 'movieOther', connected: ['trakt', 'letterboxd'], has: ['trakt', 'letterboxd'] })),
      },
      {
        name: 'a film with no id letterboxd can use',
        enters: ['a tracker with nothing to ask'],
        build: first(scene({ item: 'movieImdbOnly', connected: ['trakt', 'letterboxd'], has: ['trakt', 'letterboxd'] })),
      },
      {
        name: 'a film list is completed',
        enters: ['an AniList list that has the watch'],
        build: first(scene({ item: 'animeFilm', connected: FILM, has: FILM, shape: 0 })),
      },
      {
        name: 'a film list is repeating',
        enters: ['an AniList list that has the watch'],
        build: first(scene({ item: 'animeFilm', connected: FILM, has: FILM, shape: 1 })),
      },
      {
        name: 'a film list holds a planned entry',
        enters: ['an AniList list that lacks the watch'],
        build: first(scene({ item: 'animeFilm', connected: FILM, has: ['trakt'], shape: 1 })),
      },
      {
        name: 'a film list holds a started entry',
        enters: ['an AniList list that lacks the watch'],
        build: first(scene({ item: 'animeFilm', connected: FILM, has: ['trakt'], shape: 2 })),
      },
      {
        name: 'animeOnly entry list completed, list holder anilist',
        enters: ['an AniList list that has the watch'],
        build: first(scene({ item: 'animeOnly', connected: ['anilist', 'trakt', 'simkl'], has: ['anilist'], shape: 0 })),
      },
      {
        name: 'animeOnly entry list caught up exactly, list holder anilist',
        enters: ['an AniList list that has the watch'],
        build: first(scene({ item: 'animeOnly', connected: ['anilist', 'trakt', 'simkl'], has: ['anilist'], shape: 1 })),
      },
      {
        name: 'animeOnly entry list ahead, list holder anilist',
        enters: ['an AniList list that has the watch'],
        build: first(scene({ item: 'animeOnly', connected: ['anilist', 'trakt', 'simkl'], has: ['anilist'], shape: 2 })),
      },
      {
        name: 'animeOnly entry list planned, list holder none',
        enters: ['an AniList list that lacks the watch'],
        build: first(scene({ item: 'animeOnly', connected: ['anilist', 'trakt', 'simkl'], has: [], shape: 1 })),
      },
      {
        name: 'animeOnly entry list one episode behind, list holder none',
        enters: ['an AniList list that lacks the watch'],
        build: first(scene({ item: 'animeOnly', connected: ['anilist', 'trakt', 'simkl'], has: [], shape: 2 })),
      },
      {
        name: 'animeSeries entry list caught up exactly, list holder anilist+trakt',
        enters: ['an AniList list that has the watch'],
        build: first(scene({ item: 'animeSeries', connected: ['anilist', 'trakt', 'simkl'], has: ['anilist', 'trakt'], shape: 1 })),
      },
      {
        name: 'animeSeries entry list behind, list holder trakt',
        enters: ['an AniList list that lacks the watch'],
        build: first(scene({ item: 'animeSeries', connected: ['anilist', 'trakt', 'simkl'], has: ['trakt'], shape: 2 })),
      },
      {
        name: 'a book volume on anilist beside a hardcover that lacks it',
        enters: ['a silent tracker beside an answering one'],
        build: first(scene({ item: 'bookVolume', connected: ['anilist', 'hardcover'], has: ['anilist'] })),
      },
      {
        name: 'a show with no trakt id beside a holder',
        enters: ['one answering tracker lacks the watch'],
        build: first(scene({ item: 'tvNoTrakt', connected: ['trakt', 'serializd'], has: ['trakt', 'serializd'] })),
      },
      {
        name: 'a show with no tmdb id beside a holder',
        enters: ['a tracker with nothing to ask'],
        build: first(scene({ item: 'tvNoTmdb', connected: ['trakt', 'serializd'], has: ['trakt', 'serializd'] })),
      },
      {
        name: 'an anime with no anilist id beside a holder',
        enters: ['a tracker with nothing to ask'],
        build: first(scene({ item: 'animeNoAnilist', connected: ['anilist', 'trakt'], has: ['anilist', 'trakt'] })),
      },
      {
        name: 'one singular episode is logged',
        enters: ['every answering tracker has the watch'],
        build: first(scene({ item: 'tvSingle', connected: ['trakt', 'serializd'], has: ['trakt', 'serializd'] })),
      },
      {
        name: 'an empty batch falls back to the singular episode',
        enters: ['one answering tracker lacks the watch'],
        build: first(scene({ item: 'tvEmptyBatch', connected: ['trakt', 'serializd'], has: ['trakt'] })),
      },
    ],
  },
  resolve: resolver('none'),
  model,
  reached: reachedBy((plan, expected) => {
    const answers = plan.routed.map((tracker) => answerOf(plan, tracker));
    return {
      'every answering tracker has the watch': expected.first.answered > 0 && expected.first.rewatch,
      'one answering tracker lacks the watch': answers.includes(false) && answers.includes(true),
      'a Simkl tracker beside the answering ones':
        plan.routed.includes('simkl') && expected.first.answered > 0,
      'a watched film that the item names by one id':
        plan.routed.includes('trakt') && readsFilm(plan.item) && namesWatchedFilm(plan.item),
      'a watched film that the item names by no id':
        plan.routed.includes('trakt') && readsFilm(plan.item) && !namesWatchedFilm(plan.item),
      'an AniList list that has the watch':
        plan.routed.includes('anilist') && answerOf(plan, 'anilist') === true,
      'an AniList list that lacks the watch':
        plan.routed.includes('anilist') &&
        readOf(plan.item, 'anilist') === 'real' &&
        answerOf(plan, 'anilist') === false,
      'a silent tracker beside an answering one':
        expected.first.answered > 0 &&
        plan.routed.some((tracker) => answerOf(plan, tracker) == null),
      'a tracker with nothing to ask': plan.routed.some(
        (tracker) => readOf(plan.item, tracker) === 'absent',
      ),
    };
  }),
  driver,
  check: (plan, observations, expected) =>
    expected.first.answered === 0 ? pass : checkFirst(LAW.A2)(plan, observations, expected),
  calibrations: [
    {
      name: 'a catch-up logged as a rewatch',
      law: LAW.A2,
      history: { constructed: 'only trakt has the film' },
      corrupt: (trace) => {
        const seen = trace.find((o) => o.checkpoint === 'plan')?.value as Seen | undefined;
        return seen == null ? undefined : [{ checkpoint: 'plan', value: { ...seen, rewatch: true } }];
      },
    },
  ],
});

// ---- A3 ----

const SENT_LAW = LAW.A3;
oracleProperty<History, Expected, Plan>({
  id: 'log-plan/a3-retry-keeps-its-round',
  owns: [
    'src/features/log-media/use-log-media.ts#planLogWrite',
    'src/features/log-media/reconcile.ts#reconcileLogTargets',
  ],
  law: {
    statement:
      'For every retry, the round\'s rewatch decision is kept; a first-watch retry skips a target whose fresh read shows the watch, and re-sends an unanswered target only where its read proves absence; a target whose read says nothing is written only if it is in retryOf.unsent.',
    authority:
      'use-log-media.ts planLogWrite: "A retry keeps its round\'s rewatch decision", "An unanswered write may have landed. \'No watch found\' clears it only on a provider whose read proves absence"; routing.ts logReadProvesAbsence.',
    limits:
      'Decision by Gian (GitHub glpecile), 2026-12-05: a rewatch retry sends an unanswered target again, and this is not a priority. Decision by Gian (GitHub glpecile), 2026-12-05: a 5xx with a status is a service-side error and the write did not land, so no read failure carries a status.',
  },
  histories: {
    arbitrary: historyArbitrary(['retry']),
    runs: 100,
    fixedSeeds: [1],
    states: [
      'a rewatch retry',
      'a first-watch retry over a landed target',
      'an unanswered target whose read proves absence',
      'an unanswered target whose read cannot prove absence',
      'a silent read that is in unsent',
      'a silent read that is not in unsent',
    ],
    constructed: [
      {
        name: 'a rewatch round is retried',
        enters: ['a rewatch retry'],
        build: retry(scene({ item: 'animeFilm', connected: FILM, has: FILM, plain: FILM, rewatch: true })),
      },
      {
        name: 'trakt landed before the retry',
        enters: ['a first-watch retry over a landed target'],
        build: retry(scene({ item: 'animeFilm', connected: FILM, has: ['trakt'], plain: FILM })),
      },
      {
        name: 'trakt got no answer and still lacks the film',
        enters: ['an unanswered target whose read proves absence'],
        build: retry(scene({ item: 'animeFilm', connected: FILM, unanswered: ['trakt'], plain: ['anilist'] })),
      },
      {
        name: 'letterboxd got no answer and shows nothing',
        enters: ['an unanswered target whose read cannot prove absence'],
        build: retry(scene({ item: 'movie', connected: ['letterboxd', 'trakt'], unanswered: ['letterboxd'], plain: ['trakt'] })),
      },
      {
        name: 'simkl never left the device',
        enters: ['a silent read that is in unsent'],
        build: retry(scene({ item: 'movie', connected: ['simkl', 'trakt'], unsent: ['simkl'], plain: ['trakt'] })),
      },
      {
        name: 'simkl failed with a definite error',
        enters: ['a silent read that is not in unsent'],
        build: retry(scene({ item: 'movie', connected: ['simkl', 'trakt'], plain: ['simkl', 'trakt'] })),
      },
      {
        name: 'a show with no trakt id is in unsent',
        enters: ['a silent read that is in unsent'],
        build: retry(scene({ item: 'tvNoTrakt', connected: ['trakt', 'serializd'], unsent: ['trakt'], plain: ['serializd'] })),
      },
      {
        name: 'a show with no trakt id is not in unsent',
        enters: ['a silent read that is not in unsent'],
        build: retry(scene({ item: 'tvNoTrakt', connected: ['trakt', 'serializd'], has: ['serializd'], plain: ['trakt', 'serializd'] })),
      },
      {
        name: 'an entry list landed before the retry',
        enters: ['a first-watch retry over a landed target'],
        build: retry(scene({ item: 'animeOnly', connected: ['anilist'], has: ['anilist'], shape: 1, plain: ['anilist'] })),
      },
      {
        name: 'an entry list is one episode behind after the retry',
        enters: ['an unanswered target whose read proves absence'],
        build: retry(scene({ item: 'animeOnly', connected: ['anilist'], shape: 2, unanswered: ['anilist'] })),
      },
      {
        name: 'a film list landed before the retry',
        enters: ['a first-watch retry over a landed target'],
        build: retry(scene({ item: 'animeFilm', connected: FILM, has: ['anilist'], shape: 1, plain: FILM })),
      },
      {
        name: 'a film no id names landed on letterboxd only',
        enters: ['a first-watch retry over a landed target'],
        build: retry(scene({ item: 'movieOther', connected: ['trakt', 'letterboxd'], has: ['trakt', 'letterboxd'], plain: ['trakt', 'letterboxd'] })),
      },
      {
        name: 'a film one id names landed on trakt',
        enters: ['a first-watch retry over a landed target'],
        build: retry(scene({ item: 'movieImdbOnly', connected: ['trakt'], has: ['trakt'], plain: ['trakt'] })),
      },
      {
        name: 'an empty batch falls back to the singular episode on retry',
        enters: ['a first-watch retry over a landed target'],
        build: retry(scene({ item: 'tvEmptyBatch', connected: ['trakt', 'serializd'], has: ['trakt', 'serializd'], plain: ['trakt', 'serializd'] })),
      },
    ],
  },
  resolve: resolver('free'),
  model,
  reached: reachedBy((plan, expected) => {
    const inRound = (tracker: P) => plan.selected.includes(tracker);
    const retried = plan.selected.filter(inRound);
    return {
      'a rewatch retry': plan.rewatch && retried.length > 0,
      'a first-watch retry over a landed target': expected.retry.skipped.length > 0,
      'an unanswered target whose read proves absence': retried.some(
        (tracker) =>
          !plan.rewatch &&
          plan.roles[tracker] === 'unanswered' &&
          answerOf(plan, tracker) === false &&
          PROVES_ABSENCE.includes(tracker),
      ),
      'an unanswered target whose read cannot prove absence': retried.some(
        (tracker) =>
          !plan.rewatch &&
          plan.roles[tracker] === 'unanswered' &&
          answerOf(plan, tracker) === false &&
          !PROVES_ABSENCE.includes(tracker),
      ),
      'a silent read that is in unsent': retried.some(
        (tracker) =>
          !plan.rewatch && plan.roles[tracker] === 'unsent' && answerOf(plan, tracker) == null,
      ),
      'a silent read that is not in unsent': retried.some(
        (tracker) =>
          !plan.rewatch && plan.roles[tracker] !== 'unsent' && answerOf(plan, tracker) == null,
      ),
    };
  }),
  driver,
  check: (_plan, observations, expected) => {
    const seen = seenOf(observations);
    if (typeof seen === 'string') return violation('error', seen, SENT_LAW);
    return (
      differs('plan.rewatch', SENT_LAW, seen.rewatch, expected.retry.rewatch) ??
      differs('plan.skipped', SENT_LAW, sorted(seen.skipped), sorted(expected.retry.skipped)) ??
      differs('plan.sent', SENT_LAW, sorted(seen.sent), sorted(expected.retry.sent)) ??
      pass
    );
  },
  calibrations: [
    {
      name: 'an unanswered Letterboxd write is sent again',
      law: LAW.A3,
      history: { constructed: 'letterboxd got no answer and shows nothing' },
      corrupt: (trace) => {
        const seen = trace.find((o) => o.checkpoint === 'plan')?.value as Seen | undefined;
        return seen == null
          ? undefined
          : [{ checkpoint: 'plan', value: { ...seen, sent: [...seen.sent, 'letterboxd'] } }];
      },
    },
  ],
});

// ---- A4 ----

oracleProperty<History, Expected, Plan>({
  id: 'log-plan/a4-replay-waits-on-a-failed-read',
  owns: [
    'src/features/log-media/use-log-media.ts#planLogWrite',
    'src/features/log-media/reconcile.ts#reconcileLogTargets',
  ],
  law: {
    statement:
      'For every replay, a target whose read fails with a transient error is not written, and it is in unread.',
    authority:
      'use-log-media.ts planLogWrite replay comments; use-log-media.test.ts replay cases.',
    limits:
      'Only status-less network errors are generated. Decision by Gian (GitHub glpecile), 2026-12-05: a 5xx with a status is a service-side error and the write did not land. Targets whose reads answer are judged by A3 and A5, not here.',
  },
  histories: {
    arbitrary: historyArbitrary(['replay']),
    runs: 100,
    fixedSeeds: [1],
    states: ['a replay target whose read failed', 'a replay with a failed read beside one that answers'],
    constructed: [
      {
        name: 'anilist is down during a replay',
        enters: ['a replay target whose read failed'],
        build: replay(scene({ item: 'animeFilm', connected: FILM, fail: ['anilist'], unsent: ['anilist'], plain: ['trakt'], pick: 1 })),
      },
      {
        name: 'trakt answers while anilist is down during a replay',
        enters: ['a replay with a failed read beside one that answers', 'a replay target whose read failed'],
        build: replay(scene({ item: 'animeFilm', connected: FILM, has: ['trakt'], unsent: FILM, pick: 1 })),
      },
    ],
  },
  resolve: resolver('some'),
  model,
  reached: reachedBy((plan, expected) => ({
    'a replay target whose read failed': expected.replay.unread.length > 0,
    'a replay with a failed read beside one that answers':
      expected.replay.unread.length > 0 &&
      plan.selected.some((tracker) => answerOf(plan, tracker) != null),
  })),
  driver,
  check: (_plan, observations, expected) => {
    const seen = seenOf(observations);
    if (typeof seen === 'string') return violation('error', seen, LAW.A4);
    const stillSent = seen.sent.filter((tracker) => expected.replay.unread.includes(tracker));
    return (
      differs(
        'plan.unread',
        LAW.A4,
        sorted(seen.unread.filter((tracker) => expected.replay.unread.includes(tracker))),
        sorted(expected.replay.unread),
      ) ?? differs('plan.sent', LAW.A4, stillSent, []) ?? pass
    );
  },
  calibrations: [
    {
      name: 'a replay writes the target whose read failed',
      law: LAW.A4,
      history: { constructed: 'anilist is down during a replay' },
      corrupt: (trace) => {
        const seen = trace.find((o) => o.checkpoint === 'plan')?.value as Seen | undefined;
        return seen == null
          ? undefined
          : [{ checkpoint: 'plan', value: { ...seen, sent: [...seen.sent, 'anilist'] } }];
      },
    },
  ],
});

// ---- A5 ----

oracleProperty<History, Expected, Plan>({
  id: 'log-plan/a5-one-entry-per-target',
  owns: [
    'src/features/log-media/use-log-media.ts#planLogWrite',
    'src/features/log-media/reconcile.ts#reconcileLogTargets',
  ],
  law: {
    statement:
      'For every log, each target ends with exactly one entry across skipped and the write outcomes, and the targets are the connected trackers that the item routes to.',
    authority:
      'README.md "Log once" ("Each tracker reports its own result"); fan-out.ts ProviderWriteReport.',
    limits:
      'Targets are compared as a set: their order is free. Manual-only links (Letterboxd on the web) are not targets.',
  },
  histories: {
    arbitrary: historyArbitrary(['first', 'retry', 'replay']),
    runs: 100,
    fixedSeeds: [1],
    states: [
      'a target that is skipped',
      'a connected tracker the item cannot use',
      'a manual-only tracker',
      'a replay target that waits',
    ],
    constructed: [
      {
        name: 'one target is skipped',
        enters: ['a target that is skipped'],
        build: first(scene({ item: 'animeFilm', connected: FILM, has: ['trakt'] })),
      },
      {
        name: 'a book is logged with every tracker connected',
        enters: ['a connected tracker the item cannot use'],
        build: first(scene({ item: 'bookVolume', connected: [...PROVIDERS] })),
      },
      {
        name: 'a film is logged on the web with letterboxd connected',
        enters: ['a manual-only tracker'],
        build: first(scene({ item: 'movie', platform: 'web', connected: ['trakt', 'letterboxd'] })),
      },
      {
        name: 'a replay waits on anilist',
        enters: ['a replay target that waits'],
        build: replay(scene({ item: 'animeFilm', connected: FILM, fail: ['anilist'], unsent: FILM })),
      },
    ],
  },
  resolve: resolver('free'),
  model,
  reached: reachedBy((plan, expected) => ({
    'a target that is skipped':
      plan.kind === 'first' ? expected.first.skipped.length > 0 : expected.retry.skipped.length > 0,
    'a connected tracker the item cannot use': plan.connected.some(
      (tracker) =>
        !plan.routed.includes(tracker) && !(tracker === 'letterboxd' && plan.platform === 'web'),
    ),
    'a manual-only tracker':
      plan.platform === 'web' &&
      plan.connected.includes('letterboxd') &&
      typesOf(plan.item).includes('MOVIE'),
    'a replay target that waits': plan.kind === 'replay' && expected.replay.unread.length > 0,
  })),
  driver,
  check: (_plan, observations, expected) => {
    const seen = seenOf(observations);
    if (typeof seen === 'string') return violation('error', seen, LAW.A5);
    const entries = expected.targets.map(
      (tracker) =>
        seen.skipped.filter((t) => t === tracker).length +
        seen.outcomes.filter((t) => t === tracker).length,
    );
    return (
      differs('plan.targets', LAW.A5, sorted(seen.targets), sorted(expected.targets)) ??
      differs('plan.entries', LAW.A5, entries, expected.targets.map(() => 1)) ??
      differs(
        'plan.strays',
        LAW.A5,
        [...seen.skipped, ...seen.outcomes].filter((t) => !expected.targets.includes(t)),
        [],
      ) ??
      pass
    );
  },
  calibrations: [
    {
      name: 'a skipped target also gets an outcome',
      law: LAW.A5,
      history: { constructed: 'one target is skipped' },
      corrupt: (trace) => {
        const seen = trace.find((o) => o.checkpoint === 'plan')?.value as Seen | undefined;
        return seen == null || seen.skipped.length === 0
          ? undefined
          : [{ checkpoint: 'plan', value: { ...seen, outcomes: [...seen.outcomes, seen.skipped[0]] } }];
      },
    },
  ],
});
