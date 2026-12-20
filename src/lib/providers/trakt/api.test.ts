import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';
import * as Result from 'effect/Result';

import type { ProviderSession } from '@/types/session';
import { traktAuthedRequest } from './api';
import { tmdbRequest } from '@/lib/providers/tmdb/api';
import type { TokenStore } from '@/lib/providers/token-store';
import type { TraktDeps } from './deps';

const STALE: ProviderSession = {
  accessToken: 'stale',
  refreshToken: 'r1',
  expiresAt: 0,
};

function fakeTokenStore(initial: ProviderSession | null): TokenStore {
  let current = initial;
  return {
    get: () => current,
    set: (session) => {
      current = session;
    },
    clear: () => {
      current = null;
    },
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

function authHeader(init?: RequestInit): string | undefined {
  return (init?.headers as Record<string, string> | undefined)?.Authorization;
}

/**
 * Deps where `/data` 401s on the stale token and succeeds on the refreshed
 * one, and the token grant is slow enough that concurrent 401s overlap it.
 * `refreshStatus` != 200 makes the grant itself fail.
 */
function raceDeps(options: { refreshStatus?: number } = {}) {
  const tokens = fakeTokenStore(STALE);
  let refreshCalls = 0;

  const deps: TraktDeps = {
    tokens,
    clientId: 'id',
    clientSecret: 'secret',
    refreshLock: (refresh) => refresh(),
    fetch: async (input, init) => {
      const path = new URL(String(input)).pathname;
      if (path === '/oauth/token') {
        refreshCalls += 1;
        await Bun.sleep(0);
        if (options.refreshStatus != null && options.refreshStatus !== 200) {
          return json({ error: 'invalid_grant' }, options.refreshStatus);
        }
        return json({
          access_token: `fresh-${refreshCalls}`,
          refresh_token: `r${refreshCalls + 1}`,
          expires_in: 3600,
          created_at: Math.floor(Date.now() / 1000),
        });
      }
      if (path === '/data') {
        return authHeader(init)?.startsWith('Bearer fresh-') ? json({ ok: true }) : json(null, 401);
      }
      throw new Error(`unexpected path ${path}`);
    },
  };

  return { deps, tokens, refreshCalls: () => refreshCalls };
}

function run(deps: TraktDeps, signal?: AbortSignal) {
  return Effect.runPromise(Effect.result(traktAuthedRequest<{ ok: boolean }>(deps, '/data')), {
    signal,
  });
}

test('trakt and tmdb surface a long Retry-After without retrying, and attach the HTTP status', async () => {
  for (const provider of ['trakt', 'tmdb'] as const) {
    let calls = 0;
    const { deps } = raceDeps();
    const request = (path: string) =>
      provider === 'trakt'
        ? traktAuthedRequest(deps, path)
        : tmdbRequest({ fetch: deps.fetch, token: 'test' }, path);

    deps.fetch = async () => {
      calls += 1;
      return new Response(null, { status: 429, headers: { 'Retry-After': '60' } });
    };
    const rateLimit = await Effect.runPromise(Effect.flip(request('/data')));
    expect(calls).toBe(1);
    expect(rateLimit._tag).toBe('ProviderRateLimitError');
    if (rateLimit._tag === 'ProviderRateLimitError') expect(rateLimit.retryAfterMs).toBe(60_000);

    deps.fetch = async () => new Response(null, { status: 404 });
    const network = await Effect.runPromise(Effect.flip(request('/missing')));
    expect(network._tag).toBe('ProviderNetworkError');
    if (network._tag === 'ProviderNetworkError') expect(network.status).toBe(404);
  }
});

describe('traktAuthedRequest refresh coalescing', () => {
  test('concurrent 401s share one token grant, a cancelled waiter does not cancel it, and a later expiry refreshes again', async () => {
    const { deps, tokens, refreshCalls } = raceDeps();

    const results = await Promise.all([run(deps), run(deps), run(deps)]);
    expect(refreshCalls()).toBe(1);
    for (const result of results) {
      expect(Result.isSuccess(result)).toBe(true);
    }
    expect(tokens.get()?.accessToken).toBe('fresh-1');

    tokens.set(STALE);
    expect(Result.isSuccess(await run(deps))).toBe(true);
    expect(refreshCalls()).toBe(2);

    const cancelCase = raceDeps();
    const fetch = cancelCase.deps.fetch;
    let grantStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      grantStarted = resolve;
    });
    cancelCase.deps.fetch = (input, init) => {
      if (String(input).includes('/oauth/token')) grantStarted();
      return fetch(input, init);
    };
    const controller = new AbortController();
    const cancelled = run(cancelCase.deps, controller.signal).catch(() => null);
    const surviving = run(cancelCase.deps);
    await started;
    controller.abort();
    expect(await cancelled).toBeNull();
    expect(Result.isSuccess(await surviving)).toBe(true);
    expect(cancelCase.refreshCalls()).toBe(1);
    expect(cancelCase.tokens.get()?.accessToken).toBe('fresh-1');
  });

  test('a definitively rejected refresh fails every waiter and clears once', async () => {
    const { deps, tokens, refreshCalls } = raceDeps({ refreshStatus: 401 });

    const results = await Promise.all([run(deps), run(deps)]);

    expect(refreshCalls()).toBe(1);
    for (const result of results) {
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.failure._tag).toBe('ProviderAuthError');
        expect(result.failure._tag === 'ProviderAuthError' && result.failure.refreshFailed).toBe(
          true,
        );
      }
    }
    expect(tokens.get()).toBeNull();
  });

  test('a refresh that settles after a disconnect or reconnect leaves the session as the user left it', async () => {
    const other: ProviderSession = { accessToken: 'other', refreshToken: 'other-refresh' };
    for (const refreshStatus of [200, 401]) {
      for (const change of ['disconnect', 'reconnect'] as const) {
        const { deps, tokens } = raceDeps({ refreshStatus });
        const { fetch } = deps;
        deps.fetch = (input, init) => {
          const response = fetch(input, init);
          if (String(input).includes('/oauth/token')) {
            if (change === 'disconnect') tokens.clear();
            else tokens.set(other);
          }
          return response;
        };

        expect(Result.isFailure(await run(deps))).toBe(true);
        expect(tokens.get()).toEqual(change === 'disconnect' ? null : other);
      }
    }
  });

  test('two tabs that share storage and the lock spend one refresh token and stay signed in', async () => {
    const tokens = fakeTokenStore(STALE);
    const spent: string[] = [];
    let held: Promise<unknown> = Promise.resolve();
    const tab = (): TraktDeps => ({
      ...raceDeps().deps,
      tokens: { ...tokens },
      refreshLock: (refresh) => {
        const next = held.then(refresh);
        held = next.catch(() => {});
        return next;
      },
      fetch: async (input, init) => {
        if (new URL(String(input)).pathname !== '/oauth/token') {
          return authHeader(init) === 'Bearer fresh' ? json({ ok: true }) : json(null, 401);
        }
        const { refresh_token: used } = JSON.parse(String(init?.body)) as { refresh_token: string };
        const reused = spent.includes(used);
        spent.push(used);
        // The refusal of a spent token arrives before the first tab's new token.
        await Bun.sleep(0);
        if (!reused) await Bun.sleep(0);
        return reused
          ? json({ error: 'invalid_grant' }, 401)
          : json({ access_token: 'fresh', refresh_token: 'r2', expires_in: 3600, created_at: 1 });
      },
    });

    const results = await Promise.all([run(tab()), run(tab())]);

    expect(results.map(Result.isSuccess)).toEqual([true, true]);
    expect(spent).toEqual(['r1']);
    expect(tokens.get()).toMatchObject({ accessToken: 'fresh', refreshToken: 'r2' });
  });
});

for (const status of [401, 429]) {
  test(`a ${status} cannot retry a write on a replacement account`, async () => {
    const { deps } = raceDeps();
    let epoch = 1;
    let calls = 0;
    deps.sessionEpoch = () => epoch;
    deps.fetch = async () => {
      calls++;
      epoch++;
      deps.tokens.set({ accessToken: 'replacement' });
      return new Response('{}', { status, headers: { 'Retry-After': '0' } });
    };
    const result = await Effect.runPromise(
      Effect.result(traktAuthedRequest(deps, '/data', { method: 'POST' })),
    );
    expect(Result.isFailure(result)).toBe(true);
    expect(calls).toBe(1);
  });
}
