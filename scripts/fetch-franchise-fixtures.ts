import * as Effect from 'effect/Effect';
import type { HttpFetch } from '@/lib/http/types';
import { anilistRequest } from '@/lib/providers/anilist/http';
import { getSeriesNeighbours } from '@/lib/providers/anilist/reads';
import { fetchAniZipEpisodeMap, fetchAniZipIds } from '@/lib/providers/mapping/anizip';
import { getTvSeasonLayout } from '@/lib/providers/tmdb/reads';

const OUTPUT = new URL('../src/features/log-media/hard-franchises.fixture.json', import.meta.url);
const ANILIST_DELAY_MS = 1500;

const FRANCHISES = [
  { name: 'The Apothecary Diaries', first: 161645, title: 'Kusuriya no Hitorigoto' },
  { name: 'Frieren', first: 154587, title: 'Sousou no Frieren' },
  { name: 'Dan Da Dan', first: 171018, title: 'Dandadan' },
  { name: 'Cyberpunk: Edgerunners', first: 120377, title: 'Cyberpunk: Edgerunners' },
  // Season 2 part 1
  { name: 'Mushoku Tensei', first: 146065, title: 'Mushoku Tensei II' },
];

const fetchHttp: HttpFetch = (input, init) => globalThis.fetch(input, init);
const anilistDeps = { fetch: fetchHttp, tokens: { get: () => null, set() {}, clear() {} } };
const tmdbToken = process.env.EXPO_PUBLIC_TMDB_TOKEN;
if (!tmdbToken) throw new Error('EXPO_PUBLIC_TMDB_TOKEN is missing');

async function fetchMedia(id: number) {
  const { Media } = await Effect.runPromise(
    anilistRequest<{
      Media: { title: { romaji: string | null; english: string | null }; episodes: number | null };
    }>(anilistDeps, 'query ($id: Int) { Media(id: $id) { title { romaji english } episodes } }', {
      variables: { id },
    }),
  );
  const { title, episodes } = Media;
  return { titles: [title.romaji ?? '', title.english ?? ''], episodes };
}

async function fetchFranchise({ name, first, title }: (typeof FRANCHISES)[number]) {
  const firstMedia = await fetchMedia(first);
  if (!firstMedia.titles.some((t) => t.toLowerCase().includes(title.toLowerCase()))) {
    const got = JSON.stringify(firstMedia.titles);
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
    const { episodes } = id === first ? firstMedia : await fetchMedia(id);
    const episodeMap = await fetchAniZipEpisodeMap(fetchHttp, { anilistId: id });

    cours.push({
      anilist: id,
      tvdb: ids.tvdb,
      ...(ids.mal != null ? { mal: ids.mal } : {}),
      episodes,
      prequel: neighbours.prequel,
      later: neighbours.later,
      map: [...(episodeMap ?? [])].sort(([a], [b]) => a - b),
    });
    queue.push(...neighbours.later);
    console.log(`${name}: cour ${id} (${episodes} eps)`);
  }

  if (cours.some((c) => c.map.length === 0)) {
    throw new Error(`${name}: a cour has no ani.zip episode map`);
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
