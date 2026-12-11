import { expect, test } from 'bun:test';

import { routeApiRequest } from './index';
import { handleSimklPublicId } from './simkl-public-id';

const endpoint = 'https://shinobu.test/api/simkl/public-id';

test('the public id route reads one Simkl Location and returns JSON for each supported id kind', async () => {
  for (const query of [
    'anilist=213805',
    'mal=64534',
    'tmdb=283428&type=show',
    'tmdb=949&type=movie',
    'tvdb=459627',
    'imdb=tt39123061',
  ]) {
    let calls = 0;
    const response = await handleSimklPublicId(
      new Request(`${endpoint}?${query}&client_id=test`, {
        headers: { Authorization: 'Bearer private', Cookie: 'private' },
      }),
      async (input, init) => {
        calls++;
        const url = new URL(String(input));
        expect(url.origin).toBe('https://api.simkl.com');
        expect(url.pathname).toBe('/redirect');
        expect(url.searchParams.get('to')).toBe('Simkl');
        expect(url.searchParams.get('app-name')).toBe('shinobu');
        for (const [key, value] of new URLSearchParams(query))
          expect(url.searchParams.get(key)).toBe(value);
        expect(init).toMatchObject({ method: 'HEAD', redirect: 'manual', credentials: 'omit' });
        expect(init?.headers).toBeUndefined();
        return new Response(null, {
          status: 301,
          headers: { Location: 'https://simkl.com/anime/3173582/show' },
        });
      },
    );
    expect(calls).toBe(1);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ simklId: 3173582 });
    expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
  }
  const url = new URL(`${endpoint}?anilist=1`);
  expect((await routeApiRequest(new Request(url), url))?.status).toBe(400);
});

test('rejects unapproved input before a request and handles public misses and upstream failures', async () => {
  const queries = [
    'anilist=1&url=https://evil.test',
    'anilist=1&mal=2',
    'tmdb=1',
    'anilist=0',
    'anilist=1&anilist=2',
    'imdb=bad',
    'anilist=1&type=anime',
  ];
  for (const query of queries) {
    const response = await handleSimklPublicId(
      new Request(`${endpoint}?${query}&client_id=test`),
      () => {
        throw new Error('Invalid input reached fetch');
      },
    );
    expect(response.status).toBe(400);
  }
  expect(
    (
      await handleSimklPublicId(
        new Request(`${endpoint}?anilist=1&client_id=test`, { method: 'POST' }),
      )
    ).status,
  ).toBe(405);
  const request = new Request(`${endpoint}?anilist=1&client_id=test`);
  for (const location of [
    'https://simkl.com',
    'https://evil.test/anime/1/title',
    'https://simkl.com/anime/1x/title',
  ]) {
    const response = await handleSimklPublicId(
      request,
      async () => new Response(null, { status: 301, headers: { Location: location } }),
    );
    expect(await response.json()).toEqual({ simklId: null });
  }
  const limited = await handleSimklPublicId(
    request,
    async () => new Response(null, { status: 429, headers: { 'Retry-After': '2' } }),
  );
  expect(limited.status).toBe(429);
  expect(limited.headers.get('Retry-After')).toBe('2');
  expect(
    (await handleSimklPublicId(request, async () => new Response(null, { status: 503 }))).status,
  ).toBe(502);
  expect(
    (
      await handleSimklPublicId(request, async () => {
        throw new Error('offline');
      })
    ).status,
  ).toBe(504);
});
