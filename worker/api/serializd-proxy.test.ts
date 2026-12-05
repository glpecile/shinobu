import { describe, expect, test } from 'bun:test';

import { serializdRoutes } from '@/lib/http/worker-api/serializd';

import { handleSerializdProxy, isSerializdProxyRequest } from './serializd-proxy';

const ORIGIN = 'https://shinobu.glpecile.xyz';

interface Captured {
  url: string;
  init?: RequestInit;
}

function capturingUpstream(response: Response): {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  captured: Captured[];
} {
  const captured: Captured[] = [];
  return {
    captured,
    fetch: async (url, init) => {
      captured.push({ url, init });
      return response;
    },
  };
}

function proxyRequest(path: string, init: RequestInit = {}): Request {
  return new Request(`${ORIGIN}${path}`, init);
}

describe('isSerializdProxyRequest', () => {
  test('matches the /api/serializd/ prefix only', () => {
    expect(isSerializdProxyRequest(new URL(`${ORIGIN}/api/serializd/show/1396`))).toBe(true);
    expect(isSerializdProxyRequest(new URL(`${ORIGIN}/api/other`))).toBe(false);
    expect(isSerializdProxyRequest(new URL(`${ORIGIN}/`))).toBe(false);
  });
});

describe('allowlist', () => {
  test('passes allowlisted path+method pairs through to upstream', async () => {
    for (const [path, method] of [
      ['/api/serializd/show/1396', 'GET'],
      ['/api/serializd/show/1396/season/0', 'GET'],
      ['/api/serializd/user/gian/diary?page=3', 'GET'],
      ['/api/serializd/user/gian/lists?sort_by=date_created_desc&page=2', 'GET'],
      ['/api/serializd/user/gian.b_c-d/liked_lists?sort_by=liked_on_desc&page=1', 'GET'],
      ['/api/serializd/user/gian/watchedpage_v2/2?sort_by=date_added_desc', 'GET'],
      ['/api/serializd/user/gian/paused_shows_page/1?sort_by=date_added_desc', 'GET'],
      ['/api/serializd/paused_shows', 'POST'],
      ['/api/serializd/dropped_shows/remove', 'POST'],
      ['/api/serializd/currently_watching', 'POST'],
      ['/api/serializd/currently_watching/remove', 'POST'],
      ['/api/serializd/list/42', 'GET'],
      ['/api/serializd/search/upcoming_episodes_v3', 'GET'],
      ['/api/serializd/list/add_item', 'POST'],
      ['/api/serializd/list/edit', 'POST'],
      ['/api/serializd/list/create', 'POST'],
      ['/api/serializd/login', 'POST'],
      ['/api/serializd/episode_log/add', 'POST'],
      ['/api/serializd/show/reviews/add', 'POST'],
      ['/api/serializd/watchlist_v2', 'POST'],
      ['/api/serializd/validateauthtoken', 'POST'],
      ['/api/serializd/watched_v2', 'POST'],
      ['/api/serializd/watched/remove_v2', 'POST'],
      ['/api/serializd/episode_log/remove', 'POST'],
      ['/api/serializd/list/7', 'GET'],
      ['/api/serializd/list/123456789012345', 'GET'],
    ] as const) {
      const upstream = capturingUpstream(Response.json({ ok: true }));
      const res = await handleSerializdProxy(
        proxyRequest(path, { method, ...(method === 'POST' ? { body: '{}' } : {}) }),
        upstream.fetch,
      );
      expect(res.status).toBe(200);
      expect(upstream.captured.map(({ url }) => url)).toEqual([
        `https://serializd.onrender.com/api/${path.slice('/api/serializd/'.length)}`,
      ]);
    }
  });

  test('forwards requests built by the app contract with their method and query', async () => {
    for (const { path, method } of [
      serializdRoutes.season.request(1396, 0),
      serializdRoutes.userLists.request('member', 'liked', 2),
      serializdRoutes.userShows.request('member', 'paused_shows_page', 1),
      serializdRoutes.editList.request(),
    ]) {
      const upstream = capturingUpstream(Response.json({ ok: true }));
      const response = await handleSerializdProxy(
        proxyRequest(`/api/serializd${path}`, { method }),
        upstream.fetch,
      );
      expect(response.status).toBe(200);
      expect(upstream.captured[0]?.url).toBe(`https://serializd.onrender.com/api${path}`);
      expect(upstream.captured[0]?.init?.method).toBe(method);
    }
  });

  test('a query key the rule does not allow is 400, never forwarded', async () => {
    const upstream = capturingUpstream(Response.json({}));
    const res = await handleSerializdProxy(
      proxyRequest('/api/serializd/show/12?x=1'),
      upstream.fetch,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'query not allowed' });
    expect(upstream.captured).toHaveLength(0);
  });

  test('a wrong method on an allowlisted path is 405', async () => {
    for (const path of [
      '/api/serializd/login',
      '/api/serializd/list/add_item',
      '/api/serializd/list/edit',
      '/api/serializd/list/create',
      // The watchlist grant is POST-only; upstream answers 405 to GET on it too
      // (plan 0031 KTD-9 evidence (C)), so the rule mirrors upstream.
      '/api/serializd/watchlist_v2',
    ]) {
      const upstream = capturingUpstream(Response.json({}));
      const res = await handleSerializdProxy(proxyRequest(path, { method: 'GET' }), upstream.fetch);
      expect(res.status).toBe(405);
      expect(await res.json()).toEqual({ error: 'method not allowed' });
      expect(upstream.captured).toHaveLength(0);
    }
  });

  test('a POST to a GET-only path is 405', async () => {
    for (const path of ['/api/serializd/user/gian/diary', '/api/serializd/list/42']) {
      const upstream = capturingUpstream(Response.json({}));
      const res = await handleSerializdProxy(
        proxyRequest(path, { method: 'POST', body: '{}' }),
        upstream.fetch,
      );
      expect(res.status).toBe(405);
      expect(upstream.captured).toHaveLength(0);
    }
  });

  test('unlisted paths and traversal tricks are 404, never forwarded', async () => {
    for (const path of [
      '/api/serializd/admin',
      '/api/serializd/../secret',
      '/api/serializd/user/../../etc',
      '/api/serializd/https://evil.test',
      '/api/serializd/',
      '/api/serializd/watchlist/random',
      '/api/serializd/watchlist/remove_v2',
      '/api/serializd/watchlist',
      '/api/serializd/watchlist/add',
      '/api/serializd/watchlist_v2/extra',
      '/api/serializd/watchlist_v2%2F..%2Flogin',
      '/api/serializd/list/edit/42',
      '/api/serializd/list/add_item/extra',
      '/api/serializd/list/likes/add',
      '/api/serializd/list/42/items',
      '/api/serializd/list/42%2F..%2Flogin',
      '/api/serializd/list/0',
      '/api/serializd/search/trending',
      // GETs are exact paths, not `show/` or `user/` prefixes.
      '/api/serializd/show/12/cast',
      '/api/serializd/show/abc',
      '/api/serializd/user/gian/admin',
      '/api/serializd/user/gian%2F..%2Flogin/diary',
      '/api/serializd/user/gian/show/1396/progress',
      '/api/serializd/admin/list/42',
      '/api/serializd/list/1234567890123456',
      '/api/serializd/user/a..b/diary',
    ]) {
      for (const method of ['GET', 'POST'] as const) {
        const upstream = capturingUpstream(Response.json({}));
        const res = await handleSerializdProxy(
          proxyRequest(path, { method, ...(method === 'POST' ? { body: '{}' } : {}) }),
          upstream.fetch,
        );
        expect(res.status).toBe(404);
        expect(await res.json()).toEqual({ error: 'not found' });
        expect(upstream.captured).toHaveLength(0);
      }
    }
  });
});

