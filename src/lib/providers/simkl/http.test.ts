import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { SimklDeps } from './deps';
import { simklHttp } from './http';

interface RecordedCall {
  url: URL;
  init?: RequestInit;
}

function makeDeps(handler: (url: string, init?: RequestInit) => Response): {
  deps: SimklDeps;
  calls: RecordedCall[];
} {
  const calls: RecordedCall[] = [];
  const deps: SimklDeps = {
    clientId: 'cid-1',
    fetch: async (input, init) => {
      calls.push({ url: new URL(String(input)), init });
      return handler(String(input), init);
    },
    tokens: {
      get: () => null,
      set: () => {},
      clear: () => {},
    },
  };
  return { deps, calls };
}

describe('simklHttp', () => {
  test('attaches the standard params to every API request and serializes a JSON body on POST', async () => {
    const { deps, calls } = makeDeps(() => Response.json({ ok: true }));
    await Effect.runPromise(simklHttp(deps, '/sync/activities'));
    const url = calls[0]!.url;
    expect(url.origin).toBe('https://api.simkl.com');
    expect(url.pathname).toBe('/sync/activities');
    expect(url.searchParams.get('client_id')).toBe('cid-1');
    expect(url.searchParams.get('app-name')).toBe('shinobu');
    expect(url.searchParams.get('app-version')).not.toBeNull();

    await Effect.runPromise(
      simklHttp(deps, '/sync/history', {
        method: 'POST',
        body: { movies: [] },
        accessToken: 'tok-1',
      }),
    );
    expect(calls[1]!.init?.method).toBe('POST');
    expect(calls[1]!.init?.body).toBe(JSON.stringify({ movies: [] }));
    const headers = calls[1]!.init?.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('application/json');
  });

  test('maps each failure to its provider error, with no retry here', async () => {
    const cases: {
      respond: () => Response;
      expected: Record<string, unknown>;
      absent?: string;
    }[] = [
      {
        respond: () => new Response(null, { status: 401 }),
        expected: { _tag: 'ProviderAuthError', refreshFailed: false },
      },
      {
        respond: () =>
          Response.json(
            { error: 'user_limit_exceeded' },
            { status: 429, headers: { 'Retry-After': '3' } },
          ),
        expected: { _tag: 'ProviderRateLimitError', retryAfterMs: 3000 },
      },
      {
        respond: () =>
          Response.json(
            { error: 'rate_limit' },
            { status: 429, headers: { 'Retry-After': '45000' } },
          ),
        expected: { _tag: 'ProviderRateLimitError' },
        absent: 'retryAfterMs',
      },
      {
        respond: () => Response.json({ error: 'RATE_LIMIT' }, { status: 400 }),
        expected: { _tag: 'ProviderRateLimitError' },
      },
      {
        respond: () => Response.json({ error: 'bad_request' }, { status: 400 }),
        expected: { _tag: 'ProviderNetworkError', status: 400 },
      },
      {
        respond: () => new Response(null, { status: 503 }),
        expected: { _tag: 'ProviderNetworkError', status: 503 },
      },
      {
        respond: () => {
          throw new Error('offline');
        },
        expected: { _tag: 'ProviderNetworkError' },
      },
      {
        respond: () => new Response('<html>nope</html>', { status: 200 }),
        expected: { _tag: 'ProviderDecodeError' },
      },
    ];
    for (const { respond, expected, absent } of cases) {
      const { deps, calls } = makeDeps(respond);
      const error = await Effect.runPromise(
        Effect.flip(simklHttp(deps, '/sync/history', { accessToken: 'tok-x' })),
      );
      expect(error).toMatchObject(expected);
      if (absent) expect((error as unknown as Record<string, unknown>)[absent]).toBeUndefined();
      expect(calls).toHaveLength(1);
    }
  });
});
