import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, spyOn, test, type Mock } from 'bun:test';

// The redirect-uri modules read Metro's `__DEV__` global at import time; bun
// doesn't define it, so pin it before anything in the graph loads.
(globalThis as { __DEV__?: boolean }).__DEV__ = true;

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

beforeEach(() => {
  store.clear();
  traktExchangeCalls.length = 0;
  simklExchangeCalls.length = 0;
  anilistRedirectCalls.length = 0;
  hardcoverExchangeCalls.length = 0;
  replacedUrls.length = 0;
  exchangeFails = false;
  anilistConnects = true;
  process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID = ORIGINAL_SIMKL_ENV;
});

describe('handleOAuthReturn — Simkl marker routing (plan 0034 U5)', () => {
  test('a ?oauth=simkl return routes to the Simkl exchange, never Trakt', async () => {
    stubWindow('http://localhost:8081/?oauth=simkl&code=abc123&state=st-1');
    setProviderClientId('simkl', 'simkl-cid');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(simklExchangeCalls).toHaveLength(1);
    expect(simklExchangeCalls[0]).toMatchObject({ code: 'abc123', state: 'st-1' });
    expect(traktExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual(['exchanging', 'idle']);
  });

  test('the code, state and marker are stripped from web history on consumption', async () => {
    stubWindow('http://localhost:8081/?oauth=simkl&code=abc123&state=st-1');
    setProviderClientId('simkl', 'simkl-cid');

    await handleOAuthReturn(recordStatuses().setStatus);

    expect(replacedUrls).toHaveLength(1);
    const cleaned = new URL(replacedUrls[0] ?? '');
    expect(cleaned.searchParams.get('code')).toBeNull();
    expect(cleaned.searchParams.get('state')).toBeNull();
    expect(cleaned.searchParams.get('oauth')).toBeNull();
  });

  test('an unmarked ?code= return stays on the Trakt path (backward compat)', async () => {
    beginOAuthFlow('trakt', 'st-2');
    stubWindow('http://localhost:8081/?code=trakt-code&state=st-2');
    setProviderClientId('trakt', 'trakt-cid');
    setProviderClientSecret('trakt', 'trakt-secret');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(traktExchangeCalls).toHaveLength(1);
    expect(traktExchangeCalls[0]).toMatchObject({ code: 'trakt-code' });
    expect(simklExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual(['exchanging', 'idle']);
  });

  test('an already-connected Simkl skips the exchange but still consumes the code', async () => {
    stubWindow('http://localhost:8081/?oauth=simkl&code=stale&state=st-3');
    setProviderClientId('simkl', 'simkl-cid');
    setProviderSession('simkl', { accessToken: 'existing', refreshToken: 'existing-rt' });
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(simklExchangeCalls).toHaveLength(0);
    expect(traktExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual([]);
    // The single-use code must not survive in the address bar regardless.
    expect(replacedUrls).toHaveLength(1);
  });

  test('a marked return without a resolvable client id never exchanges', async () => {
    stubWindow('http://localhost:8081/?oauth=simkl&code=abc&state=st-4');
    delete process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID;
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(simklExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual([]);
  });

  test('a marked denial surfaces an error without touching either exchange', async () => {
    stubWindow('http://localhost:8081/?oauth=simkl&error=access_denied');
    setProviderClientId('simkl', 'simkl-cid');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(simklExchangeCalls).toHaveLength(0);
    expect(traktExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual(['error']);
  });

  test('a bare ?oauth=simkl visit (no code, no error) only strips the marker', async () => {
    stubWindow('http://localhost:8081/?oauth=simkl');
    setProviderClientId('simkl', 'simkl-cid');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(simklExchangeCalls).toHaveLength(0);
    expect(traktExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual([]);
    expect(replacedUrls).toEqual(['http://localhost:8081/']);
  });

  test('an AniList fragment return still wins before either code path', async () => {
    beginOAuthFlow('anilist', 'st-a');
    stubWindow('http://localhost:8081/#access_token=tok&token_type=Bearer&state=st-a');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(anilistRedirectCalls).toHaveLength(1);
    expect(simklExchangeCalls).toHaveLength(0);
    expect(traktExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual([]);
  });
});

describe('handleOAuthReturn — Hardcover marker routing', () => {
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
  });
});

describe('handleOAuthReturn — web returns need a pending flow (plan 007)', () => {
  test('an AniList fragment with no pending flow is stripped and ignored', async () => {
    stubWindow('http://localhost:8081/#access_token=tok&token_type=Bearer');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(anilistRedirectCalls).toHaveLength(0);
    expect(statuses).toEqual([]);
    expect(replacedUrls).toHaveLength(1);
  });

  test('an AniList fragment missing the pending state is an error', async () => {
    beginOAuthFlow('anilist', 'st-a');
    stubWindow('http://localhost:8081/#access_token=tok&token_type=Bearer');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(anilistRedirectCalls).toHaveLength(0);
    expect(statuses).toEqual(['error']);
  });

  test('a pending Trakt flow exchanges over a stored session (reconnect)', async () => {
    beginOAuthFlow('trakt', 'st-9');
    setProviderSession('trakt', { accessToken: 'old' });
    setProviderClientId('trakt', 'trakt-cid');
    setProviderClientSecret('trakt', 'trakt-secret');
    stubWindow('http://localhost:8081/?code=fresh&state=st-9');

    await handleOAuthReturn(recordStatuses().setStatus);

    expect(traktExchangeCalls).toHaveLength(1);
  });

  test('a Trakt return whose state differs from the pending one is an error', async () => {
    beginOAuthFlow('trakt', 'st-9');
    setProviderClientId('trakt', 'trakt-cid');
    setProviderClientSecret('trakt', 'trakt-secret');
    stubWindow('http://localhost:8081/?code=fresh&state=wrong');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(traktExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual(['error']);
  });

  test('a Trakt code with no pending flow never exchanges', async () => {
    setProviderClientId('trakt', 'trakt-cid');
    setProviderClientSecret('trakt', 'trakt-secret');
    stubWindow('http://localhost:8081/?code=stray');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(traktExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual([]);
  });
});

describe('handleOAuthReturn — failures and edges', () => {
  let warn: Mock<typeof console.warn>;
  beforeAll(() => {
    warn = spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockClear());
  afterAll(() => warn.mockRestore());

  function pendingTrakt(state = 'st-t') {
    beginOAuthFlow('trakt', state);
    setProviderClientId('trakt', 'trakt-cid');
    setProviderClientSecret('trakt', 'trakt-secret');
  }

  test('a plain visit touches nothing and keeps a pending Trakt flow', async () => {
    pendingTrakt();
    stubWindow('http://localhost:8081/?tab=diary');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(statuses).toEqual([]);
    expect(replacedUrls).toEqual([]);
    stubWindow('http://localhost:8081/?code=late&state=st-t');
    await handleOAuthReturn(setStatus);
    expect(traktExchangeCalls).toEqual([{ code: 'late', redirectUri: expect.any(String) }]);
  });

  test('a Trakt denial is an error, strips the return and drops the pending flow', async () => {
    pendingTrakt();
    stubWindow('http://localhost:8081/?tab=diary&error=access_denied&state=st-t');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(statuses).toEqual(['error']);
    expect(replacedUrls).toEqual(['http://localhost:8081/?tab=diary']);
    stubWindow('http://localhost:8081/?code=late&state=st-t');
    await handleOAuthReturn(setStatus);
    expect(traktExchangeCalls).toHaveLength(0);
  });

  test('a Trakt code strips code and state from history', async () => {
    pendingTrakt();
    stubWindow('http://localhost:8081/?tab=diary&code=c&state=st-t');

    await handleOAuthReturn(recordStatuses().setStatus);

    expect(replacedUrls).toEqual(['http://localhost:8081/?tab=diary']);
  });

  test('Trakt never exchanges without both its client id and secret', async () => {
    beginOAuthFlow('trakt', 'st-t');
    stubWindow('http://localhost:8081/?code=c&state=st-t');
    const { statuses, setStatus } = recordStatuses();
    await handleOAuthReturn(setStatus);

    beginOAuthFlow('trakt', 'st-t');
    setProviderClientId('trakt', 'trakt-cid');
    await handleOAuthReturn(setStatus);

    expect(traktExchangeCalls).toHaveLength(0);
    expect(statuses).toEqual([]);
  });

  test('a failed exchange reports an error on every code path', async () => {
    exchangeFails = true;
    const statuses: string[][] = [];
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
    expect(statuses).toEqual([
      ['exchanging', 'error'],
      ['exchanging', 'error'],
      ['exchanging', 'error'],
    ]);
    expect(warn.mock.calls.map(([message]) => message)).toEqual([
      'Trakt OAuth code exchange failed',
      'Simkl OAuth code exchange failed',
      'Hardcover OAuth code exchange failed',
    ]);
  });

  test('a marked return without a state sends an empty one', async () => {
    setProviderClientId('simkl', 'simkl-cid');
    stubWindow('http://localhost:8081/?oauth=simkl&code=c');
    await handleOAuthReturn(recordStatuses().setStatus);
    stubWindow('http://localhost:8081/?oauth=hardcover&code=c');
    await handleOAuthReturn(recordStatuses().setStatus);

    expect(simklExchangeCalls).toEqual([expect.objectContaining({ state: '' })]);
    expect(hardcoverExchangeCalls).toEqual([expect.objectContaining({ state: '' })]);
  });

  test('a marked denial strips its error detail from history', async () => {
    stubWindow(
      'http://localhost:8081/?tab=diary&oauth=simkl&error=access_denied&error_description=no&state=s',
    );
    await handleOAuthReturn(recordStatuses().setStatus);

    expect(replacedUrls).toEqual(['http://localhost:8081/?tab=diary']);
  });

  test('a Hardcover denial is an error and a bare marker does nothing', async () => {
    const denied = recordStatuses();
    stubWindow('http://localhost:8081/?oauth=hardcover&error=access_denied');
    await handleOAuthReturn(denied.setStatus);
    const bare = recordStatuses();
    stubWindow('http://localhost:8081/?oauth=hardcover');
    await handleOAuthReturn(bare.setStatus);

    expect(denied.statuses).toEqual(['error']);
    expect(bare.statuses).toEqual([]);
    expect(hardcoverExchangeCalls).toHaveLength(0);
  });

  test('an AniList fragment reads its state from any position and clears the hash', async () => {
    beginOAuthFlow('anilist', 'st-a');
    stubWindow('http://localhost:8081/?tab=diary#state=st-a&access_token=tok');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(anilistRedirectCalls).toHaveLength(1);
    expect(statuses).toEqual([]);
    expect(replacedUrls).toEqual(['http://localhost:8081/?tab=diary']);
  });

  test('an AniList token the store rejects is an error', async () => {
    anilistConnects = false;
    beginOAuthFlow('anilist', 'st-a');
    stubWindow('http://localhost:8081/#access_token=tok&state=st-a');
    const { statuses, setStatus } = recordStatuses();

    await handleOAuthReturn(setStatus);

    expect(statuses).toEqual(['error']);
  });
});