describe('request hardening', () => {
  test('rejects a body over 64 KB with 413', async () => {
    for (const path of ['/api/serializd/login', '/api/serializd/watchlist_v2']) {
      const upstream = capturingUpstream(Response.json({}));
      const res = await handleSerializdProxy(
        proxyRequest(path, {
          method: 'POST',
          body: 'x'.repeat(64 * 1024 + 1),
        }),
        upstream.fetch,
      );
      expect(res.status).toBe(413);
      expect(await res.json()).toEqual({ error: 'request too large' });
      expect(upstream.captured).toHaveLength(0);
    }
  });

  test('accepts a body of exactly 64 KB with an honest Content-Length', async () => {
    const body = 'x'.repeat(64 * 1024);
    for (const headers of [{}, { 'Content-Length': String(body.length) }, { 'Content-Length': '2' }] as Record<string, string>[]) {
      const upstream = capturingUpstream(Response.json({}));
      const res = await handleSerializdProxy(
        proxyRequest('/api/serializd/login', { method: 'POST', body, headers }),
        upstream.fetch,
      );
      expect(res.status).toBe(200);
      expect((upstream.captured[0].init!.body as ArrayBuffer).byteLength).toBe(body.length);
    }
  });

  test('sends no body for a GET or an empty POST, and no Authorization when the client sent none', async () => {
    for (const init of [{}, { method: 'POST' }] as RequestInit[]) {
      const upstream = capturingUpstream(Response.json({}));
      await handleSerializdProxy(
        proxyRequest(init.method === 'POST' ? '/api/serializd/login' : '/api/serializd/show/1', init),
        upstream.fetch,
      );
      const sent = upstream.captured[0].init!;
      expect(sent.method).toBe(init.method ?? 'GET');
      expect(Object.hasOwn(sent, 'body')).toBe(false);
      expect(Object.hasOwn(sent.headers as object, 'Authorization')).toBe(false);
      expect(sent.signal).toBeInstanceOf(AbortSignal);
    }
  });

  test('rejects a declared oversize body before reading it', async () => {
    const upstream = capturingUpstream(Response.json({}));
    const res = await handleSerializdProxy(
      proxyRequest('/api/serializd/login', {
        method: 'POST',
        body: '{}',
        headers: { 'Content-Length': '70000' },
      }),
      upstream.fetch,
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: 'request too large' });
    expect(upstream.captured).toHaveLength(0);
  });

  test('accepts a complete list editor payload while bounding only that endpoint at 1 MiB', async () => {
    const body = JSON.stringify({
      list_id: 42,
      list_items: Array.from({ length: 499 }, (_, index) => ({
        showId: index + 1,
        showName: 'A show title',
        description: 'Keep this entry note. '.repeat(20),
      })),
    });
    const upstream = capturingUpstream(Response.json({}));
    const response = await handleSerializdProxy(
      proxyRequest('/api/serializd/list/edit', { method: 'POST', body }),
      upstream.fetch,
    );
    expect(response.status).toBe(200);
    expect(new TextDecoder().decode(upstream.captured[0].init?.body as ArrayBuffer)).toBe(body);
    for (const [path, oversizedBody] of [
      ['list/add_item', 'x'.repeat(64 * 1024 + 1)],
      ['list/edit', 'x'.repeat(1024 * 1024 + 1)],
    ]) {
      const blocked = capturingUpstream(Response.json({}));
      expect(
        (
          await handleSerializdProxy(
            proxyRequest(`/api/serializd/${path}`, { method: 'POST', body: oversizedBody }),
            blocked.fetch,
          )
        ).status,
      ).toBe(413);
      expect(blocked.captured).toHaveLength(0);
    }
  });

  test('forwards the app headers + Authorization only — never Cookie or other client headers', async () => {
    for (const path of ['/api/serializd/episode_log/add', '/api/serializd/watchlist_v2']) {
      const upstream = capturingUpstream(Response.json({ ok: true }));
      await handleSerializdProxy(
        proxyRequest(path, {
          method: 'POST',
          body: '{}',
          headers: {
            Authorization: 'Bearer tok-123',
            Cookie: 'session=secret',
            'X-Evil': 'nope',
          },
        }),
        upstream.fetch,
      );
      const headers = upstream.captured[0].init?.headers as Record<string, string>;
      expect(headers).toMatchObject({
        Origin: 'https://www.serializd.com',
        Referer: 'https://www.serializd.com',
        'X-Requested-With': 'serializd_vercel',
        'Content-Type': 'application/json',
        Authorization: 'Bearer tok-123',
      });
      expect(headers.Cookie).toBeUndefined();
      expect(headers['X-Evil']).toBeUndefined();
    }
  });
});

