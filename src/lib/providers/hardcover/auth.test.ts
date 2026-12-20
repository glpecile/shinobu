import { beforeEach, describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { TokenStore } from '@/lib/providers/token-store';
import type { AuthFlow, AuthFlowStore } from '@/lib/providers/auth-flow';
import type { ProviderSession } from '@/types/session';

let flow: AuthFlow | null = null;
const flows: AuthFlowStore = {
  get: () => flow,
  set: (next) => {
    flow = next;
  },
  clear: () => {
    flow = null;
  },
};

const { coalescedRefreshSession, exchangeHardcoverCode } = await import('./auth');
const { beginHardcoverAuthFlow } = await import('./authorize');
const { HARDCOVER_GRAPHQL_URL, HARDCOVER_ISSUER, HARDCOVER_SCOPES, HARDCOVER_TOKEN_URL } =
  await import('./config');
const { hardcoverRequest } = await import('./http');
type HardcoverDeps = import('./deps').HardcoverDeps;

const REDIRECT = 'shinobu://redirect';
const STORED: ProviderSession = { accessToken: 'at-1', refreshToken: 'rt-1', expiresAt: 1 };

/** A session slot two stores can share, as two tabs share `localStorage`. */
function makeStore(slot: { session: ProviderSession | null }): TokenStore {
  return {
    get: () => slot.session,
    set: (session) => {
      slot.session = session;
    },
    clear: () => {
      slot.session = null;
    },
  };
}

interface Call {
  url: string;
  body: URLSearchParams;
  authorization: string | null;
}

function makeDeps(
  respond: (call: Call) => Response | Promise<Response>,
  slot: { session: ProviderSession | null } = { session: { ...STORED } },
  refreshLock: HardcoverDeps['refreshLock'] = (run) => run(),
) {
  const calls: Call[] = [];
  const deps: HardcoverDeps = {
    clientId: 'cid',
    tokens: makeStore(slot),
    refreshLock,
    fetch: async (input, init) => {
      const call: Call = {
        url: String(input),
        body: new URLSearchParams(String(init?.body ?? '')),
        authorization: new Headers(init?.headers).get('Authorization'),
      };
      calls.push(call);
      return respond(call);
    },
  };
  const tokenCalls = () => calls.filter((call) => call.url === HARDCOVER_TOKEN_URL);
  return { deps, calls, slot, tokenCalls };
}

const rotated = (n: number) =>
  Response.json({ access_token: `at-${n}`, refresh_token: `rt-${n}`, expires_in: 604800 });

/** `at-1` has expired. Each grant rotates, on a slow token endpoint, and GraphQL takes only the newest token. */
function rotatingServer() {
  let generation = 1;
  return async (call: Call): Promise<Response> => {
    if (call.url === HARDCOVER_TOKEN_URL) {
      await Bun.sleep(0);
      generation += 1;
      return rotated(generation);
    }
    return generation > 1 && call.authorization === `Bearer at-${generation}`
      ? Response.json({ data: { ok: true } })
      : Response.json({ error: 'invalid_token' }, { status: 401 });
  };
}

beforeEach(() => flows.clear());

describe('exchangeHardcoverCode', () => {
  test('exchanges the code with the PKCE verifier, and a redirect from another issuer never sends it', async () => {
    const foreign = makeDeps(() => rotated(2), { session: null });
    const foreignUrl = new URL(
      await beginHardcoverAuthFlow(flows, { clientId: 'cid', redirectUri: REDIRECT }),
    );
    const refused = await Effect.runPromise(
      Effect.result(
        exchangeHardcoverCode(foreign.deps, flows, {
          code: 'code-1',
          state: foreignUrl.searchParams.get('state') ?? '',
          iss: null,
          redirectUri: REDIRECT,
        }),
      ),
    );
    expect(refused._tag).toBe('Failure');
    expect(foreign.calls).toHaveLength(0);

    const { deps, calls, slot } = makeDeps(() => rotated(2), { session: null });
    const url = new URL(
      await beginHardcoverAuthFlow(flows, { clientId: 'cid', redirectUri: REDIRECT }),
    );
    const flow = flows.get();

    await Effect.runPromise(
      exchangeHardcoverCode(deps, flows, {
        code: 'code-1',
        state: url.searchParams.get('state') ?? '',
        iss: HARDCOVER_ISSUER,
        redirectUri: REDIRECT,
      }),
    );

    expect(Object.fromEntries(calls[0]?.body ?? [])).toEqual({
      grant_type: 'authorization_code',
      code: 'code-1',
      redirect_uri: REDIRECT,
      client_id: 'cid',
      code_verifier: flow?.verifier ?? '',
    });
    expect(slot.session).toMatchObject({
      accessToken: 'at-2',
      refreshToken: 'rt-2',
      scopes: [...HARDCOVER_SCOPES],
    });
    expect(flows.get()).toBeNull();
  });
});

describe('token refresh', () => {
  test('concurrent 401s in one tab, or in two tabs sharing storage and the lock, spend one refresh token', async () => {
    const { deps, tokenCalls, slot } = makeDeps(rotatingServer(), {
      session: { ...STORED, scopes: ['read:library'] },
    });

    const results = await Promise.all([
      Effect.runPromise(hardcoverRequest(deps, 'query A { a }')),
      Effect.runPromise(hardcoverRequest(deps, 'query B { b }')),
    ]);

    expect(results).toEqual([{ ok: true }, { ok: true }]);
    expect(tokenCalls()).toHaveLength(1);
    expect(tokenCalls()[0]?.body.get('refresh_token')).toBe('rt-1');
    expect(slot.session).toMatchObject({
      accessToken: 'at-2',
      refreshToken: 'rt-2',
      scopes: ['read:library'],
    });

    const shared = { session: { ...STORED } as ProviderSession | null };
    let held: Promise<unknown> = Promise.resolve();
    const lock: HardcoverDeps['refreshLock'] = (run) => {
      const next = held.then(run);
      held = next.catch(() => {});
      return next;
    };
    const server = rotatingServer();
    const tabA = makeDeps(server, shared, lock);
    const tabB = makeDeps(server, shared, lock);

    const sessions = await Promise.all([
      Effect.runPromise(coalescedRefreshSession(tabA.deps, 'at-1')),
      Effect.runPromise(coalescedRefreshSession(tabB.deps, 'at-1')),
    ]);

    expect(tabA.tokenCalls().length + tabB.tokenCalls().length).toBe(1);
    expect(sessions.map((session) => session.accessToken)).toEqual(['at-2', 'at-2']);
  });

  test('a refused, unanswered or rate-limited refresh keeps the session and stops calling Hardcover', async () => {
    const refused = makeDeps((call) =>
      call.url === HARDCOVER_GRAPHQL_URL
        ? Response.json({ error: 'invalid_token' }, { status: 401 })
        : Response.json({ error: 'invalid_grant' }, { status: 400 }),
    );
    const refusedFirst = await Effect.runPromise(
      Effect.result(hardcoverRequest(refused.deps, 'query A { a }')),
    );
    const callsAfterFirst = refused.calls.length;
    const refusedSecond = await Effect.runPromise(
      Effect.result(hardcoverRequest(refused.deps, 'query A { a }')),
    );
    for (const result of [refusedFirst, refusedSecond]) {
      expect(result).toMatchObject({
        _tag: 'Failure',
        failure: { _tag: 'ProviderAuthError', refreshFailed: true },
      });
    }
    expect(refused.slot.session).toEqual({ ...STORED, reconnectNeeded: true });
    expect(refused.calls).toHaveLength(callsAfterFirst);

    const unanswered = makeDeps((call) => {
      if (call.url === HARDCOVER_TOKEN_URL) throw new TypeError('Network request failed');
      return Response.json({ error: 'invalid_token' }, { status: 401 });
    });
    const lostFirst = await Effect.runPromise(
      Effect.result(hardcoverRequest(unanswered.deps, 'query A { a }')),
    );
    const lostSecond = await Effect.runPromise(
      Effect.result(hardcoverRequest(unanswered.deps, 'query A { a }')),
    );
    expect(lostFirst).toMatchObject({
      _tag: 'Failure',
      failure: { _tag: 'ProviderNetworkError', retryable: false },
    });
    expect(lostSecond).toMatchObject({
      _tag: 'Failure',
      failure: { _tag: 'ProviderAuthError', refreshFailed: true },
    });
    expect(unanswered.tokenCalls()).toHaveLength(1);
    expect(unanswered.slot.session).toEqual({ ...STORED, reconnectNeeded: true });

    const limited = makeDeps(() => new Response('', { status: 429 }));
    const limitedFirst = await Effect.runPromise(
      Effect.result(coalescedRefreshSession(limited.deps, 'at-1')),
    );
    const limitedSecond = await Effect.runPromise(
      Effect.result(coalescedRefreshSession(limited.deps, 'at-1')),
    );
    expect(limitedFirst).toMatchObject({ _tag: 'Failure', failure: { retryAfterMs: 60_000 } });
    expect(limitedSecond).toMatchObject({
      _tag: 'Failure',
      failure: { _tag: 'ProviderRateLimitError' },
    });
    expect(limited.tokenCalls()).toHaveLength(1);
    expect(limited.slot.session).toEqual(STORED);
  });

  test('a refresh that settles after a disconnect or reconnect leaves the session as the user left it', async () => {
    const other: ProviderSession = { accessToken: 'other', refreshToken: 'other-refresh' };
    for (const answer of [
      () => rotated(2),
      () => Response.json({ error: 'invalid_grant' }, { status: 400 }),
    ]) {
      for (const session of [null, other]) {
        const { deps, slot } = makeDeps(() => {
          slot.session = session;
          return answer();
        });

        const result = await Effect.runPromise(
          Effect.result(coalescedRefreshSession(deps, 'at-1')),
        );

        expect(result).toMatchObject({
          _tag: 'Failure',
          failure: { _tag: 'ProviderAuthError', refreshFailed: true },
        });
        expect(slot.session).toEqual(session);
      }
    }
  });
});

describe('a refused scope', () => {
  test('a 403 insufficient_scope drops the named scope, keeps the session and refreshes nothing', async () => {
    const { deps, tokenCalls, slot } = makeDeps(
      () => Response.json({ error: 'insufficient_scope', scope: 'write:lists' }, { status: 403 }),
      { session: { ...STORED, scopes: ['read:library', 'read:lists', 'write:lists'] } },
    );

    const result = await Effect.runPromise(Effect.result(hardcoverRequest(deps, 'query A { a }')));

    expect(result).toMatchObject({
      _tag: 'Failure',
      failure: { _tag: 'ProviderNetworkError', status: 403, retryable: false },
    });
    expect(slot.session).toEqual({ ...STORED, scopes: ['read:library', 'read:lists'] });
    expect(tokenCalls()).toHaveLength(0);
  });
});
