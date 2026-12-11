import { expect, test } from 'bun:test';

import { handleLetterboxdProxy, isLetterboxdProxyRequest } from './letterboxd-proxy';
import {
  handleLetterboxdWriteSpike,
  isLetterboxdWriteSpikeRequest,
} from './letterboxd-write-spike';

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

const HTML = '<!doctype html><html><body>watchlist</body></html>';
const RSS = '<?xml version="1.0"?><rss><channel></channel></rss>';

function htmlResponse(status = 200): Response {
  return new Response(HTML, {
    status,
    headers: { 'content-type': 'text/html; charset=UTF-8' },
  });
}

test('only the allowlisted GET read shapes reach letterboxd.com, verbatim; the rest is 404 or 405', async () => {
  expect(isLetterboxdProxyRequest(new URL(`${ORIGIN}/api/letterboxd/gian/watchlist/`))).toBe(true);
  expect(isLetterboxdProxyRequest(new URL(`${ORIGIN}/api/serializd/show/1`))).toBe(false);
  expect(isLetterboxdProxyRequest(new URL(`${ORIGIN}/`))).toBe(false);
  for (const path of [
    '/api/letterboxd/gian/watchlist/',
    '/api/letterboxd/gian/rss/',
    '/api/letterboxd/gian/tags/',
    '/api/letterboxd/User_Name-9/watchlist/',
    '/api/letterboxd/gian/lists/',
    '/api/letterboxd/gian/lists/page/2/',
    '/api/letterboxd/gian/lists/page/12/',
    '/api/letterboxd/other/list/250-classics/page/12/',
    '/api/letterboxd/film/the-dark-knight/',
    '/api/letterboxd/gian/likes/lists/page/1/',
    '/api/letterboxd/gian/likes/lists/page/9999/',
    '/api/letterboxd/other/list/250-classics/',
    '/api/letterboxd/other/list/250-classics/page/2/',
    '/api/letterboxd/film/onibaba/',
    '/api/letterboxd/tmdb/9463/',
    '/api/letterboxd/glp/film/vampire-hunter-d/',
    '/api/letterboxd/gian/watchlist/page/2/',
    '/api/letterboxd/gian/watchlist/page/9999/',
  ]) {
    const upstream = capturingUpstream(htmlResponse());
    const res = await handleLetterboxdProxy(proxyRequest(path), upstream.fetch);
    expect({ path, status: res.status, sent: upstream.captured.length }).toEqual({
      path,
      status: 200,
      sent: 1,
    });
  }

  for (const path of [
    '/api/letterboxd/gian/watchlist/page/0/',
    '/api/letterboxd/gian/watchlist/page/01/',
    '/api/letterboxd/gian/watchlist/page/99999/',
    '/api/letterboxd/gian/watchlist/page/2',
    '/api/letterboxd/gian/watchlist/page/',
    '/api/letterboxd/gian/watchlist/page/two/',
    '/api/letterboxd/gian/watchlist/page/2/extra/',
    '/api/letterboxd/gian/rss/page/2/',
    '/api/letterboxd/gian/films/page/2/',
    '/api/letterboxd/tmdb/0/',
    '/api/letterboxd/tmdb/9463/edit/',
    '/api/letterboxd/glp/film/vampire-hunter-d/edit/',
    '/api/letterboxd/glp/film/vampire-hunter-d/2/',
    '/api/letterboxd/a/b/film/onibaba/',
    '/api/letterboxd/a/tmdb/9463/',
    '/api/letterboxd/a/b/rss/',
    '/api/letterboxd/a/b/likes/lists/page/1/',
    '/api/letterboxd/gian/likes/lists/page/1/x',
    '/api/letterboxd/a/b/list/classics/',
  ]) {
    const upstream = capturingUpstream(htmlResponse());
    const res = await handleLetterboxdProxy(proxyRequest(path), upstream.fetch);
    expect({ path, status: res.status }).toEqual({ path, status: 404 });
    expect(await res.json()).toEqual({ error: 'not found' });
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(upstream.captured).toHaveLength(0);
  }

  for (const path of [
    '/api/letterboxd/gian/tags/films/by/name/',
    '/api/letterboxd/gian/tags/films/',
    '/api/letterboxd/gian/tag/criterion-collection/films/',
    '/api/letterboxd/gian/tags',
    '/api/letterboxd/tags/',
    '/api/letterboxd/gi an/tags/',
    '/api/letterboxd/gian/tags/page/2/',
    '/api/letterboxd/../gian/tags/',
    '/api/letterboxd/gian/../../etc/tags/',
    '/api/letterboxd/https://evil.test/tags/',
    '/api/letterboxd/gian/films/',
    '/api/letterboxd/gian/watchlist',
    '/api/letterboxd/film/tuner/json/',
    '/api/letterboxd/film/tuner/image-150/',
    '/api/letterboxd/film/tuner/extra/',
    '/api/letterboxd/film/-tuner/',
    `/api/letterboxd/film/${'a'.repeat(201)}/`,
    '/api/letterboxd/api/v0/production-log-entries',
    '/api/letterboxd/gian/watchlist/extra/',
    '/api/letterboxd/gian/likes/lists/',
    '/api/letterboxd/gian/lists/page/0/',
    '/api/letterboxd/gian/likes/lists/page/01/',
    '/api/letterboxd/gian/list/classics/page/99999/',
    '/api/letterboxd/gian/list/classics/edit/',
    '/api/letterboxd/gian/list/classics/likes/',
    '/api/letterboxd/gian/list/classics/detail/',
    '/api/letterboxd/gian/list/classics/by/name/',
    '/api/letterboxd/gian/list/classics/page/2',
    '/api/letterboxd/gian/list/',
    '/api/letterboxd/gian/list/evil%2Fslug/',
    `/api/letterboxd/gian/list/${'a'.repeat(201)}/`,
    '/api/letterboxd/gi an/watchlist/',
    '/api/letterboxd/../secret',
    '/api/letterboxd/gian/../../etc',
    '/api/letterboxd/https://evil.test/watchlist/',
    '/api/letterboxd/',
  ]) {
    const upstream = capturingUpstream(htmlResponse());
    const res = await handleLetterboxdProxy(proxyRequest(path), upstream.fetch);
    expect({ path, status: res.status, sent: upstream.captured.length }).toEqual({
      path,
      status: 404,
      sent: 0,
    });
  }

  {
    const upstream = capturingUpstream(htmlResponse());
    await handleLetterboxdProxy(proxyRequest('/api/letterboxd/gian/watchlist/'), upstream.fetch);
    expect(upstream.captured[0].url).toBe('https://letterboxd.com/gian/watchlist/');
  }

  for (const [method, path] of [
    ['POST', '/api/letterboxd/gian/rss/'],
    ['PUT', '/api/letterboxd/gian/lists/'],
    ['DELETE', '/api/letterboxd/gian/likes/lists/page/1/'],
    ['POST', '/api/letterboxd/gian/list/classics/page/2/'],
    ['POST', '/api/letterboxd/film/onibaba/'],
  ]) {
    const upstream = capturingUpstream(htmlResponse());
    const res = await handleLetterboxdProxy(
      proxyRequest(path, { method, body: '{}' }),
      upstream.fetch,
    );
    expect({ method, path, status: res.status }).toEqual({ method, path, status: 405 });
    expect(await res.json()).toEqual({ error: 'method not allowed' });
    expect(upstream.captured).toHaveLength(0);
  }
});

