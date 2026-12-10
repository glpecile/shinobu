import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { ProviderSession } from '@/types/session';
import type { SimklDeps } from './deps';
import { revokeSimklSession, simklAuthedHttp } from './session';

const LIVE: ProviderSession = {
  accessToken: 'at-old',
  refreshToken: 'rt-1',
  expiresAt: Date.now() + 3_600_000,
};

function makeDeps(
  initial: ProviderSession | null,
  handler: (url: URL, init?: RequestInit) => Response | Promise<Response>,
) {
  let stored = initial;
  const calls: { url: URL; init?: RequestInit }[] = [];
  const deps: SimklDeps = {
    clientId: 'cid-v2',
    fetch: async (input, init) => {
      const url = new URL(String(input));
      calls.push({ url, init });
      return handler(url, init);
    },
    tokens: {
      get: () => stored,
      set: (session) => {
        stored = session;
      },
      clear: () => {
        stored = null;
      },
    },
  };
  return { deps, calls, stored: () => stored };
}

const bearer = (init?: RequestInit) =>
  (init?.headers as Record<string, string> | undefined)?.Authorization;

const grant = (accessToken: string) =>
  Response.json({ access_token: accessToken, refresh_token: 'rt-1', expires_in: 604800 });

describe('simklAuthedHttp', () => {
  test('an expired token refreshes before the request', async () => {
    const { deps, calls, stored } = makeDeps({ ...LIVE, expiresAt: Date.now() - 1 }, (url) =>
      url.pathname === '/oauth2/token' ? grant('at-new') : Response.json({ ok: true }),
    );
    await Effect.runPromise(simklAuthedHttp(deps, '/sync/activities'));
    expect(calls.map(({ url }) => url.pathname)).toEqual(['/oauth2/token', '/sync/activities']);
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'rt-1',
      client_id: 'cid-v2',
    });
    expect(bearer(calls[1]!.init)).toBe('Bearer at-new');
    expect(stored()).toMatchObject({ accessToken: 'at-new', refreshToken: 'rt-1' });
  });

  test('concurrent 401s share one refresh, then each retries with the new token', async () => {
    const { deps, calls } = makeDeps(LIVE, (url, init) => {
      if (url.pathname === '/oauth2/token') return grant('at-new');
      return bearer(init) === 'Bearer at-old'
        ? new Response(null, { status: 401 })
        : Response.json({ ok: true });
    });
    await Effect.runPromise(
      Effect.all([simklAuthedHttp(deps, '/a'), simklAuthedHttp(deps, '/b')], {
        concurrency: 'unbounded',
      }),
    );
    expect(calls.filter(({ url }) => url.pathname === '/oauth2/token')).toHaveLength(1);
    const retried = calls.filter(({ init }) => bearer(init) === 'Bearer at-new');
    expect(retried.map(({ url }) => url.pathname).sort()).toEqual(['/a', '/b']);
  });

  test('a refused refresh keeps the session, marks it for reconnect and fails as dead', async () => {
    const { deps, stored } = makeDeps(LIVE, (url) =>
      url.pathname === '/oauth2/token'
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : new Response(null, { status: 401 }),
    );
    const error = await Effect.runPromise(Effect.flip(simklAuthedHttp(deps, '/sync/activities')));
    expect(error).toMatchObject({ _tag: 'ProviderAuthError', refreshFailed: true });
    expect(stored()).toMatchObject({ accessToken: 'at-old', reconnectNeeded: true });
  });

  test('a refresh that fails on the network leaves the session usable', async () => {
    const { deps, stored } = makeDeps(LIVE, (url) =>
      url.pathname === '/oauth2/token'
        ? new Response(null, { status: 503 })
        : new Response(null, { status: 401 }),
    );
    const error = await Effect.runPromise(Effect.flip(simklAuthedHttp(deps, '/sync/activities')));
    expect(error._tag).toBe('ProviderNetworkError');
    expect(stored()?.reconnectNeeded).toBeUndefined();
  });

  test('a V1 session is never sent with the V2 client id', async () => {
    const v1 = { accessToken: 'v1-token' };
    const authed = makeDeps(v1, () => Response.json({}));
    const error = await Effect.runPromise(
      Effect.flip(simklAuthedHttp(authed.deps, '/sync/activities')),
    );
    expect(error).toMatchObject({ _tag: 'ProviderAuthError', refreshFailed: true });
    expect(authed.calls).toHaveLength(0);
  });
});

describe('revokeSimklSession', () => {
  test('revokes the grant by its refresh token and accepts the empty 200', async () => {
    const { deps, calls } = makeDeps(LIVE, () => new Response(null, { status: 200 }));
    await Effect.runPromise(revokeSimklSession(deps, LIVE));
    expect(calls[0]!.url.pathname).toBe('/oauth2/revoke');
    expect(JSON.parse(String(calls[0]!.init?.body))).toEqual({
      client_id: 'cid-v2',
      token: 'rt-1',
    });
  });
});
