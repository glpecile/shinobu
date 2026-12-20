import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { TokenStore } from '@/lib/providers/token-store';
import type { ProviderSession } from '@/types/session';
import type { AniListDeps } from './deps';
import { ANILIST_REFERER, anilistAuthedRequest, anilistGraphQL } from './http';

function fakeTokens(overrides: Partial<TokenStore> = {}): TokenStore {
  return {
    get: () => ({ accessToken: 'tok' }),
    set: () => {},
    clear: () => {},
    ...overrides,
  };
}

function depsReplying(response: () => Response, tokens = fakeTokens()): AniListDeps {
  return { tokens, fetch: async () => response() };
}

function failureOf(deps: AniListDeps, request = anilistGraphQL, query = 'query { Viewer { id } }') {
  return Effect.runPromise(Effect.flip(request(deps, query)));
}

describe('anilistGraphQL error mapping', () => {
  test('maps each AniList failure shape to its typed error', async () => {
    const badRequest = await failureOf(
      depsReplying(() =>
        Response.json({ error: { status: 500, messages: ['Bad request'] } }, { status: 500 }),
      ),
    );
    expect(badRequest._tag).toBe('ProviderNetworkError');
    if (badRequest._tag === 'ProviderNetworkError') {
      expect(badRequest.retryable).toBe(false);
      expect(badRequest.status).toBe(500);
      expect(badRequest.message).toContain('Bad request');
    }

    const html = await failureOf(
      depsReplying(() => new Response('<html>Service unavailable</html>', { status: 503 })),
    );
    expect(html._tag).toBe('ProviderNetworkError');
    if (html._tag === 'ProviderNetworkError') expect(html.status).toBe(503);

    for (const body of [null, { errors: {} }]) {
      expect((await failureOf(depsReplying(() => Response.json(body))))._tag).toBe(
        'ProviderDecodeError',
      );
    }

    const unauthorized = await failureOf(depsReplying(() => new Response('', { status: 401 })));
    expect(unauthorized._tag).toBe('ProviderAuthError');
    expect(unauthorized._tag === 'ProviderAuthError' && unauthorized.refreshFailed).toBe(true);

    const invalidToken = await failureOf(
      depsReplying(() =>
        Response.json({ errors: [{ message: 'Invalid token', status: 400 }] }, { status: 400 }),
      ),
    );
    expect(invalidToken._tag).toBe('ProviderAuthError');

    const disabled = {
      errors: [
        {
          message: 'The AniList API has been temporarily disabled due to severe stability issues.',
          status: 403,
        },
      ],
      data: null,
    };
    const refused = await failureOf(depsReplying(() => Response.json(disabled, { status: 403 })));
    expect(refused._tag).toBe('ProviderNetworkError');
    if (refused._tag === 'ProviderNetworkError') {
      expect(refused.status).toBe(403);
      expect(refused.message).toContain('refused the request (HTTP 403)');
    }

    let calls = 0;
    let cleared = false;
    const disabledAs429 = await failureOf(
      depsReplying(
        () => {
          calls += 1;
          return Response.json(disabled, { status: 429 });
        },
        fakeTokens({
          clear: () => {
            cleared = true;
          },
        }),
      ),
      anilistAuthedRequest,
    );
    expect(disabledAs429._tag).toBe('ProviderNetworkError');
    if (disabledAs429._tag === 'ProviderNetworkError') {
      expect(disabledAs429.status).toBe(429);
      expect(disabledAs429.message).toContain('temporarily disabled');
      expect(disabledAs429.message).not.toContain('rate limited');
    }
    expect(calls).toBe(1);
    expect(cleared).toBe(false);

    const partial = await failureOf(
      depsReplying(() =>
        Response.json({
          data: null,
          errors: [
            { message: 'Not Found.', status: 404 },
            { message: null, status: null },
          ],
        }),
      ),
    );
    expect(partial.message).toContain('Not Found.; unknown');
  });

  test('a long Retry-After or a cooldown fails without spending more requests', async () => {
    let calls = 0;
    const longWait = await failureOf(
      depsReplying(() => {
        calls += 1;
        return new Response('', {
          status: 429,
          headers: { 'Retry-After': '30' },
        });
      }),
      anilistAuthedRequest,
    );
    expect(calls).toBe(1);
    expect(longWait._tag).toBe('ProviderRateLimitError');
    expect(longWait._tag === 'ProviderRateLimitError' && longWait.retryAfterMs).toBe(30_000);

    for (const headers of [
      { 'X-RateLimit-Reset': String(Math.ceil(Date.now() / 1000) + 60) },
      {} as Record<string, string>,
    ]) {
      let cooldownCalls = 0;
      const deps = depsReplying(() => {
        cooldownCalls++;
        return new Response('', { status: 429, headers });
      });
      const error = await failureOf(deps, anilistGraphQL, '{ X }');
      expect(error._tag).toBe('ProviderRateLimitError');
      if (error._tag === 'ProviderRateLimitError')
        expect(error.retryAfterMs).toBeGreaterThan(55_000);
      await failureOf(deps, anilistGraphQL, '{ Y }');
      await failureOf(deps, anilistAuthedRequest);
      expect(cooldownCalls).toBe(1);
    }
  }, 10_000);
});

describe('anilistAuthedRequest', () => {
  test('sends the Referer, clears the session on auth failure, and needs a stored session', async () => {
    let sent: RequestInit | undefined;
    await Effect.runPromise(
      anilistGraphQL(
        {
          tokens: fakeTokens(),
          fetch: async (_url, init) => {
            sent = init;
            return Response.json({ data: { Media: { id: 1 } }, errors: null });
          },
        },
        '{ Media(id: 1) { id } }',
      ),
    );
    expect(new Headers(sent?.headers).get('Referer')).toBe(ANILIST_REFERER);

    let cleared = false;
    const tokens = fakeTokens({
      clear: () => {
        cleared = true;
      },
    });
    await failureOf(
      depsReplying(() => new Response('', { status: 401 }), tokens),
      anilistAuthedRequest,
    );
    expect(cleared).toBe(true);

    let fetched = false;
    await failureOf(
      {
        tokens: fakeTokens({ get: () => null }),
        fetch: async () => {
          fetched = true;
          return Response.json({ data: {} });
        },
      },
      anilistAuthedRequest,
    );
    expect(fetched).toBe(false);
  });

  test('a refused token does not clear the session a reconnect stored meanwhile', async () => {
    let session: ProviderSession | null = { accessToken: 'old' };
    const tokens: TokenStore = {
      get: () => session,
      set: () => {},
      clear: () => {
        session = null;
      },
    };
    await failureOf(
      depsReplying(() => {
        session = { accessToken: 'new' };
        return new Response('', { status: 401 });
      }, tokens),
      anilistAuthedRequest,
    );
    expect(tokens.get()).toEqual({ accessToken: 'new' });
  });

  test('a rate-limited call retries once after the advertised delay', async () => {
    let calls = 0;
    const deps = depsReplying(() => {
      calls += 1;
      return calls === 1
        ? new Response('', { status: 429, headers: { 'Retry-After': '0.01' } })
        : Response.json({ data: { ok: true } });
    });
    const result = await Effect.runPromise(
      anilistAuthedRequest<{ ok: boolean }>(deps, 'query { X }'),
    );
    expect(result.ok).toBe(true);
    expect(calls).toBe(2);
  });
});