describe('response relay', () => {
  test('passes the upstream status through (401 stays 401)', async () => {
    const upstream = capturingUpstream(Response.json({ error: 'bad token' }, { status: 401 }));
    const res = await handleSerializdProxy(
      proxyRequest('/api/serializd/episode_log/add', { method: 'POST', body: '{}' }),
      upstream.fetch,
    );
    expect(res.status).toBe(401);
  });

  test('never relays an HTML upstream body verbatim — forces JSON + nosniff', async () => {
    // The watchlist case is the Django HTML 404 / bare-text 500 Serializd was
    // observed answering with (plan 0031 KTD-9) — the force-JSON rule is what
    // keeps that markup off the app origin.
    for (const [path, status] of [
      ['/api/serializd/show/1396', 502],
      ['/api/serializd/watchlist_v2', 500],
    ] as const) {
      const upstream = capturingUpstream(
        new Response(`<!doctype html><h1>${status} Bad Gateway</h1>`, {
          status,
          headers: { 'content-type': 'text/html' },
        }),
      );
      const res = await handleSerializdProxy(
        proxyRequest(path, path.endsWith('watchlist_v2') ? { method: 'POST', body: '{}' } : {}),
        upstream.fetch,
      );
      expect(res.status).toBe(status);
      expect(res.headers.get('content-type')).toBe('application/json');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      const text = await res.text();
      expect(text).not.toContain('<h1>');
      expect(text).toBe(JSON.stringify({ error: 'upstream error' }));
    }
  });

  test('emits no Access-Control-Allow-Origin (AE3: no CORS-bypass relay)', async () => {
    for (const path of ['/api/serializd/show/1396', '/api/serializd/watchlist_v2']) {
      const upstream = capturingUpstream(Response.json({ ok: true }));
      const res = await handleSerializdProxy(
        proxyRequest(
          path,
          path === '/api/serializd/show/1396' ? {} : { method: 'POST', body: '{}' },
        ),
        upstream.fetch,
      );
      expect(res.headers.get('access-control-allow-origin')).toBeNull();
    }
  });

  test('an upstream timeout maps to 504', async () => {
    const res = await handleSerializdProxy(
      proxyRequest('/api/serializd/login', { method: 'POST', body: '{}' }),
      async () => {
        throw new Error('timed out');
      },
    );
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ error: 'upstream unavailable' });
  });

  test('relays a JSON upstream body verbatim, but an empty one as an error', async () => {
    for (const [upstream, text] of [
      [Response.json({ ok: true }), '{"ok":true}'],
      [
        new Response('', { status: 204, headers: { 'Content-Type': 'application/json' } }),
        '{"error":"upstream error"}',
      ],
    ] as const) {
      const res = await handleSerializdProxy(
        proxyRequest('/api/serializd/show/1396'),
        async () => upstream,
      );
      expect(res.status).toBe(upstream.status);
      expect(await res.text()).toBe(text);
    }
  });
});

