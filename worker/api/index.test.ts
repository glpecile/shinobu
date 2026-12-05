import { expect, test } from 'bun:test';

import { routeApiRequest } from './index';

const origin = 'https://shinobu.glpecile.xyz';

test('leaves page and link-preview routing to the Worker entry point', () => {
  for (const path of ['/', '/details/movie/1', '/og/movie/1', '/api/unknown']) {
    const url = new URL(path, origin);
    expect(routeApiRequest(new Request(url), url)).toBeUndefined();
  }
});

test('matches the diagnostic operation before the public Letterboxd prefix', async () => {
  const url = new URL('/api/letterboxd/spike/production-log-entries', origin);
  const response = await routeApiRequest(new Request(url), url);
  expect(response?.status).toBe(405);
  expect(await response?.json()).toEqual({ error: 'method not allowed' });
});
