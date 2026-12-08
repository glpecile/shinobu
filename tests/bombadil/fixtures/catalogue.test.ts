import { expect, test } from 'bun:test';
import * as Effect from 'effect/Effect';

import { getAnimeCredits } from '@/lib/providers/anilist/credits';
import { getSeasonalAnime } from '@/lib/providers/anilist/reads';
import { getCalendar, getTrending } from '@/lib/providers/simkl/reads';
import * as tmdbReads from '@/lib/providers/tmdb/reads';

import { catalogue } from './catalogue.ts';
import { fixtureFetch } from './types.ts';

const fetch = fixtureFetch(catalogue);
const tokens = { get: () => null, set() {}, clear() {} };
const tmdb = { fetch, token: 'x' };
const simkl = { fetch, tokens, clientId: 'x' };
const anilist = { fetch, tokens };
const run = Effect.runPromise;

test('TMDB: a movie and a show with cast, crew and studios', async () => {
  for (const kind of ['movie', 'tv'] as const) {
    const details = JSON.stringify(
      await run(tmdbReads.getMediaCatalogue(tmdb, { kind, tmdbId: 120 })),
    );
    for (const field of ['cast', 'crew', 'studios'])
      expect(details).toMatch(new RegExp(`"${field}":\\[\\{`));
  }
});

test('TMDB: seasons with episodes, and one episode', async () => {
  const seasons = await run(tmdbReads.getTvSeasons(tmdb, { tmdbId: 1396 }));
  expect(seasons.length).toBeGreaterThan(2);
  for (const season of seasons) expect(season.episodes.length).toBeGreaterThan(0);
  const episode = await run(tmdbReads.getTvEpisode(tmdb, { tmdbId: 1396, season: 1, number: 1 }));
  expect(JSON.stringify(episode)).toContain('"title"');
});

test('TMDB: a person and a studio with a filmography', async () => {
  const person = await run(tmdbReads.getPerson(tmdb, { tmdbId: 17419 }));
  expect(person.rows.flatMap((row) => row.items).length).toBeGreaterThan(10);
  const studio = await run(tmdbReads.getStudio(tmdb, { tmdbId: 420 }));
  expect(studio.rows.flatMap((row) => row.items).length).toBeGreaterThan(10);
});

test('TMDB: search finds titles, people and studios', async () => {
  const query = 'harbor';
  expect((await run(tmdbReads.searchTitles(tmdb, { query }))).length).toBeGreaterThan(5);
  expect((await run(tmdbReads.searchPerson(tmdb, { query }))).length).toBeGreaterThan(2);
  expect((await run(tmdbReads.searchCompany(tmdb, { query }))).length).toBeGreaterThan(2);
});

test('AniList: a season and one show’s credits', async () => {
  const season = await run(getSeasonalAnime(anilist, { season: 'FALL', year: 2026, page: 1 }));
  expect(season.items.length).toBeGreaterThan(20);
  const credits = await run(getAnimeCredits(anilist, { mediaId: 1 }));
  expect(
    Math.min(credits.cast.length, credits.crew.length, credits.studios.length),
  ).toBeGreaterThan(0);
});

test('Simkl: trending titles and the calendars', async () => {
  for (const kind of ['movies', 'tv'] as const) {
    expect((await run(getTrending(simkl, kind))).length).toBeGreaterThan(10);
  }
  for (const kind of ['tv', 'anime', 'movie_release'] as const) {
    expect(Array.isArray(await run(getCalendar(simkl, kind)))).toBe(true);
  }
});