describe('no secret logging', () => {
  test('a failing /login forward logs neither the request body nor Authorization', async () => {
    const logs: string[] = [];
    const original = { log: console.log, error: console.error, warn: console.warn };
    console.log = (...args) => logs.push(args.join(' '));
    console.error = (...args) => logs.push(args.join(' '));
    console.warn = (...args) => logs.push(args.join(' '));
    try {
      for (const [path, body] of [
        ['/api/serializd/login', JSON.stringify({ email: 'a@b.co', password: 'hunter2' })],
        // The watchlist body carries no secret, but the bearer token does — and
        // the grant is a widening of the no-logging invariant (plan 0031 R23.2).
        ['/api/serializd/watchlist_v2', JSON.stringify({ show_id: 1396, season_ids: [4114] })],
      ] as const) {
        await handleSerializdProxy(
          proxyRequest(path, {
            method: 'POST',
            body,
            headers: { Authorization: 'Bearer secret-tok' },
          }),
          async () => {
            throw new Error('upstream down');
          },
        );
      }
    } finally {
      console.log = original.log;
      console.error = original.error;
      console.warn = original.warn;
    }
    const joined = logs.join('\n');
    expect(joined).not.toContain('hunter2');
    expect(joined).not.toContain('secret-tok');
    expect(joined).not.toContain('4114');
  });
});
