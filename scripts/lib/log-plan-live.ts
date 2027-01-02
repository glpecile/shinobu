import { mock } from 'bun:test';
import type { HttpFetch } from '@/lib/http/types';

const networkFetch = globalThis.fetch;
const gaps: Record<string, number> = {
  'graphql.anilist.co': 2100,
  'api.simkl.com': 1100,
  'api.ani.zip': 600,
  'api.themoviedb.org': 100,
};
const queues = new Map<string, Promise<void>>();
const responses = new Map<string, Promise<Response>>();
export const requests = new Map<string, number>();
export const failures: string[] = [];

interface Recorded {
  status: number;
  location: string | null;
  body: string;
}
export interface Recording {
  now: number;
  responses: Record<string, Recorded>;
}
const option = (name: string) => {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
};
const recordTo = option('--record');
const replayFrom = option('--replay');
const recording: Recording =
  replayFrom == null
    ? { now: Date.now(), responses: {} }
    : await Bun.file(`${replayFrom}/responses.json`).json();
/** The time of the sweep. A replay uses the time of its recording. */
export const now = recording.now;

/** Saves the plans, and the responses of a live run, in the directory of `--record` or `--replay`. */
export async function saveSweep(plans: Record<string, unknown>, name = option('--plans')) {
  if (recordTo != null) await Bun.write(`${recordTo}/responses.json`, JSON.stringify(recording));
  const directory = recordTo ?? replayFrom;
  if (directory == null) return;
  const sorted = Object.fromEntries(Object.entries(plans).sort(([a], [b]) => a.localeCompare(b)));
  await Bun.write(`${directory}/${name ?? 'plans'}.json`, JSON.stringify(sorted, null, 2));
}

export const readOnlyFetch: HttpFetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const body = request.method === 'POST' ? await request.clone().text() : '';
  const query = url.hostname === 'graphql.anilist.co' && request.method === 'POST';
  const allowed =
    (query && /^\s*query\b/.test(JSON.parse(body).query) && !/\bmutation\b/i.test(body)) ||
    (request.method === 'HEAD' &&
      url.hostname === 'api.simkl.com' &&
      url.pathname === '/redirect') ||
    (request.method === 'GET' &&
      ((url.hostname === 'api.ani.zip' && url.pathname === '/mappings') ||
        (url.hostname === 'api.simkl.com' &&
          /^\/(redirect|(?:tv|anime)\/\d+|anime\/episodes\/\d+)$/.test(url.pathname)) ||
        (url.hostname === 'api.themoviedb.org' && /^\/3\/(tv|find|search)\//.test(url.pathname))));
  if (!allowed || (request.headers.has('authorization') && url.hostname !== 'api.themoviedb.org')) {
    const message = `Blocked ${request.method} ${url.hostname}${url.pathname}`;
    failures.push(message);
    throw new Error(message);
  }
  const key = `${request.method} ${request.url.replace(/client_id=[^&]*/, 'client_id=')} ${body}`;
  if (replayFrom != null) {
    const saved = recording.responses[key];
    if (saved == null) {
      const message = `Not in the recording: ${key}`;
      failures.push(message);
      throw new Error(message);
    }
    requests.set(url.hostname, (requests.get(url.hostname) ?? 0) + 1);
    return new Response(saved.body === '' ? null : saved.body, {
      status: saved.status,
      headers: saved.location == null ? {} : { location: saved.location },
    });
  }
  let pending = responses.get(key);
  if (pending == null) {
    pending = (async () => {
      for (let attempt = 0; attempt < 3; attempt++) {
        const turn = (queues.get(url.hostname) ?? Promise.resolve()).then(() =>
          Bun.sleep(gaps[url.hostname] ?? 1000),
        );
        queues.set(url.hostname, turn);
        await turn;
        requests.set(url.hostname, (requests.get(url.hostname) ?? 0) + 1);
        const response = await networkFetch(request.clone(), {
          redirect: 'manual',
          signal: AbortSignal.timeout(30_000),
        })
          .then(async (live) => {
            const body = await live.arrayBuffer();
            return new Response(body.byteLength === 0 ? null : body, {
              status: live.status,
              headers: live.headers,
            });
          })
          .catch((error: unknown) => {
            if (attempt < 2) return null;
            throw error;
          });
        if (response == null) {
          await Bun.sleep(5000);
          continue;
        }
        const broken =
          response.status === 200 &&
          request.method !== 'HEAD' &&
          (await response
            .clone()
            .json()
            .then(
              () => false,
              () => true,
            ));
        if ((broken || response.status === 429 || response.status >= 500) && attempt < 2) {
          const seconds = Number(response.headers.get('retry-after'));
          await Bun.sleep(Math.min(30, Math.max(5, seconds || 30)) * 1000);
          continue;
        }
        if (url.pathname !== '/redirect' && [301, 302, 307, 308].includes(response.status)) {
          const location = response.headers.get('location');
          if (location == null) throw new Error('Redirect has no Location');
          const next = new URL(location, url);
          if (next.hostname !== url.hostname) throw new Error('Cross-host redirect blocked');
          return readOnlyFetch(next.toString(), { method: 'GET', headers: request.headers });
        }
        if (response.status === 429 || response.status >= 500) {
          throw new Error(`HTTP ${response.status}: ${url.hostname}${url.pathname}`);
        }
        return response;
      }
      throw new Error('Request attempts exhausted');
    })().catch((error: unknown) => {
      responses.delete(key);
      failures.push(String(error));
      throw error;
    });
    responses.set(key, pending);
  }
  const response = (await pending).clone();
  if (recordTo != null && recording.responses[key] == null)
    recording.responses[key] = {
      status: response.status,
      location: response.headers.get('location'),
      body: await response.clone().text(),
    };
  return response;
};

export function installPlannerRuntime() {
  mock.module('react-native-mmkv', () => ({
    createMMKV: () => ({
      getString: () => undefined,
      set() {},
      remove() {},
      getAllKeys: () => [],
      addOnValueChangedListener: () => ({ remove() {} }),
    }),
  }));
  mock.module('react-native', () => ({
    Platform: { OS: 'ios', select: (spec: Record<string, unknown>) => spec.ios },
  }));
  mock.module('expo-crypto', () => ({
    getRandomBytes: (count: number) => crypto.getRandomValues(new Uint8Array(count)),
    CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
    CryptoEncoding: { BASE64: 'base64' },
    digestStringAsync: async () => 'unused',
  }));
  mock.module('@/lib/http/client', () => ({ httpFetch: readOnlyFetch, endLaunchReplay() {} }));
  globalThis.fetch = readOnlyFetch as typeof fetch;
}

export async function publicSimklId(anilist: number): Promise<number | null> {
  const params = new URLSearchParams({
    to: 'Simkl',
    anilist: String(anilist),
    client_id: process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID ?? '',
    'app-name': 'shinobu',
    'app-version': 'log-plan-sweep',
  });
  const response = await readOnlyFetch(`https://api.simkl.com/redirect?${params}`);
  const location = response.headers.get('location');
  if (location == null) throw new Error(`Simkl redirect has no Location for AniList ${anilist}`);
  return (
    Number(/\/anime\/(\d+)(?:\/|$)/.exec(new URL(location, 'https://simkl.com').pathname)?.[1]) ||
    null
  );
}
