import { afterEach, expect, mock, spyOn, test } from 'bun:test';

const START = 1_000_000;
let now = START;
spyOn(Date, 'now').mockImplementation(() => now);
afterEach(() => {
  now = START;
});
const timers: Array<{ run: () => void; delay: number }> = [];
spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, delay: number) => {
  timers.push({ run, delay });
  return timers.length;
}) as unknown as typeof setTimeout);

const appState = { currentState: 'active' };
const storage = new Map<string, string>([['keys', JSON.stringify(['launch:stale'])]]);
const mmkvConfigs: unknown[] = [];
const saved = new Map<string, Record<string, unknown>>();
const removed: string[] = [];
let sessionChanged: (key: string) => void;
mock.module('@/state/session/tokens', () => ({
  isTokenKey: (key: string) => key === 'session.trakt',
  onSessionChange: (listener: (key: string) => void) => {
    sessionChanged = listener;
  },
}));
mock.module('react-native', () => ({ AppState: appState }));
mock.module('react-native-mmkv', () => ({
  createMMKV: (config: unknown) => {
    mmkvConfigs.push(config);
    return {
      getString: (key: string) => storage.get(key),
      set: (key: string, value: string) => storage.set(key, value),
      remove: (key: string) => storage.delete(key),
      addOnValueChangedListener: () => ({ remove() {} }),
    };
  },
}));
mock.module('react-native-nitro-modules', () => ({
  NitroModules: {
    createHybridObject: () => ({
      saveAutoPrefetchEntry: async (entry: string) => {
        const parsed = JSON.parse(entry) as Record<string, unknown>;
        saved.set(parsed.prefetchKey as string, parsed);
      },
      removeFromAutoPrefetch: async (key: string) => {
        removed.push(key);
        saved.delete(key);
      },
    }),
    box: (value: unknown) => value,
  },
}));

const { endLaunchReplay, fetchWithLaunchReplay, replayFor } = await import('./launch-replay');

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const storedKeys = () => JSON.parse(storage.get('keys') ?? '[]') as string[];
const tmdb = (id: number) => `https://api.themoviedb.org/3/movie/${id}`;
const ok = async () => new Response('{}');
const query = { method: 'POST', body: JSON.stringify({ query: 'query { Viewer { id } }' }) };

async function read(url: string, init?: RequestInit, response = ok) {
  await fetchWithLaunchReplay(response, url, init);
  await settle();
}

function persist() {
  const timer = timers.pop()!;
  timer.run();
  return timer.delay;
}

test('records successful foreground reads in the first ten seconds, persists them, and claims them only in the first minute', async () => {
  {
    await read(tmdb(1));
    await read(tmdb(2), undefined, async () => new Response('', { status: 500 }));
    appState.currentState = 'background';
    await read(tmdb(3));
    appState.currentState = 'active';
    await read('https://graphql.anilist.co', query);

    expect(persist()).toBe(10_000);
    await settle();
    const movie = replayFor(tmdb(1))!.key;
    const viewer = replayFor('https://graphql.anilist.co', query)!.key;
    expect(mmkvConfigs).toEqual([{ id: 'launch-replay' }]);
    expect(storedKeys()).toEqual([movie, viewer]);
    expect(removed).toEqual(['launch:stale']);
    expect(saved.get(movie)).toMatchObject({ url: tmdb(1), prefetchCacheTtlMs: 60_000 });
    expect(saved.get(viewer)).toMatchObject({ method: 'POST', bodyString: query.body });
  }

  {
    now = START + 10_000;
    await read(tmdb(4));
    now = START + 9_999;
    await read(tmdb(5));
    expect(persist()).toBe(1);
    expect(storedKeys()).not.toContain(replayFor(tmdb(4))!.key);
    expect(storedKeys()).toContain(replayFor(tmdb(5))!.key);

    const sent: RequestInit[] = [];
    const capture = async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(init ?? {});
      return new Response('{}');
    };
    now = START + 60_000;
    await fetchWithLaunchReplay(capture, tmdb(6));
    now = START + 60_001;
    await fetchWithLaunchReplay(capture, tmdb(7));
    expect(new Headers(sent[0].headers).get('prefetchKey')).toBe(replayFor(tmdb(6))!.key);
    expect(new Headers(sent[1].headers).get('prefetchKey')).toBeNull();
  }
});

test('keeps at most twenty launch reads, a write keeps them for the next launch, and a token change forgets them', async () => {
  {
    const cleared = spyOn(globalThis, 'clearTimeout').mockImplementation(() => {});
    const sent: RequestInit[] = [];
    const capture = async (_input: RequestInfo | URL, init?: RequestInit) => {
      sent.push(init ?? {});
      return new Response('{}');
    };
    try {
      sessionChanged('settings.theme');
      for (let id = 100; id < 125; id++) await read(tmdb(id));
      removed.length = 0;
      endLaunchReplay();
      expect(cleared).toHaveBeenCalledWith(timers.length);

      persist();
      await settle();
      expect(storedKeys()).toHaveLength(20);
      expect(removed).toEqual([]);
      expect(storedKeys().every((key) => saved.has(key))).toBe(true);

      await fetchWithLaunchReplay(capture, tmdb(200));
      expect(new Headers(sent[0].headers).get('prefetchKey')).toBeNull();
    } finally {
      cleared.mockRestore();
    }
  }

  {
    const keys = storedKeys();
    removed.length = 0;
    sessionChanged('session.trakt');
    await settle();
    expect(removed).toEqual(keys);
    expect(storage.has('keys')).toBe(false);
  }
});
