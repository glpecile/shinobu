import { beforeEach, expect, mock, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import type { HttpFetch } from '@/lib/http/types';

// Fake `httpFetch` instead of mocking `simkl/reads`: Bun's mock.module leaks across
// files when another suite imports by relative path.

const store = new Map<string, string>();
mock.module('react-native-mmkv', () => ({
  createMMKV: () => ({
    getString: (key: string) => store.get(key),
    set: (key: string, value: string) => store.set(key, value),
    remove: (key: string) => store.delete(key),
    getAllKeys: () => [...store.keys()],
    addOnValueChangedListener: () => ({ remove() {} }),
  }),
}));

let routes: Array<[match: string, body: unknown, status?: number]> = [];
const requestedUrls: string[] = [];
let fetchOverride: HttpFetch | undefined;
mock.module('@/lib/http/client', () => ({
  httpFetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (fetchOverride != null) return fetchOverride(input, init);
    const url = String(input);
    requestedUrls.push(url);
    const hit = routes.find(([match]) => url.includes(match));
    if (hit == null) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(hit[1]), {
      status: hit[2] ?? 200,
      headers: { 'Content-Type': 'application/json' },
    });
  },
}));
mock.module('react-native', () => ({
  Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web },
}));
mock.module('expo-crypto', () => ({
  getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  CryptoEncoding: { BASE64: 'base64' },
  digestStringAsync: async () => 'unused',
}));

const { feedOptions, hasUpNextSources } = await import('./use-unified-feed');

beforeEach(() => {
  store.clear();
  routes = [];
  requestedUrls.length = 0;
  fetchOverride = undefined;
});

test('trending resolves via Simkl with no provider or Trakt creds, and cancelling aborts the transport', async () => {
  {
    routes = [
      [
        'data.simkl.in/discover/trending/movies',
        [{ title: 'Dune: Part Three', ids: { simkl: 1, tmdb: 900 } }],
      ],
    ];

    const movies = await new QueryClient().fetchQuery(feedOptions.trendingMovies());

    expect(movies).toHaveLength(1);
    expect(movies[0].title).toBe('Dune: Part Three');
    expect(requestedUrls.some((url) => url.includes('api.trakt.tv'))).toBe(false);
  }
  {
    let notifyStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    let aborted = false;
    fetchOverride = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            aborted = true;
            reject(new DOMException('Cancelled', 'AbortError'));
          },
          { once: true },
        );
        notifyStarted();
      });
    const client = new QueryClient();
    const options = feedOptions.trendingMovies();
    const pending = client.fetchQuery(options).catch(() => null);
    await started;
    await client.cancelQueries({ queryKey: options.queryKey });
    expect(await pending).toBeNull();
    expect(aborted).toBe(true);
  }
});

test('Simkl alone mounts Up Next, Letterboxd alone does not', () => {
  expect(hasUpNextSources(['simkl'])).toBe(true);
  expect(hasUpNextSources(['letterboxd'])).toBe(false);
});
