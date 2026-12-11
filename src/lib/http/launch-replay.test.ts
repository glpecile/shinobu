import { expect, mock, spyOn, test } from 'bun:test';

const stored = new Map<string, string>();
let saved = 0;
let sessionChanged: (key: string) => void;
mock.module('@/state/session/tokens', () => ({
  isTokenKey: (key: string) => key === 'session.trakt',
  onSessionChange: (listener: (key: string) => void) => {
    sessionChanged = listener;
  },
}));
mock.module('react-native', () => ({ AppState: { currentState: 'active' } }));
mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: () => undefined,
    set: () => {},
    remove: () => {},
    addOnValueChangedListener: () => ({ remove() {} }),
  }),
}));
mock.module('react-native-nitro-modules', () => ({
  NitroModules: {
    createHybridObject: () => ({
      saveAutoPrefetchEntry: async (entry: string) => {
        saved += 1;
        const { prefetchKey } = JSON.parse(entry) as { prefetchKey: string };
        stored.set(prefetchKey, entry);
      },
      removeFromAutoPrefetch: async (key: string) => {
        stored.delete(key);
      },
    }),
    box: (value: unknown) => value,
  },
}));

const { endLaunchReplay, fetchWithLaunchReplay, replayFor } = await import('./launch-replay');

const anilist = (query: string) => ({
  method: 'POST',
  body: JSON.stringify({ query, variables: {} }),
});

test('only idempotent provider GETs and AniList GraphQL queries replay, keyed by their credentials', async () => {
  {
    expect(replayFor('https://api.trakt.tv/sync/watched/shows')).not.toBeNull();
    expect(
      replayFor('https://graphql.anilist.co', anilist('query { Viewer { id } }')),
    ).not.toBeNull();
    expect(
      replayFor(
        'https://graphql.anilist.co',
        anilist('\n  mutation { SaveMediaListEntry { id } }'),
      ),
    ).toBeNull();
    expect(
      replayFor('https://api.trakt.tv/sync/history', { method: 'POST', body: '{}' }),
    ).toBeNull();
    // Simkl's all-items stays gated on activities in JS.
    expect(replayFor('https://api.simkl.com/sync/activities?client_id=x')).not.toBeNull();
    expect(replayFor('https://api.simkl.com/sync/all-items/shows?client_id=x')).toBeNull();
    expect(replayFor('https://letterboxd.com/glp/films/')).toBeNull();

    const url = 'https://api.trakt.tv/sync/watched/shows';
    expect(replayFor(url, { headers: { Authorization: 'Bearer a' } })!.key).not.toBe(
      replayFor(url, { headers: { Authorization: 'Bearer b' } })!.key,
    );
  }

  {
    const trakt = 'https://api.trakt.tv/sync/watched/shows';
    expect(replayFor(new URL(trakt))?.url).toBe(trakt);
    expect(replayFor(new Request(trakt))).toBeNull();
    expect(replayFor(trakt, { body: new Uint8Array([1]) })).toBeNull();
    for (const method of ['PUT', 'DELETE']) expect(replayFor(trakt, { method })).toBeNull();
    expect(Object.hasOwn(replayFor(trakt)!, 'body')).toBe(false);

    const query = anilist('query { Viewer { id } } # no mutation');
    expect(replayFor('https://graphql.anilist.co', query)).toMatchObject({
      method: 'POST',
      body: query.body,
    });
    expect(replayFor('https://api.trakt.tv/graphql', query)).toBeNull();
    expect(replayFor('https://graphql.anilist.co', { method: 'POST' })).toBeNull();
    expect(replayFor('https://graphql.anilist.co', { method: 'POST', body: 'nope' })).toBeNull();
    expect(
      replayFor('https://graphql.anilist.co', { method: 'POST', body: '{"query":1}' }),
    ).toBeNull();
  }
});

test('claims replay once, stops after writes, and drops pending credentials on session change', async () => {
  const timers: (() => void)[] = [];
  const timer = spyOn(globalThis, 'setTimeout').mockImplementation(((callback: () => void) => {
    timers.push(callback);
    return 1;
  }) as typeof setTimeout);
  try {
    const sent: RequestInit[] = [];
    const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(init ?? {});
      return new Response('{}');
    };
    const url = 'https://api.themoviedb.org/3/movie/1';
    await fetchWithLaunchReplay(fetch, url);
    await fetchWithLaunchReplay(fetch, url);
    expect(new Headers(sent[0]!.headers).get('prefetchKey')).toBe(replayFor(url)!.key);
    expect(new Headers(sent[1]!.headers).get('prefetchKey')).toBeNull();

    const pending = Promise.withResolvers<Response>();
    const oldRead = fetchWithLaunchReplay(() => pending.promise, url, {
      headers: { Authorization: 'Bearer old' },
    });
    // Nitro's real registration yields before saving its encrypted queue.
    timers[0]!();
    sessionChanged('session.trakt');
    pending.resolve(new Response('{}'));
    await oldRead;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(saved).toBeGreaterThan(0);
    expect([...stored.values()]).toEqual([]);
    expect(timers).toHaveLength(1);

    endLaunchReplay();
    await fetchWithLaunchReplay(fetch, 'https://api.trakt.tv/sync/watched/shows');
    expect(new Headers(sent[2]!.headers).get('prefetchKey')).toBeNull();
  } finally {
    timer.mockRestore();
  }
});
