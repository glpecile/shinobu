import * as Effect from 'effect/Effect';
import type { HttpFetch } from '@/lib/http/types';
import { getEpisodeSchedule } from '@/lib/providers/anilist/episodes';
import { anilistRequest } from '@/lib/providers/anilist/http';
import { getSeriesNeighbours } from '@/lib/providers/anilist/reads';
import { fetchAniZipEpisodes, fetchAniZipIds } from '@/lib/providers/mapping/anizip';
import { getTvSeasonLayout } from '@/lib/providers/tmdb/reads';
import { getSimklItem, getSimklAnimeEpisodes } from '@/lib/providers/simkl/reads';
import { publicSimklId, readOnlyFetch } from './lib/log-plan-live';

const OUTPUT = new URL('../src/features/log-media/hard-franchises.fixture.json', import.meta.url);
const ANILIST_DELAY_MS = 2100;

const FRANCHISES = [
  { name: 'The Apothecary Diaries', first: 161645, title: 'Kusuriya no Hitorigoto' },
  { name: 'Frieren', first: 154587, title: 'Sousou no Frieren' },
  { name: 'Dan Da Dan', first: 171018, title: 'Dandadan' },
  { name: 'Cyberpunk: Edgerunners', first: 120377, title: 'Cyberpunk: Edgerunners' },
  { name: 'Mushoku Tensei', first: 108465, title: 'Mushoku Tensei', pins: [146065] },
  { name: 'Koori no Jouheki', first: 186497, title: 'Koori no Jouheki', pins: [213805] },
  { name: "Devils' Crest", first: 203275, title: 'Devils', pins: [203275] },
];

const fetchHttp: HttpFetch = readOnlyFetch;
const anilistDeps = { fetch: fetchHttp, tokens: { get: () => null, set() {}, clear() {} } };
const simklDeps = { ...anilistDeps, clientId: process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID ?? '' };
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

async function fetchFranchise({ name, first, title, pins }: (typeof FRANCHISES)[number]) {
  const titles = await fetchTitles(first);
  if (!titles.some((t) => t.toLowerCase().includes(title.toLowerCase()))) {
    const got = JSON.stringify(titles);
    throw new Error(`${name}: id ${first} is ${got}, expected "${title}"`);
  }

  const queue = [first, ...(pins ?? [])];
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
    const pinned = pins?.includes(id) ?? false;
    const simkl = pinned ? await publicSimklId(id) : null;
    const simklItem =
      simkl == null ? null : await Effect.runPromise(getSimklItem(simklDeps, { simklId: simkl }));
    if (id === first) {
      firstTvdb = ids?.tvdb ?? simklItem?.externalIds.tvdb;
      firstTmdb = ids?.tmdb ?? simklItem?.externalIds.tmdb;
    }
    if (id !== first && !pinned && (ids?.tvdb == null || ids.tvdb !== firstTvdb)) continue;

    const neighbours = await Effect.runPromise(getSeriesNeighbours(anilistDeps, { mediaId: id }));
    await Bun.sleep(ANILIST_DELAY_MS);
    const schedule = await Effect.runPromise(getEpisodeSchedule(anilistDeps, id));
    const rows = await fetchAniZipEpisodes(fetchHttp, { anilistId: id });
    if (
      schedule == null ||
      neighbours.later == null ||
      (!pinned && (rows == null || Object.keys(rows).length === 0 || schedule.episodes == null))
    ) {
      throw new Error(`${name}: missing episode or relation data for cour ${id}`);
    }
    const zipEpisodes = Object.fromEntries(
      Object.entries(rows ?? {}).flatMap(([key, row]) =>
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

    const simklEpisodes =
      simkl == null
        ? undefined
        : await Effect.runPromise(getSimklAnimeEpisodes(simklDeps, { simklId: simkl }));
    cours.push({
      anilist: id,
      zipIds: ids,
      ...(simklItem != null ? { simklIds: simklItem.externalIds } : {}),
      ...(ids?.tvdb != null ? { tvdb: ids.tvdb } : {}),
      ...(ids?.mal != null ? { mal: ids.mal } : {}),
      ...(simkl != null
        ? {
            simkl,
            simklEpisodes: simklEpisodes?.map(({ episode, type, date }) => ({
              episode,
              type,
              date,
            })),
          }
        : {}),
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
  cours.sort((a, b) => a.anilist - b.anilist);
  return { name, tmdb: firstTmdb, layout, cours };
}

const only = process.argv
  .find((arg) => arg.startsWith('--only='))
  ?.slice(7)
  .split(',')
  .map(Number);
if (
  only != null &&
  !FRANCHISES.some((f) => [f.first, ...(f.pins ?? [])].some((id) => only.includes(id)))
)
  throw new Error(`--only matches no franchise: ${only.join(',')}`);
const previous = only == null ? [] : (await Bun.file(OUTPUT).json()).franchises;
const franchises = [...previous];
for (const franchise of FRANCHISES) {
  if (only != null && ![franchise.first, ...(franchise.pins ?? [])].some((id) => only.includes(id)))
    continue;
  const fresh = await fetchFranchise(franchise);
  const index = franchises.findIndex((old) => old.name === fresh.name);
  if (index < 0) franchises.push(fresh);
  else franchises[index] = fresh;
}

const fetchedAt = new Date().toISOString().slice(0, 10);
await Bun.write(OUTPUT, `${JSON.stringify({ fetchedAt, franchises }, null, 2)}\n`);
