import { describe, expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { LetterboxdDeps } from './deps';
import {
  getDiary,
  getDiaryPage,
  normalizeDiaryItem,
  parseDiaryFeed,
  parseDiaryPage,
} from './diary';

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:letterboxd="https://letterboxd.com" xmlns:tmdb="https://themoviedb.org">
<channel>
<title>davidehrlich's films</title>
<item>
  <title>The Dink, 2026 - ★★★</title>
  <link>https://letterboxd.com/davidehrlich/film/the-dink/</link>
  <guid isPermaLink="false">letterboxd-review-1407053961</guid>
  <pubDate>Wed, 22 Jul 2026 04:13:49 +1200</pubDate>
  <letterboxd:watchedDate>2026-07-21</letterboxd:watchedDate>
  <letterboxd:rewatch>No</letterboxd:rewatch>
  <letterboxd:filmTitle>The Dink</letterboxd:filmTitle>
  <letterboxd:filmYear>2026</letterboxd:filmYear>
  <letterboxd:memberRating>3.0</letterboxd:memberRating>
  <letterboxd:memberLike>Yes</letterboxd:memberLike>
  <tmdb:movieId>1361774</tmdb:movieId>
  <description><![CDATA[ <p><img src="https://a.ltrbxd.com/resized/film-poster/1/2/4/9/4/7/5/1249475-the-dink-0-600-0-900-crop.jpg?v=0f00f70cf0"/></p> <p>Fun.</p> ]]></description>
</item>
<item>
  <title>Obscure Short, 2019</title>
  <link>https://letterboxd.com/davidehrlich/film/obscure-short/</link>
  <guid isPermaLink="false">letterboxd-watch-1400000000</guid>
  <letterboxd:watchedDate>2026-07-20</letterboxd:watchedDate>
  <letterboxd:rewatch>Yes</letterboxd:rewatch>
  <letterboxd:filmTitle>Obscure Short</letterboxd:filmTitle>
  <letterboxd:filmYear>2019</letterboxd:filmYear>
  <description><![CDATA[ <p>No poster.</p> ]]></description>
</item>
</channel>
</rss>`;

const diaryRow = (
  id: number,
  date: string,
  film: string,
  { liked = false, review = false } = {},
) => `
<tr class="diary-entry-row viewing-poster-container -has-no-rating" data-viewing-id="${id}" data-owner="gian">
<td class="col-daydate"><a class="daydate" href="/gian/diary/films/for/${date}/">1</a></td>
<td class="col-production js-td-production"><div class="react-component figure" data-component-class="LazyPoster" ${film} data-postered-identifier='{&quot;uid&quot;:&quot;film:46175&quot;}'></div></td>
<td class="col-like"><span class="has-icon icon-16 icon-like"></span>${liked ? '<span class="has-icon icon-16 icon-liked hide-for-owner"></span>' : ''}</td>
<td class="col-review js-td-review ${review ? 'icon-status-on' : 'icon-status-off'}"></td>
</tr>`;
const PAGE = `<table><tbody>
${diaryRow(1652751509, '2026/12/25', 'data-item-name="Perfect Blue (1997)" data-item-slug="perfect-blue"', { liked: true })}
${diaryRow(1407053961, '2026/07/21', 'data-item-name="The Dink (2026)" data-item-slug="the-dink"', { review: true })}
<tr class="diary-entry-row"><td>no viewing</td></tr>
</tbody></table><a class="next" href="/gian/diary/films/page/2/">Older</a>`;

function deps(fetchImpl: LetterboxdDeps['fetch'], username = 'davidehrlich'): LetterboxdDeps {
  return { fetch: fetchImpl, username, session: null };
}

describe('Letterboxd diary', () => {
  const FETCHED = '2026-07-21T12:00:00.000Z';

  test('parses and normalizes feed items with and without a tmdb id', () => {
    const items = parseDiaryFeed(RSS);
    expect(items[0]).toEqual({
      guid: 'letterboxd-review-1407053961',
      slug: 'the-dink',
      title: 'The Dink',
      year: 2026,
      watchedDate: '2026-07-21',
      rewatch: false,
      liked: true,
      tmdbId: 1361774,
      posterUrl:
        'https://a.ltrbxd.com/resized/film-poster/1/2/4/9/4/7/5/1249475-the-dink-0-600-0-900-crop.jpg?v=0f00f70cf0',
    });
    expect(items[1]).toMatchObject({
      slug: 'obscure-short',
      title: 'Obscure Short',
      year: 2019,
      rewatch: true,
      liked: false,
    });
    expect(items[1].tmdbId).toBeUndefined();
    expect(
      parseDiaryFeed(RSS.replace('<letterboxd:memberLike>Yes', '<letterboxd:memberLike>No'))[0]
        .liked,
    ).toBe(false);

    const entry = normalizeDiaryItem(items[0], FETCHED);
    expect(entry).toMatchObject({
      id: 'letterboxd-letterboxd-review-1407053961',
      provider: 'letterboxd',
      watchedAt: '2026-07-21',
      dateOnly: true,
      liked: true,
    });
    expect(entry.item).toMatchObject({
      id: 'letterboxd-the-dink',
      type: 'MOVIE',
      externalIds: { letterboxd: 'the-dink', tmdb: 1361774 },
    });
    expect(entry.item.lastUpdated).toBe(FETCHED);

    const bare = normalizeDiaryItem(items[1], FETCHED);
    expect(bare.liked).toBe(false);
    expect(bare.item.externalIds.tmdb).toBeUndefined();
    expect(bare.item.externalIds.letterboxd).toBe('obscure-short');
    expect(bare.item.year).toBe(2019);
  });

  test('getDiary reads the RSS feed', async () => {
    const requested: string[] = [];
    const recording = deps(async (input) => {
      requested.push(String(input));
      return new Response(RSS, { status: 200 });
    });
    const entries = await Effect.runPromise(getDiary(recording));
    expect(requested).toEqual(['https://letterboxd.com/davidehrlich/rss/']);
    expect(entries).toHaveLength(2);
    expect(entries[0].provider).toBe('letterboxd');
  });

  test('getDiary fails on a dead profile, a non-feed body, or a missing username', async () => {
    const cases = [
      [deps(async () => new Response('', { status: 404 })), 'ProviderAuthError'],
      [
        deps(async () => new Response('<html>Not found</html>', { status: 200 })),
        'ProviderDecodeError',
      ],
      [deps(async () => new Response(RSS), ''), 'ProviderAuthError'],
    ] as const;
    for (const [row, [d, tag]] of cases.entries()) {
      const error = await Effect.runPromise(Effect.flip(getDiary(d)));
      expect({ row, tag: error._tag }).toEqual({ row, tag });
    }
  });

  test('a diary page row takes the id RSS gives the same log, and the page says if another follows', async () => {
    const [blue, dink, ...rest] = parseDiaryPage(PAGE, FETCHED);
    expect(rest).toEqual([]);
    expect(blue).toMatchObject({
      id: 'letterboxd-letterboxd-watch-1652751509',
      provider: 'letterboxd',
      watchedAt: '2026-12-25',
      dateOnly: true,
      liked: true,
      item: {
        id: 'letterboxd-perfect-blue',
        title: 'Perfect Blue',
        year: 1997,
        type: 'MOVIE',
        externalIds: { letterboxd: 'perfect-blue' },
      },
    });
    expect(dink.liked).toBe(false);
    expect(dink.id).toBe(normalizeDiaryItem(parseDiaryFeed(RSS)[0], FETCHED).id);

    const requested: string[] = [];
    const read = (html: string) =>
      Effect.runPromise(
        getDiaryPage(
          deps(async (input) => {
            requested.push(String(input));
            return new Response(html);
          }, 'gian'),
          3,
        ),
      );
    expect((await read(PAGE)).hasNextPage).toBe(true);
    expect(await read('<p>No diary entries yet</p>')).toEqual({ entries: [], hasNextPage: false });
    expect(requested[0]).toBe('https://letterboxd.com/gian/diary/films/page/3/');
  });
});
