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

  test('two tabs that refresh the same grant at once both send their request', async () => {
    const tabs = makeDeps({ ...LIVE, expiresAt: 0 }, async (url) => {
      if (url.pathname !== '/oauth2/token') return Response.json({ ok: true });
      const token = `at-${tabs.calls.length}`;
      await Bun.sleep(0);
      return grant(token);
    });
    const otherTab: SimklDeps = { ...tabs.deps, tokens: { ...tabs.deps.tokens } };

    const results = await Promise.all(
      [tabs.deps, otherTab].map((deps) =>
        Effect.runPromise(Effect.result(simklAuthedHttp(deps, '/sync/activities'))),
      ),
    );

    expect(results.map((result) => result._tag)).toEqual(['Success', 'Success']);
    expect(tabs.stored()).toMatchObject({ accessToken: 'at-2', refreshToken: 'rt-1' });
  });

  test('an account switch mid-request never lets the old grant refresh, retry or restore', async () => {
    for (const change of ['disconnect', 'reconnect'] as const) {
      const started = Promise.withResolvers<void>();
      const response = Promise.withResolvers<Response>();
      const { deps, calls, stored } = makeDeps({ ...LIVE, expiresAt: 0 }, (url) => {
        if (url.pathname === '/oauth2/token') {
          started.resolve();
          return response.promise;
        }
        return Response.json({ ok: true });
      });
      const request = Effect.runPromise(Effect.flip(simklAuthedHttp(deps, '/sync/activities')));
      await started.promise;
      const replacement = { accessToken: 'other-account', refreshToken: 'other-refresh' };
      if (change === 'disconnect') deps.tokens.clear();
      else deps.tokens.set(replacement);
      response.resolve(grant('at-new'));

      expect(await request).toMatchObject({ _tag: 'ProviderAuthError', refreshFailed: true });
      expect(stored()).toEqual(change === 'disconnect' ? null : replacement);
      expect(calls.map(({ url }) => url.pathname)).toEqual(['/oauth2/token']);
    }

    {
      const started = Promise.withResolvers<void>();
      const response = Promise.withResolvers<Response>();
      const { deps, calls, stored } = makeDeps(LIVE, () => {
        started.resolve();
        return response.promise;
      });
      const request = Effect.runPromise(
        Effect.flip(
          simklAuthedHttp(deps, '/sync/history', {
            method: 'POST',
            body: { movies: [] },
          }),
        ),
      );
      await started.promise;
      const replacement = { accessToken: 'other-account', refreshToken: 'other-refresh' };
      deps.tokens.set(replacement);
      response.resolve(new Response(null, { status: 401 }));

      expect(await request).toMatchObject({ _tag: 'ProviderAuthError', refreshFailed: true });
      expect(stored()).toEqual(replacement);
      expect(calls).toHaveLength(1);
      expect(bearer(calls[0]!.init)).toBe('Bearer at-old');
    }

    const started = Promise.withResolvers<void>();
    const oldResponse = Promise.withResolvers<Response>();
    const { deps, calls, stored } = makeDeps({ ...LIVE, expiresAt: 0 }, (url, init) => {
      if (url.pathname !== '/oauth2/token') return Response.json({ ok: true });
      if (JSON.parse(String(init?.body)).refresh_token === 'rt-1') {
        started.resolve();
        return oldResponse.promise;
      }
      return Response.json({
        access_token: 'other-fresh',
        refresh_token: 'other-refresh',
        expires_in: 604800,
      });
    });
    const oldRequest = Effect.runPromise(Effect.flip(simklAuthedHttp(deps, '/old')));
    await started.promise;
    deps.tokens.set({ accessToken: 'other-account', refreshToken: 'other-refresh', expiresAt: 0 });

    await Effect.runPromise(simklAuthedHttp(deps, '/new'));
    oldResponse.resolve(grant('old-late'));

    expect(await oldRequest).toMatchObject({ _tag: 'ProviderAuthError', refreshFailed: true });
    expect(stored()).toMatchObject({ accessToken: 'other-fresh', refreshToken: 'other-refresh' });
    expect(calls.map(({ url }) => url.pathname)).toEqual([
      '/oauth2/token',
      '/oauth2/token',
      '/new',
    ]);
    expect(bearer(calls[2]!.init)).toBe('Bearer other-fresh');
  });

  test('a refused refresh marks reconnect, a network failure keeps the session usable, a V1 session never sends', async () => {
    const refused = makeDeps(LIVE, (url) =>
      url.pathname === '/oauth2/token'
        ? Response.json({ error: 'invalid_grant' }, { status: 400 })
        : new Response(null, { status: 401 }),
    );
    const refusedError = await Effect.runPromise(
      Effect.flip(simklAuthedHttp(refused.deps, '/sync/activities')),
    );
    expect(refusedError).toMatchObject({ _tag: 'ProviderAuthError', refreshFailed: true });
    expect(refused.stored()).toMatchObject({ accessToken: 'at-old', reconnectNeeded: true });

    const offline = makeDeps(LIVE, (url) =>
      url.pathname === '/oauth2/token'
        ? new Response(null, { status: 503 })
        : new Response(null, { status: 401 }),
    );
    const offlineError = await Effect.runPromise(
      Effect.flip(simklAuthedHttp(offline.deps, '/sync/activities')),
    );
    expect(offlineError._tag).toBe('ProviderNetworkError');
    expect(offline.stored()?.reconnectNeeded).toBeUndefined();

    const v1 = makeDeps({ accessToken: 'v1-token' }, () => Response.json({}));
    const v1Error = await Effect.runPromise(
      Effect.flip(simklAuthedHttp(v1.deps, '/sync/activities')),
    );
    expect(v1Error).toMatchObject({ _tag: 'ProviderAuthError', refreshFailed: true });
    expect(v1.calls).toHaveLength(0);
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