test('the proxy forwards no client headers and maps an upstream timeout to 504', async () => {
  {
    const upstream = capturingUpstream(htmlResponse());
    await handleLetterboxdProxy(
      proxyRequest('/api/letterboxd/gian/watchlist/', {
        headers: {
          Cookie: 'session=secret',
          Authorization: 'Bearer tok',
          'X-Evil': 'nope',
        },
      }),
      upstream.fetch,
    );
    const headers = upstream.captured[0].init?.headers as Record<string, string>;
    expect(headers.Cookie).toBeUndefined();
    expect(headers.Authorization).toBeUndefined();
    expect(headers['X-Evil']).toBeUndefined();
    expect(headers['User-Agent']).toContain('Mozilla/5.0');
    expect(upstream.captured[0].init?.method).toBe('GET');
  }

  {
    const res = await handleLetterboxdProxy(
      proxyRequest('/api/letterboxd/gian/watchlist/'),
      async () => {
        throw new Error('timed out');
      },
    );
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ error: 'upstream unavailable' });
  }
});

test('the relay passes status and approved markup through, locked down, and never relays a challenge or unknown type', async () => {
  {
    const upstream = capturingUpstream(htmlResponse(404));
    const res = await handleLetterboxdProxy(
      proxyRequest('/api/letterboxd/ghost/watchlist/'),
      upstream.fetch,
    );
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(HTML);
  }

  {
    const upstream = capturingUpstream(
      new Response(RSS, {
        headers: { 'content-type': 'text/xml; charset=UTF-8' },
      }),
    );
    const res = await handleLetterboxdProxy(
      proxyRequest('/api/letterboxd/gian/rss/'),
      upstream.fetch,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/xml; charset=UTF-8');
    expect(await res.text()).toBe(RSS);
  }

  {
    const upstream = capturingUpstream(htmlResponse());
    const res = await handleLetterboxdProxy(
      proxyRequest('/api/letterboxd/gian/watchlist/'),
      upstream.fetch,
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  }

  {
    const challenge = new Response(
      '<!doctype html><html><head><title>Just a moment...</title></head></html>',
      { status: 403, headers: { 'content-type': 'text/html' } },
    );
    const upstream = capturingUpstream(challenge);
    const res = await handleLetterboxdProxy(
      proxyRequest('/api/letterboxd/gian/watchlist/'),
      upstream.fetch,
    );
    expect(res.status).toBe(502);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(await res.json()).toEqual({ error: 'upstream challenged' });
  }

  for (const [status, body] of [
    [403, HTML],
    [200, '<p>Just a moment, said the critic.</p>'],
  ] as const) {
    const res = await handleLetterboxdProxy(
      proxyRequest('/api/letterboxd/gian/watchlist/'),
      async () =>
        new Response(body, {
          status,
          headers: { 'content-type': 'text/html' },
        }),
    );
    expect(res.status).toBe(status);
    expect(await res.text()).toBe(body);
  }

  for (const type of [
    'application/rss+xml',
    'application/atom+xml',
    'application/xml',
    'text/html ; charset=UTF-8',
  ]) {
    const res = await handleLetterboxdProxy(
      proxyRequest('/api/letterboxd/gian/rss/'),
      async () => new Response(RSS, { headers: { 'content-type': type } }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(type);
    expect(await res.text()).toBe(RSS);
  }

  {
    const upstream = capturingUpstream(
      new Response('{}', { headers: { 'content-type': 'application/json' } }),
    );
    const res = await handleLetterboxdProxy(
      proxyRequest('/api/letterboxd/gian/watchlist/'),
      upstream.fetch,
    );
    expect(res.status).toBe(502);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(await res.json()).toEqual({ error: 'upstream error' });
  }

  {
    const upstream = capturingUpstream(
      new Response(HTML, {
        headers: {
          'content-type': 'text/html',
          'set-cookie': 'cf_clearance=abc; HttpOnly',
        },
      }),
    );
    const res = await handleLetterboxdProxy(
      proxyRequest('/api/letterboxd/gian/watchlist/'),
      upstream.fetch,
    );
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
  }
});

test('the write spike forwards only session headers on POST, reports a bounded excerpt and challenge state, and logs no secrets', async () => {
  const SPIKE = '/api/letterboxd/spike/production-log-entries';

  expect(isLetterboxdWriteSpikeRequest(new URL(`${ORIGIN}${SPIKE}`))).toBe(true);
  expect(isLetterboxdWriteSpikeRequest(new URL(`${ORIGIN}/api/letterboxd/gian/rss/`))).toBe(false);

  {
    const upstream = capturingUpstream(Response.json({}));
    const res = await handleLetterboxdWriteSpike(proxyRequest(SPIKE), upstream.fetch);
    expect(res.status).toBe(405);
    expect(upstream.captured).toHaveLength(0);
  }

  {
    const upstream = capturingUpstream(Response.json({ result: false }, { status: 401 }));
    await handleLetterboxdWriteSpike(
      proxyRequest(SPIKE, {
        method: 'POST',
        body: '{}',
        headers: {
          Cookie: 'session=abc',
          'User-Agent': 'TestBrowser/1.0',
          'X-CSRF-TOKEN': 'csrf-123',
          'X-Evil': 'nope',
        },
      }),
      upstream.fetch,
    );
    expect(upstream.captured[0].url).toBe('https://letterboxd.com/api/v0/production-log-entries');
    const headers = upstream.captured[0].init?.headers as Record<string, string>;
    expect(headers.Cookie).toBe('session=abc');
    expect(headers['User-Agent']).toBe('TestBrowser/1.0');
    expect(headers['X-CSRF-TOKEN']).toBe('csrf-123');
    expect(headers['X-Evil']).toBeUndefined();
  }

  for (const [body, contentType] of [
    ['{"a":1}', 'text/plain'],
    ['', null],
  ] as const) {
    const upstream = capturingUpstream(
      new Response('y'.repeat(600), {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    const res = await handleLetterboxdWriteSpike(
      proxyRequest(SPIKE, {
        method: 'POST',
        ...(body ? { body } : {}),
        headers: contentType ? { 'Content-Type': contentType } : {},
      }),
      upstream.fetch,
    );
    const init = upstream.captured[0].init!;
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'Content-Type': contentType ?? 'application/json',
      Origin: 'https://letterboxd.com',
      Referer: 'https://letterboxd.com/',
    });
    expect(Object.hasOwn(init, 'body')).toBe(body !== '');
    if (body) expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe(body);
    expect(res.headers.get('content-type')).toBe('application/json');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.json()).toEqual({
      challenged: false,
      upstreamStatus: 200,
      upstreamContentType: 'text/html',
      upstreamBodyExcerpt: 'y'.repeat(500),
    });
  }

  {
    const at = (body: string) =>
      handleLetterboxdWriteSpike(proxyRequest(SPIKE, { method: 'POST', body }), async () =>
        Response.json({}),
      );
    expect((await at('x'.repeat(64 * 1024))).status).toBe(200);
    const tooLarge = await at('x'.repeat(64 * 1024 + 1));
    expect(tooLarge.status).toBe(413);
    expect(await tooLarge.json()).toEqual({ error: 'request too large' });
    expect(await (await handleLetterboxdWriteSpike(proxyRequest(SPIKE))).json()).toEqual({
      error: 'method not allowed',
    });
    const down = await handleLetterboxdWriteSpike(
      proxyRequest(SPIKE, { method: 'POST' }),
      async () => {
        throw new Error('down');
      },
    );
    expect(down.status).toBe(504);
    expect(await down.json()).toEqual({ error: 'upstream unavailable' });
  }

  for (const [status, body] of [
    [403, 'Forbidden'],
    [200, 'Just a moment'],
  ] as const) {
    const res = await handleLetterboxdWriteSpike(
      proxyRequest(SPIKE, { method: 'POST' }),
      async () => new Response(body, { status }),
    );
    expect(((await res.json()) as { challenged: boolean }).challenged).toBe(false);
  }

  {
    const challenge = new Response('<html><head><title>Just a moment...</title></head></html>', {
      status: 403,
      headers: { 'content-type': 'text/html' },
    });
    const upstream = capturingUpstream(challenge);
    const res = await handleLetterboxdWriteSpike(
      proxyRequest(SPIKE, { method: 'POST', body: '{}' }),
      upstream.fetch,
    );
    const payload = (await res.json()) as { challenged: boolean };
    expect(payload.challenged).toBe(true);
  }

  {
    const upstream = capturingUpstream(
      Response.json({ result: false, messages: ['Sign in'] }, { status: 401 }),
    );
    const res = await handleLetterboxdWriteSpike(
      proxyRequest(SPIKE, { method: 'POST', body: '{}' }),
      upstream.fetch,
    );
    const payload = (await res.json()) as {
      challenged: boolean;
      upstreamStatus: number;
    };
    expect(payload.challenged).toBe(false);
    expect(payload.upstreamStatus).toBe(401);
  }

  {
    const logs: string[] = [];
    const original = {
      log: console.log,
      error: console.error,
      warn: console.warn,
    };
    console.log = (...args) => logs.push(args.join(' '));
    console.error = (...args) => logs.push(args.join(' '));
    console.warn = (...args) => logs.push(args.join(' '));
    try {
      await handleLetterboxdWriteSpike(
        proxyRequest(SPIKE, {
          method: 'POST',
          body: '{}',
          headers: {
            Cookie: 'session=super-secret',
            'X-CSRF-TOKEN': 'csrf-secret',
          },
        }),
        async () => {
          throw new Error('upstream down');
        },
      );
    } finally {
      console.log = original.log;
      console.error = original.error;
      console.warn = original.warn;
    }
    const joined = logs.join('\n');
    expect(joined).not.toContain('super-secret');
    expect(joined).not.toContain('csrf-secret');
  }
});
