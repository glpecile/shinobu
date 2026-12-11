import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { LetterboxdDeps } from './deps';
import {
  checkUsernameExists,
  getWatchlist,
  getWatchlistPage,
  parseWatchlistPage,
} from './watchlist';

// Verbatim (whitespace-trimmed) LazyPoster component captured from a real
// watchlist page on 2026-07-15 — the attribute set the parser contracts on.
const TUNER_COMPONENT = `<div class="react-component" data-component-class="LazyPoster" data-request-poster-metadata="true" data-likeable="true" data-watchable="true" data-rateable="true" data-image-width="125" data-image-height="187" data-item-name="Tuner (2025)" data-item-slug="tuner" data-item-link="/film/tuner/" data-item-full-display-name="Tuner (2025)" data-postered-identifier='{&quot;lid&quot;:&quot;POtS&quot;,&quot;uid&quot;:&quot;film:1234878&quot;,&quot;type&quot;:&quot;film&quot;,&quot;typeName&quot;:&quot;film&quot;}' data-poster-url="/film/tuner/image-150/" data-resolvable-poster-path='{&quot;postered&quot;:{&quot;lid&quot;:&quot;POtS&quot;,&quot;uid&quot;:&quot;film:1234878&quot;,&quot;type&quot;:&quot;film&quot;,&quot;typeName&quot;:&quot;film&quot;},&quot;posteredBaseLink&quot;:&quot;/film/tuner/&quot;,&quot;isAdultThemed&quot;:false,&quot;hasDefaultPoster&quot;:true,&quot;cacheBustingKey&quot;:&quot;1e901a3e&quot;}' data-empty-poster-src="https://s.ltrbxd.com/static/img/empty-poster-125-AiuBHVCI.png" data-is-linked="true" data-target-link="/film/tuner/" data-details-endpoint="/film/tuner/json/" data-show-menu="true" >`;

// Entity-heavy title + a parenthetical inside the title itself.
const ENTITY_COMPONENT = `<div class="react-component" data-component-class="LazyPoster" data-item-name="What&#039;s Up, Doc? (Again) (1972)" data-item-slug="whats-up-doc" data-postered-identifier='{&quot;uid&quot;:&quot;film:51553&quot;}' data-resolvable-poster-path='{&quot;cacheBustingKey&quot;:&quot;abc123&quot;}' >`;

// No numeric id / cache key (defensive: attribute set shrank).
const BARE_COMPONENT = `<div class="react-component" data-component-class="LazyPoster" data-item-name="Slugless" data-item-slug="slugless" >`;

const PAGE = `<html><body><ul>
  <li class="griditem">${TUNER_COMPONENT}<div class="poster"><img alt="Tuner"/></div></div></li>
  <li class="griditem">${ENTITY_COMPONENT}</div></li>
  <li class="griditem">${BARE_COMPONENT}</div></li>
</ul></body></html>`;

describe('parseWatchlistPage', () => {
  test('extracts slug, title, year, film id and cache key from each poster', () => {
    expect(parseWatchlistPage(PAGE)).toEqual([
      {
        slug: 'tuner',
        title: 'Tuner',
        year: 2025,
        filmId: 1234878,
        cacheBustingKey: '1e901a3e',
      },
      {
        slug: 'whats-up-doc',
        title: "What's Up, Doc? (Again)",
        year: 1972,
        filmId: 51553,
        cacheBustingKey: 'abc123',
      },
      { slug: 'slugless', title: 'Slugless' },
    ]);
    expect(parseWatchlistPage('<html><body>nothing here</body></html>')).toEqual([]);
  });
});

function depsRespondingWith(response: Response, username = 'gian'): LetterboxdDeps {
  return {
    username,
    fetch: async () => response,
  };
}

function recordingDeps(
  response: () => Response,
  urls: string[],
  username = 'gian',
): LetterboxdDeps {
  return {
    username,
    fetch: async (input) => {
      urls.push(String(input));
      return response();
    },
  };
}

describe('getWatchlist', () => {
  test('normalizes pages into MOVIE items with constructed posters and paged URLs', async () => {
    const items = await Effect.runPromise(
      getWatchlist(depsRespondingWith(new Response(PAGE, { status: 200 }))),
    );
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({
      id: 'letterboxd-tuner',
      title: 'Tuner',
      year: 2025,
      type: 'MOVIE',
      coverImage:
        'https://a.ltrbxd.com/resized/film-poster/1/2/3/4/8/7/8/1234878-tuner-0-600-0-900-crop.jpg?v=1e901a3e',
      externalIds: { letterboxd: 'tuner' },
    });
    expect(items[2].coverImage).toBe('');

    const urls: string[] = [];
    const deps = recordingDeps(() => new Response(PAGE), urls);
    await Effect.runPromise(getWatchlistPage(deps, { page: 1 }));
    await Effect.runPromise(getWatchlistPage(deps, { page: 2 }));
    expect(urls).toEqual([
      'https://letterboxd.com/gian/watchlist/',
      'https://letterboxd.com/gian/watchlist/page/2/',
    ]);
  });

  test('fails as a dead session without a username or on a 404, and surfaces page errors', async () => {
    const noUser = depsRespondingWith(new Response('', { status: 200 }), '');
    noUser.username = null;
    expect((await Effect.runPromise(Effect.flip(getWatchlist(noUser))))._tag).toBe(
      'ProviderAuthError',
    );
    expect(
      (
        await Effect.runPromise(
          Effect.flip(getWatchlist(depsRespondingWith(new Response('', { status: 404 })))),
        )
      )._tag,
    ).toBe('ProviderAuthError');
    expect(
      (
        await Effect.runPromise(
          Effect.flip(
            getWatchlistPage(depsRespondingWith(new Response('', { status: 500 })), { page: 4 }),
          ),
        )
      )._tag,
    ).toBe('ProviderNetworkError');
  });
});

describe('checkUsernameExists', () => {
  test('200 → true, 404 → false', async () => {
    const yes = await Effect.runPromise(
      checkUsernameExists({ fetch: async () => new Response('', { status: 200 }) }, 'dave'),
    );
    const no = await Effect.runPromise(
      checkUsernameExists({ fetch: async () => new Response('', { status: 404 }) }, 'nobody'),
    );
    expect(yes).toBe(true);
    expect(no).toBe(false);
  });
});
