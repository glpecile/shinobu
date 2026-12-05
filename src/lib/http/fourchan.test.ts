import { expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import type { HttpFetch } from '@/lib/http/types';
import type { NormalizedMediaItem } from '@/types/media';

import {
  discussionBoards,
  getDiscussionCatalog,
  indexThread,
  matchDiscussionThreads,
  plainText,
} from './fourchan';

const item: NormalizedMediaItem = {
  id: 'anilist-1',
  title: "The World's Strongest Witch",
  type: 'ANIME',
  titles: { romaji: 'Sekai Saikyou no Majo, Hajimemashita' },
  coverImage: '',
  currentProgress: 0,
  progressUnit: 'episode',
  lastUpdated: '',
  externalIds: {},
};

const exampleFetch: HttpFetch = async () =>
  new Response(
    JSON.stringify([
      {
        threads: [
          {
            no: 291481805,
            sub: 'Sekai Saikyou no Majo, Hajimemashita / The World&#039;s Strongest Witch',
            com: 'What a great first episode.',
            tim: 1791440116967699,
          },
        ],
      },
    ]),
  );

test('finds the supplied live thread through either title without claiming an episode number', async () => {
  const catalog = await Effect.runPromise(getDiscussionCatalog(exampleFetch, 'a'));
  for (const title of [item.title, item.titles!.romaji!]) {
    expect(matchDiscussionThreads(catalog, { ...item, title, titles: {} }, 1, 1)).toEqual([
      {
        id: 291481805,
        episodeSpecific: false,
        title: "Sekai Saikyou no Majo, Hajimemashita / The World's Strongest Witch",
        image: 'https://i.4cdn.org/a/1791440116967699s.jpg',
      },
    ]);
  }
});

test('filters explicit episode/season mismatches and title substrings but keeps general discussions', () => {
  const show = { ...item, title: 'Arcane', titles: {} };
  expect(
    matchDiscussionThreads(
      [
        { id: 1, subject: 'Arcane S02E03', opening: '' },
        { id: 2, subject: 'Arcane episode 03', opening: '' },
        { id: 3, subject: 'Arcane S01E03', opening: '' },
        { id: 4, subject: 'Arcane ep. 4', opening: '' },
        { id: 5, subject: 'Arcanely unrelated episode 3', opening: '' },
        { id: 6, subject: 'General', opening: '<b>ARCANE</b> discussion' },
      ].map(indexThread),
      show,
      2,
      3,
    ),
  ).toEqual([
    { id: 6, title: 'General', image: '', episodeSpecific: false },
    { id: 2, title: 'Arcane episode 03', image: '', episodeSpecific: true },
    { id: 1, title: 'Arcane S02E03', image: '', episodeSpecific: true },
  ]);
});

test('rejects unavailable or malformed catalogs rather than reporting no matching threads', async () => {
  for (const response of [
    new Response('', { status: 503 }),
    new Response('[{"threads":[{"no":"bad"}]}]'),
  ]) {
    const fetch: HttpFetch = async () => response;
    await expect(Effect.runPromise(getDiscussionCatalog(fetch, 'co'))).rejects.toThrow();
  }
});

test('web uses the same-origin catalog proxy while native keeps the direct API', async () => {
  const original = process.env.EXPO_OS;
  try {
    for (const [platform, expectedUrl] of [
      ['web', '/api/fourchan/a/catalog.json'],
      ['ios', 'https://a.4cdn.org/a/catalog.json'],
    ]) {
      process.env.EXPO_OS = platform;
      const fetch: HttpFetch = async (url) => {
        expect(url).toBe(expectedUrl);
        return exampleFetch(url);
      };
      const catalog = await Effect.runPromise(getDiscussionCatalog(fetch, 'a'));
      expect(catalog[0]?.id).toBe(291481805);
    }
  } finally {
    if (original == null) delete process.env.EXPO_OS;
    else process.env.EXPO_OS = original;
  }
});

test('matches known aliases and contextual initials, not incidental acronyms', () => {
  const show = {
    ...item,
    title: 'Attack on Titan',
    titles: {},
    titleAliases: ['Shingeki no Kyojin'],
  };
  const catalog = [
    { id: 1, subject: 'Shingeki no Kyojin', opening: '' },
    { id: 2, subject: '/aot/ general', opening: '' },
    { id: 3, subject: 'AOT episode 2', opening: '' },
    { id: 4, subject: 'AOT soundtrack', opening: '' },
    { id: 5, subject: 'Other discussion', opening: 'AOT' },
    { id: 6, subject: 'Attack on Titan general', opening: '' },
    { id: 7, subject: 'Shingeki no Kyojin discussion', opening: '' },
    { id: 8, subject: '/aot/ thread', opening: '' },
  ].map(indexThread);
  expect(matchDiscussionThreads(catalog, show, 1, 1).map((thread) => thread.id)).toEqual([
    8, 7, 6, 2, 1,
  ]);
  expect(
    matchDiscussionThreads(catalog, { ...show, type: 'MOVIE' }).map((thread) => thread.id),
  ).toEqual([8, 7, 6, 3, 2, 1]);
});

test('includes horror generals only for horror media without applying episode filters to them', () => {
  const catalog = [
    { id: 1, subject: 'Horror general', opening: 'Discuss episode 9 here' },
    { id: 2, subject: '/hsg/ - Horror & Supernatural General', opening: '' },
    { id: 3, subject: 'Horror movies discussion', opening: '' },
    { id: 4, subject: 'Other discussion', opening: 'Horror general' },
    { id: 5, subject: 'Alien horror thread', opening: '' },
    { id: 6, subject: 'Test series episode 9', opening: '' },
  ].map(indexThread);
  const show = {
    ...item,
    title: 'Test series',
    titles: {},
    type: 'TV' as const,
    genres: ['horror'],
  };
  expect(
    matchDiscussionThreads(catalog, show, 1, 2).map(({ id, episodeSpecific }) => ({
      id,
      episodeSpecific,
    })),
  ).toEqual([3, 2, 1].map((id) => ({ id, episodeSpecific: false })));
  expect(matchDiscussionThreads(catalog, { ...show, type: 'MOVIE' }).map(({ id }) => id)).toEqual([
    6, 3, 2, 1,
  ]);
  expect(matchDiscussionThreads(catalog, { ...show, genres: ['Drama'] }, 1, 2)).toEqual([]);
});

test('does not expose spoiler-marked or deleted opening-post thumbnails', async () => {
  const response = new Response(
    JSON.stringify([
      {
        threads: [{ no: 1, tim: 123, spoiler: 1 }, { no: 2, tim: 456, filedeleted: 1 }, { no: 3 }],
      },
    ]),
  );
  const fetch: HttpFetch = async () => response;
  const catalog = await Effect.runPromise(getDiscussionCatalog(fetch, 'a'));
  expect(catalog.map((thread) => thread.image)).toEqual(['', '', '']);
});

test('picks the boards for anime, animated films and live action', () => {
  const tv = { ...item, type: 'TV' as const };
  expect(discussionBoards(item)).toEqual(['a']);
  expect(discussionBoards({ ...item, isFilm: false })).toEqual(['a']);
  expect(discussionBoards({ ...tv, externalIds: { anilist: 1 } })).toEqual(['a']);
  expect(discussionBoards({ ...tv, externalIds: { mal: 1 } })).toEqual(['a']);
  expect(discussionBoards({ ...item, isFilm: true })).toEqual(['a', 'tv', 'co']);
  expect(discussionBoards({ ...tv, type: 'MOVIE', externalIds: { mal: 1 } })).toEqual([
    'a',
    'tv',
    'co',
  ]);
  expect(discussionBoards(tv)).toEqual(['tv', 'co']);
  expect(discussionBoards({ ...tv, type: 'MOVIE' })).toEqual(['tv', 'co']);
});

test('turns 4chan markup and entities into plain text', () => {
  expect(plainText('a<br>b<span class="q">c</span>')).toBe('a b c ');
  expect(plainText('&#65;&#x42;&#X4a;&#x1F600;')).toBe('ABJ😀');
  expect(plainText('a&#1114111;b&#1114112;c')).toBe(`a${String.fromCodePoint(0x10ffff)}b c`);
  expect(plainText('&amp;|&quot;|&apos;|&lt;|&gt;|&nbsp;|&QUOT;')).toBe(`&|"|'| | | |"`);
});

test('indexes normalized text, episode markers and discussion context', () => {
  expect(indexThread({ id: 1, subject: 'Don’t  --  Stop', opening: '' })).toMatchObject({
    subjectText: ' dont stop ',
    text: ' dont stop ',
  });
  expect(
    indexThread({ id: 1, subject: 'S01 E03 Ep.5 Episode #6 episode # 7 Ep8', opening: '' })
      .markers,
  ).toEqual([
    { season: 1, number: 3 },
    { number: 5 },
    { number: 6 },
    { number: 7 },
    { number: 8 },
  ]);
  expect(indexThread({ id: 1, subject: 'AOT GENERAL', opening: '' }).subjectHasContext).toBe(true);
  for (const subject of [
    'Horror and supernatural general',
    'Horror movie general',
    'Horror film thread',
    'Horror show discussion',
  ]) {
    expect([subject, indexThread({ id: 1, subject, opening: '' }).horrorGeneral]).toEqual([
      subject,
      true,
    ]);
  }
});

test('reads the catalog with the abort signal and keeps post-less threads blank', async () => {
  const signals: unknown[] = [];
  const fetch: HttpFetch = async (_url, init) => {
    signals.push(init?.signal);
    return new Response(JSON.stringify([{ threads: [{ no: 1, tim: 0 }, { no: 2, tim: 1 }] }]));
  };
  const catalog = await Effect.runPromise(getDiscussionCatalog(fetch, 'tv'));
  expect(signals[0]).toBeInstanceOf(AbortSignal);
  expect(catalog).toEqual([
    indexThread({ id: 1, subject: '', opening: '', image: '' }),
    indexThread({ id: 2, subject: '', opening: '', image: 'https://i.4cdn.org/tv/1s.jpg' }),
  ]);
});

test('an error status fails the catalog read even with a JSON body', async () => {
  const error = await Effect.runPromise(
    getDiscussionCatalog(async () => new Response('[]', { status: 500 }), 'a'),
  ).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toBe('Could not load discussion catalog');
  expect(((error as Error).cause as Error).message).toBe('4chan catalog: 500');
});

test('matches through every listed title and skips blank or short aliases', () => {
  const show = {
    ...item,
    title: 'Arcane',
    titles: { english: null as unknown as string, romaji: 'Arukein', native: '  ' },
    titleAliases: ['!!!', 'A Bunch Of Cool Dudes Every Friday'],
    type: 'TV' as const,
  };
  const catalog = [
    { id: 0, subject: 'Arcane', opening: '' },
    { id: 1, subject: '', opening: '' },
    { id: 2, subject: 'A general', opening: '' },
    { id: 3, subject: 'abocdef general', opening: '' },
    { id: 4, subject: 'Arukein', opening: '' },
    { id: 5, subject: '  ', opening: 'arcane talk' },
  ].map(indexThread);
  expect(matchDiscussionThreads(catalog, show)).toEqual([
    { id: 5, title: 'Arcane', image: '', episodeSpecific: false },
    { id: 4, title: 'Arukein', image: '', episodeSpecific: false },
  ]);
});

test('keeps a thread when any marker is the episode, and only flags episode threads for an episode', () => {
  const show = { ...item, title: 'Arcane', titles: {}, type: 'TV' as const };
  const catalog = [
    { id: 1, subject: 'Arcane episode 3 and episode 4', opening: '' },
    { id: 2, subject: 'Arcane S02E04', opening: '' },
  ].map(indexThread);
  expect(matchDiscussionThreads(catalog, show, 2, 3).map(({ id }) => id)).toEqual([1]);
  expect(matchDiscussionThreads(catalog, show).map((t) => [t.id, t.episodeSpecific])).toEqual([
    [2, false],
    [1, false],
  ]);
  const horror = { ...show, genres: ['Drama', 'Horror'] };
  expect(
    matchDiscussionThreads([indexThread({ id: 9, subject: 'Horror general', opening: '' })], horror)
      .map(({ id }) => id),
  ).toEqual([9]);
  expect(
    matchDiscussionThreads([indexThread({ id: 4, subject: '/AOT/ soundtrack', opening: '' })], {
      ...show,
      title: 'Attack on Titan',
    }).map(({ id }) => id),
  ).toEqual([4]);
});
