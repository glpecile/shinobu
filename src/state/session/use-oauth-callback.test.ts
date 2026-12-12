import { beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';

// The redirect-uri modules read Metro's `__DEV__` global at import time; bun
// doesn't define it, so pin it before anything in the graph loads.
(globalThis as { __DEV__?: boolean }).__DEV__ = true;
process.env.EXPO_OS = 'web';

// react-native-mmkv is a native module that can't load under bun — back the
// session store with an in-memory Map (the state/session/serializd.test.ts
// pattern).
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
mock.module('react-native', () => ({
  Platform: { OS: 'web', select: (spec: Record<string, unknown>) => spec.web },
}));

// The three provider exchange boundaries are the subject's collaborators —
// recorded, never run: this suite tests the *routing*, U2's auth tests own
// the exchanges themselves.
const traktExchangeCalls: unknown[] = [];
const simklExchangeCalls: unknown[] = [];
const anilistRedirectCalls: string[] = [];
const hardcoverExchangeCalls: unknown[] = [];
let exchangeFails = false;
let anilistConnects = true;
const settle = (token: string) =>
  exchangeFails
    ? Promise.reject(new Error('expired code'))
    : Promise.resolve({ accessToken: token });
mock.module('@/state/queries/trakt', () => ({
  exchangeTraktCode: (params: unknown) => {
    traktExchangeCalls.push(params);
    return settle('trakt-token');
  },
}));
mock.module('@/state/queries/simkl', () => ({
  exchangeSimklCode: (params: unknown) => {
    simklExchangeCalls.push(params);
    return settle('simkl-token');
  },
}));
mock.module('@/state/queries/hardcover', () => ({
  exchangeHardcoverCode: (params: unknown) => {
    hardcoverExchangeCalls.push(params);
    return settle('hardcover-token');
  },
}));
mock.module('@/state/queries/anilist', () => ({
  connectAniListFromRedirect: (url: string) => {
    anilistRedirectCalls.push(url);
    return anilistConnects;
  },
}));

const { handleOAuthReturn } = await import('./use-oauth-callback');
const { beginOAuthFlow } = await import('./oauth-flow');
const { setProviderClientId, setProviderClientSecret, setProviderSession } =
  await import('./tokens');

const replacedUrls: string[] = [];
function stubWindow(href: string) {
  (globalThis as { window?: unknown }).window = {
    location: new URL(href),
    history: {
      replaceState: (_state: unknown, _title: string, url: string) => {
        replacedUrls.push(url);
      },
    },
  };
}

function recordStatuses(): { statuses: string[]; setStatus: (s: string) => void } {
  const statuses: string[] = [];
  return { statuses, setStatus: (s: string) => statuses.push(s) };
}

// bun loads .env files — pin the simkl env id so tests control precedence.
const ORIGINAL_SIMKL_ENV = process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID;

function reset() {
  store.clear();
  traktExchangeCalls.length = 0;
  simklExchangeCalls.length = 0;
  anilistRedirectCalls.length = 0;
  hardcoverExchangeCalls.length = 0;
  replacedUrls.length = 0;
  exchangeFails = false;
  anilistConnects = true;
  process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID = ORIGINAL_SIMKL_ENV;
}

beforeEach(reset);

function pendingTrakt(state = 'st-t') {
  beginOAuthFlow('trakt', state);
  setProviderClientId('trakt', 'trakt-cid');
  setProviderClientSecret('trakt', 'trakt-secret');
}

describe('handleOAuthReturn — marked returns (plan 0034 U5)', () => {
  test('a ?oauth=simkl return exchanges on Simkl, never Trakt, and strips the code from history', async () => {
    stubWindow('http://localhost:8081/?oauth=simkl&code=abc123&state=st-1');
    setProviderClientId('simkl', 'simkl-cid');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(simklExchangeCalls).toHaveLength(1);
    expect(simklExchangeCalls[0]).toMatchObject({ code: 'abc123', state: 'st-1' });
    expect(traktExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual(['exchanging', 'idle']);
    expect(replacedUrls).toHaveLength(1);
    const cleaned = new URL(replacedUrls[0] ?? '');
    expect(cleaned.searchParams.get('code')).toBeNull();
    expect(cleaned.searchParams.get('state')).toBeNull();
    expect(cleaned.searchParams.get('oauth')).toBeNull();

    reset();
    setProviderClientId('simkl', 'simkl-cid');
    stubWindow('http://localhost:8081/?oauth=simkl&code=c');
    await handleOAuthReturn(recordStatuses().setStatus);
    expect(simklExchangeCalls).toEqual([expect.objectContaining({ state: '' })]);
  });

  test('a ?oauth=hardcover return exchanges on Hardcover with its iss, never on Trakt or Simkl', async () => {
    stubWindow(
      'https://shinobu.glpecile.xyz/?oauth=hardcover&code=hc-code&state=st-9&iss=https%3A%2F%2Fapi.hardcover.app',
    );
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(hardcoverExchangeCalls).toEqual([
      {
        code: 'hc-code',
        state: 'st-9',
        iss: 'https://api.hardcover.app',
        redirectUri: 'https://shinobu.glpecile.xyz/?oauth=hardcover',
      },
    ]);
    expect(traktExchangeCalls).toHaveLength(0);
    expect(simklExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual(['exchanging', 'idle']);
    expect(replacedUrls).toEqual(['https://shinobu.glpecile.xyz/']);

    reset();
    stubWindow('http://localhost:8081/?oauth=hardcover&code=c');
    await handleOAuthReturn(recordStatuses().setStatus);
    expect(hardcoverExchangeCalls).toEqual([expect.objectContaining({ state: '' })]);
  });

  test('a connected Simkl, a missing client id or a bare marker never exchanges but still strips the URL', async () => {
    stubWindow('http://localhost:8081/?oauth=simkl&code=stale&state=st-3');
    setProviderClientId('simkl', 'simkl-cid');
    setProviderSession('simkl', { accessToken: 'existing', refreshToken: 'existing-rt' });
    const connected = recordStatuses();
    await handleOAuthReturn(connected.setStatus);
    expect(connected.statuses).toEqual([]);
    expect(replacedUrls).toHaveLength(1);

    reset();
    stubWindow('http://localhost:8081/?oauth=simkl&code=abc&state=st-4');
    delete process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID;
    const noClient = recordStatuses();
    await handleOAuthReturn(noClient.setStatus);
    expect(noClient.statuses).toEqual([]);

    reset();
    stubWindow('http://localhost:8081/?oauth=simkl');
    setProviderClientId('simkl', 'simkl-cid');
    const bare = recordStatuses();
    await handleOAuthReturn(bare.setStatus);
    expect(bare.statuses).toEqual([]);
    expect(replacedUrls).toEqual(['http://localhost:8081/']);

    const bareHardcover = recordStatuses();
    stubWindow('http://localhost:8081/?oauth=hardcover');
    await handleOAuthReturn(bareHardcover.setStatus);
    expect(bareHardcover.statuses).toEqual([]);

    expect(simklExchangeCalls).toHaveLength(0);
    expect(traktExchangeCalls).toHaveLength(0);
    expect(hardcoverExchangeCalls).toHaveLength(0);
  });

  test('a marked denial is an error that exchanges nothing and strips its detail', async () => {
    stubWindow('http://localhost:8081/?oauth=simkl&error=access_denied');
    setProviderClientId('simkl', 'simkl-cid');
    const simkl = recordStatuses();
    await handleOAuthReturn(simkl.setStatus);
    expect(simkl.statuses).toEqual(['error']);

    const hardcover = recordStatuses();
    stubWindow('http://localhost:8081/?oauth=hardcover&error=access_denied');
    await handleOAuthReturn(hardcover.setStatus);
    expect(hardcover.statuses).toEqual(['error']);

    replacedUrls.length = 0;
    stubWindow(
      'http://localhost:8081/?tab=diary&oauth=simkl&error=access_denied&error_description=no&state=s',
    );
    await handleOAuthReturn(recordStatuses().setStatus);
    expect(replacedUrls).toEqual(['http://localhost:8081/?tab=diary']);

    expect(simklExchangeCalls).toHaveLength(0);
    expect(traktExchangeCalls).toHaveLength(0);
    expect(hardcoverExchangeCalls).toHaveLength(0);
  });
});

describe('handleOAuthReturn — Trakt needs a pending flow (plan 007)', () => {
  test('an unmarked ?code= with the pending state exchanges on Trakt, even over a stored session', async () => {
    pendingTrakt('st-2');
    stubWindow('http://localhost:8081/?tab=diary&code=trakt-code&state=st-2');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(traktExchangeCalls).toHaveLength(1);
    expect(traktExchangeCalls[0]).toMatchObject({ code: 'trakt-code' });
    expect(simklExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual(['exchanging', 'idle']);
    expect(replacedUrls).toEqual(['http://localhost:8081/?tab=diary']);

    reset();
    pendingTrakt('st-9');
    setProviderSession('trakt', { accessToken: 'old' });
    stubWindow('http://localhost:8081/?code=fresh&state=st-9');
    await handleOAuthReturn(recordStatuses().setStatus);
    expect(traktExchangeCalls).toHaveLength(1);
  });

  test('a wrong state is an error; no pending flow or missing credentials never exchange', async () => {
    pendingTrakt('st-9');
    stubWindow('http://localhost:8081/?code=fresh&state=wrong');
    const wrong = recordStatuses();
    await handleOAuthReturn(wrong.setStatus);
    expect(wrong.statuses).toEqual(['error']);

    reset();
    setProviderClientId('trakt', 'trakt-cid');
    setProviderClientSecret('trakt', 'trakt-secret');
    stubWindow('http://localhost:8081/?code=stray');
    const stray = recordStatuses();
    await handleOAuthReturn(stray.setStatus);
    expect(stray.statuses).toEqual([]);

    reset();
    beginOAuthFlow('trakt', 'st-t');
    stubWindow('http://localhost:8081/?code=c&state=st-t');
    const noCredentials = recordStatuses();
    await handleOAuthReturn(noCredentials.setStatus);
    beginOAuthFlow('trakt', 'st-t');
    setProviderClientId('trakt', 'trakt-cid');
    await handleOAuthReturn(noCredentials.setStatus);
    expect(noCredentials.statuses).toEqual([]);

    expect(traktExchangeCalls).toHaveLength(0);
  });

  test('a plain visit keeps a pending flow, and a denial drops it', async () => {
    pendingTrakt();
    stubWindow('http://localhost:8081/?tab=diary');
    const plain = recordStatuses();
    await handleOAuthReturn(plain.setStatus);
    expect(plain.statuses).toEqual([]);
    expect(replacedUrls).toEqual([]);
    stubWindow('http://localhost:8081/?code=late&state=st-t');
    await handleOAuthReturn(plain.setStatus);
    expect(traktExchangeCalls).toEqual([{ code: 'late', redirectUri: expect.any(String) }]);

    reset();
    pendingTrakt();
    stubWindow('http://localhost:8081/?tab=diary&error=access_denied&state=st-t');
    const denied = recordStatuses();
    await handleOAuthReturn(denied.setStatus);
    expect(denied.statuses).toEqual(['error']);
    expect(replacedUrls).toEqual(['http://localhost:8081/?tab=diary']);
    stubWindow('http://localhost:8081/?code=late&state=st-t');
    await handleOAuthReturn(denied.setStatus);
    expect(traktExchangeCalls).toHaveLength(0);
  });
});

test('an AniList fragment wins before any code path and connects only with the pending state', async () => {
  beginOAuthFlow('anilist', 'st-a');
  stubWindow('http://localhost:8081/?tab=diary#state=st-a&access_token=tok&token_type=Bearer');
  const connected = recordStatuses();
  await handleOAuthReturn(connected.setStatus);
  expect(anilistRedirectCalls).toHaveLength(1);
  expect(simklExchangeCalls).toHaveLength(0);
  expect(traktExchangeCalls).toHaveLength(0);
  expect(connected.statuses).toEqual([]);
  expect(replacedUrls).toEqual(['http://localhost:8081/?tab=diary']);

  reset();
  stubWindow('http://localhost:8081/#access_token=tok&token_type=Bearer');
  const unasked = recordStatuses();
  await handleOAuthReturn(unasked.setStatus);
  expect(anilistRedirectCalls).toHaveLength(0);
  expect(unasked.statuses).toEqual([]);
  expect(replacedUrls).toHaveLength(1);

  reset();
  beginOAuthFlow('anilist', 'st-a');
  stubWindow('http://localhost:8081/#access_token=tok&token_type=Bearer');
  const stateless = recordStatuses();
  await handleOAuthReturn(stateless.setStatus);
  expect(anilistRedirectCalls).toHaveLength(0);
  expect(stateless.statuses).toEqual(['error']);

  reset();
  anilistConnects = false;
  beginOAuthFlow('anilist', 'st-a');
  stubWindow('http://localhost:8081/#access_token=tok&state=st-a');
  const rejected = recordStatuses();
  await handleOAuthReturn(rejected.setStatus);
  expect(rejected.statuses).toEqual(['error']);
});

test('a failed exchange reports an error on every code path', async () => {
  exchangeFails = true;
  const statuses: string[][] = [];
  const warn = spyOn(console, 'warn').mockImplementation(() => {});
  try {
    for (const href of [
      'http://localhost:8081/?code=c&state=st-t',
      'http://localhost:8081/?oauth=simkl&code=c&state=s',
      'http://localhost:8081/?oauth=hardcover&code=c&state=s',
    ]) {
      pendingTrakt();
      setProviderClientId('simkl', 'simkl-cid');
      stubWindow(href);
      const recorded = recordStatuses();
      await handleOAuthReturn(recorded.setStatus);
      statuses.push(recorded.statuses);
    }
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      'Trakt OAuth code exchange failed',
      'Simkl OAuth code exchange failed',
      'Hardcover OAuth code exchange failed',
    ]);
  } finally {
    warn.mockRestore();
  }
  expect(statuses).toEqual([
    ['exchanging', 'error'],
    ['exchanging', 'error'],
    ['exchanging', 'error'],
  ]);
});
