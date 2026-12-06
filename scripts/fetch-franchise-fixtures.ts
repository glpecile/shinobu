import * as Effect from 'effect/Effect';
import type { HttpFetch } from '@/lib/http/types';
import { getEpisodeSchedule } from '@/lib/providers/anilist/episodes';
import { anilistRequest } from '@/lib/providers/anilist/http';
import { getSeriesNeighbours } from '@/lib/providers/anilist/reads';
import { fetchAniZipEpisodes, fetchAniZipIds } from '@/lib/providers/mapping/anizip';
import { getTvSeasonLayout } from '@/lib/providers/tmdb/reads';

const OUTPUT = new URL('../src/features/log-media/hard-franchises.fixture.json', import.meta.url);
const ANILIST_DELAY_MS = 1500;

const FRANCHISES = [
  { name: 'The Apothecary Diaries', first: 161645, title: 'Kusuriya no Hitorigoto' },
  { name: 'Frieren', first: 154587, title: 'Sousou no Frieren' },
  { name: 'Dan Da Dan', first: 171018, title: 'Dandadan' },
  { name: 'Cyberpunk: Edgerunners', first: 120377, title: 'Cyberpunk: Edgerunners' },
  { name: 'Mushoku Tensei', first: 108465, title: 'Mushoku Tensei' },
];

const fetchHttp: HttpFetch = (input, init) => globalThis.fetch(input, init);
const anilistDeps = { fetch: fetchHttp, tokens: { get: () => null, set() {}, clear() {} } };
const tmdbToken = process.env.EXPO_PUBLIC_TMDB_TOKEN;
if (!tmdbToken) throw new Error('EXPO_PUBLIC_TMDB_TOKEN is missing');

async function fetchTitles(id: number) {
  const { Media } = await Effect.runPromise(
    anilistRequest<{
      Media: { title: { romaji: string | null; english: string | null } };
    }>(anilistDeps, 'query ($id: Int) { Media(id: $id) { title { romaji english } } }', {
      variables: { id },
    }),
  );
  return [Media.title.romaji ?? '', Media.title.english ?? ''];
}

async function fetchFranchise({ name, first, title }: (typeof FRANCHISES)[number]) {
  const titles = await fetchTitles(first);
  if (!titles.some((t) => t.toLowerCase().includes(title.toLowerCase()))) {
    const got = JSON.stringify(titles);
    throw new Error(`${name}: id ${first} is ${got}, expected "${title}"`);
  }

  const queue = [first];
  const visited = new Set<number>();
  const cours = [];
  let firstTvdb: number | undefined;
  let firstTmdb: number | undefined;
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (visited.has(id)) continue;
    visited.add(id);

    await Bun.sleep(ANILIST_DELAY_MS);
    const ids = await fetchAniZipIds(fetchHttp, { anilistId: id });
    if (id === first) {
      if (ids?.tvdb == null) throw new Error(`${name}: ani.zip has no TVDB id for ${first}`);
      firstTvdb = ids.tvdb;
      firstTmdb = ids.tmdb;
    }
    if (ids?.tvdb == null || ids.tvdb !== firstTvdb) continue;

    const neighbours = await Effect.runPromise(getSeriesNeighbours(anilistDeps, { mediaId: id }));
    await Bun.sleep(ANILIST_DELAY_MS);
    const schedule = await Effect.runPromise(getEpisodeSchedule(anilistDeps, id));
    const rows = await fetchAniZipEpisodes(fetchHttp, { anilistId: id });
    if (
      rows == null ||
      Object.keys(rows).length === 0 ||
      schedule?.episodes == null ||
      neighbours.later == null
    ) {
      throw new Error(`${name}: missing episode or relation data for cour ${id}`);
    }
    const zipEpisodes = Object.fromEntries(
      Object.entries(rows).flatMap(([key, row]) =>
        row == null
          ? []
          : [
              [
                key,
                {
                  seasonNumber: row.seasonNumber,
                  episodeNumber: row.episodeNumber,
                  absoluteEpisodeNumber: row.absoluteEpisodeNumber,
                  airDate: row.airDate,
                },
              ],
            ],
      ),
    );

    cours.push({
      anilist: id,
      tvdb: ids.tvdb,
      ...(ids.mal != null ? { mal: ids.mal } : {}),
      ...schedule,
      prequel: neighbours.prequel,
      later: neighbours.later,
      zipEpisodes,
    });
    queue.push(...neighbours.later);
    console.log(`${name}: cour ${id} (${schedule.episodes} eps)`);
  }

  if (firstTmdb == null) throw new Error(`${name}: no TMDB id for ${first}`);
  const layout = await Effect.runPromise(
    getTvSeasonLayout({ fetch: fetchHttp, token: tmdbToken! }, { tmdbId: firstTmdb }),
  );
  return { name, tmdb: firstTmdb, layout, cours };
}

const franchises = [];
for (const franchise of FRANCHISES) franchises.push(await fetchFranchise(franchise));

const fetchedAt = new Date().toISOString().slice(0, 10);
await Bun.write(OUTPUT, `${JSON.stringify({ fetchedAt, franchises }, null, 2)}\n`);
