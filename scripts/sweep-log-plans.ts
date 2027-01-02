import { QueryClient } from '@tanstack/react-query';
import * as Effect from 'effect/Effect';
import type { NormalizedMediaItem } from '@/types/media';
import type { LogMediaVariables } from '@/lib/core/log/fan-out';
import type { AniZipEpisodes } from '@/lib/providers/mapping/anizip';
import {
  installPlannerRuntime,
  publicSimklId,
  readOnlyFetch,
  requests,
  failures,
  now,
  saveSweep,
} from './lib/log-plan-live';
import {
  entryMappingProven,
  canonicalPlace,
  continuationPlace,
  entryTruth,
  anilistTruth,
  tableOffset,
  verdict,
  type Truth,
} from './lib/log-plan-oracle';

const started = performance.now();
for (const key of ['EXPO_PUBLIC_SIMKL_CLIENT_ID', 'EXPO_PUBLIC_TMDB_TOKEN']) {
  if (!process.env[key]) throw new Error(`${key} is missing`);
}
installPlannerRuntime();
const { planLog } = await import('@/lib/core/log/plan');
const { appEnv, runCore } = await import('@/state/env');
const { getEpisodeSchedule } = await import('@/lib/providers/anilist/episodes');
const { getSeriesNeighbours } = await import('@/lib/providers/anilist/reads');
const { getSimklItem, getSimklAnimeEpisodes, simklCombinedRelease } =
  await import('@/lib/providers/simkl/reads');
const { findByTvdbId, getTvSeasonLayout } = await import('@/lib/providers/tmdb/reads');
const deps = { fetch: readOnlyFetch, tokens: { get: () => null, set() {}, clear() {} } };
const simklDeps = { ...deps, clientId: process.env.EXPO_PUBLIC_SIMKL_CLIENT_ID! };
const pinned = [
  213805, 203275, 146065, 207191, 198727, 213658, 163134, 176301, 182255, 185660, 195539, 166873,
  195448,
];
/** TMDB places for pinned entries that ani.zip does not map. `first` is episode 1. */
const pinnedPlaces = new Map([[195448, { tmdb: 46195, season: 5, first: 15 }]]);
type Media = { id: number; title: { romaji: string }; episodes: number | null; status: string };
const shows = new Map<number, Media>();
async function page(query: string, variables: Record<string, unknown>) {
  const response = await readOnlyFetch('https://graphql.anilist.co', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const body = (await response.json()) as {
    data?: { Page: { pageInfo: { hasNextPage: boolean }; media: Media[] } };
    errors?: unknown[];
  };
  if (body.errors != null || body.data == null)
    throw new Error(`AniList query failed: ${JSON.stringify(body.errors)}`);
  return body.data.Page;
}
const fields = 'id title { romaji } episodes status';
for (let p = 1; p <= 2; p++) {
  const result = await page(
    `query($p:Int){Page(page:$p,perPage:50){pageInfo{hasNextPage} media(type:ANIME,status:RELEASING,format_in:[TV,TV_SHORT,ONA],isAdult:false,sort:POPULARITY_DESC){${fields}}}}`,
    { p },
  );
  for (const media of result.media) if (shows.size < 70) shows.set(media.id, media);
  if (!result.pageInfo.hasNextPage) break;
}
const pins = await page(
  `query($ids:[Int]){Page(perPage:50){pageInfo{hasNextPage} media(id_in:$ids,type:ANIME){${fields}}}}`,
  { ids: pinned },
);
for (const media of pins.media) shows.set(media.id, media);
for (const id of pinned)
  if (!shows.has(id)) throw new Error(`Pinned AniList entry ${id} is missing`);

interface Zip {
  mappings?: {
    anilist_id?: number;
    mal_id?: number;
    themoviedb_id?: string | number;
    thetvdb_id?: number;
  };
  episodes?: AniZipEpisodes;
}
async function zip(id: number): Promise<Zip | null> {
  const response = await readOnlyFetch(`https://api.ani.zip/mappings?anilist_id=${id}`);
  return response.status === 404 ? null : response.json();
}
const summary = new Map<string, number>();
const problems: string[] = [];
const plans: Record<string, unknown> = {};
let cases = 0;
let checked = 0;
const checkedPins = new Set<number>();
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
type LogPlan = Awaited<ReturnType<typeof planFor>>;
function planFor(variables: LogMediaVariables) {
  return runCore(planLog(appEnv(client), variables, ['anilist', 'simkl', 'serializd']));
}
/** What a plan sends to each tracker, for a comparison of two sweeps. */
function record(key: string, plan: LogPlan) {
  plans[key] = Object.fromEntries(
    plan.targets.map((provider) => [
      provider,
      plan.mappingSkips.get(provider) ??
        (provider === 'serializd'
          ? { tmdb: plan.variables.item.externalIds.tmdb, episodes: plan.variables.episodes }
          : {
              ids: plan.variables.item.externalIds,
              episodes:
                (provider === 'simkl' ? plan.simklEntryEpisodes : undefined) ??
                plan.variables.entryEpisodes ??
                null,
            }),
    ]),
  );
}
async function checkShow(media: Media) {
  try {
    const schedule = await Effect.runPromise(getEpisodeSchedule(deps, media.id));
    if (schedule == null) throw new Error('AniList schedule is missing');
    const aired = schedule.airing.filter((row) => row.airingAt * 1000 <= now);
    const latest =
      media.status === 'FINISHED'
        ? (media.episodes ?? 0)
        : Math.max(0, ...aired.map((row) => row.episode));
    if (latest < 1) {
      if (pinned.includes(media.id)) throw new Error('Pinned entry has no aired episodes');
      return;
    }
    const raw = await zip(media.id);
    const simklId = await publicSimklId(media.id);
    const simklItem =
      simklId == null ? null : await Effect.runPromise(getSimklItem(simklDeps, { simklId }));
    if (simklItem != null && simklItem.externalIds.anilist !== media.id)
      throw new Error('Simkl catalog identity differs from AniList');
    const rows =
      simklId == null ? [] : await Effect.runPromise(getSimklAnimeEpisodes(simklDeps, { simklId }));
    const tmdbDeps = { fetch: readOnlyFetch, token: process.env.EXPO_PUBLIC_TMDB_TOKEN! };
    const ownTvdb = raw?.mappings?.thetvdb_id;
    const tvdb = ownTvdb ?? simklItem?.externalIds.tvdb;
    const resolved =
      tvdb == null ? null : await Effect.runPromise(findByTvdbId(tmdbDeps, { tvdbId: tvdb }));
    const simklTmdb =
      ownTvdb == null || simklItem?.externalIds.tvdb === ownTvdb
        ? simklItem?.externalIds.tmdb
        : undefined;
    const pinnedPlace = pinnedPlaces.get(media.id);
    const tmdb =
      pinnedPlace?.tmdb ??
      resolved ??
      ((ownTvdb != null ? Number(raw?.mappings?.themoviedb_id) : 0) || simklTmdb);
    const layout =
      tmdb == null ? [] : await Effect.runPromise(getTvSeasonLayout(tmdbDeps, { tmdbId: tmdb }));
    const table = raw?.episodes ?? {};
    const regular = Object.keys(table).filter((key) => /^[1-9]\d*$/.test(key));
    const parts = simklCombinedRelease(
      rows,
      schedule,
      regular.length === 1 ? (table[regular[0]]?.length ?? null) : null,
    );
    const offset = tableOffset(schedule, table);
    let canonical = (n: number): Truth => canonicalPlace(table, offset, n, layout);
    if (pinnedPlace != null) {
      canonical = (n) => ({ season: pinnedPlace.season, number: pinnedPlace.first + n - 1 });
    } else if (Object.keys(table).length === 0 && raw != null && tmdb != null) {
      const neighbours = await Effect.runPromise(getSeriesNeighbours(deps, { mediaId: media.id }));
      if (
        neighbours.later?.length === 0 &&
        neighbours.prequel === 'none' &&
        layout.filter((s) => s.season > 0).length === 1
      ) {
        const season = layout.find((s) => s.season > 0)!;
        canonical = (n) =>
          n <= season.episodeCount ? { season: season.season, number: n } : undefined;
      } else if (
        neighbours.later?.length === 0 &&
        neighbours.prequel != null &&
        neighbours.prequel !== 'none'
      ) {
        const prequel = await zip(neighbours.prequel.id);
        const count = neighbours.prequel.episodes;
        const prequelSchedule = await Effect.runPromise(
          getEpisodeSchedule(deps, neighbours.prequel.id),
        );
        const prequelOffset =
          prequelSchedule == null
            ? undefined
            : tableOffset(prequelSchedule, prequel?.episodes ?? {});
        const sharedTvdb = tvdb != null && prequel?.mappings?.thetvdb_id === tvdb;
        if (
          (sharedTvdb || Number(prequel?.mappings?.themoviedb_id) === tmdb) &&
          prequelOffset === 0
        ) {
          canonical = (n) => continuationPlace(prequel?.episodes ?? {}, count, n, layout);
        }
      }
    }
    const base: NormalizedMediaItem = {
      id: `anilist-${media.id}`,
      title: media.title.romaji,
      type: 'ANIME',
      coverImage: '',
      currentProgress: 0,
      progressUnit: 'episode',
      lastUpdated: '',
      ...(media.episodes != null ? { totalEpisodes: media.episodes } : {}),
      externalIds: {
        anilist: media.id,
        ...(raw?.mappings?.mal_id != null ? { mal: raw.mappings.mal_id } : {}),
      },
    };
    const samples: { origin: 'anilist' | 'simkl'; n: number; item: NormalizedMediaItem }[] = [
      ...new Set([1, latest]),
    ].map((n) => ({ origin: 'anilist', n, item: base }));
    if (simklItem != null) {
      const last = Math.max(
        0,
        ...rows
          .filter((r) => r.type === 'episode' && Date.parse(r.date ?? '') <= now)
          .map((r) => r.episode ?? 0),
      );
      for (const n of new Set(
        [1, last].filter(
          (candidate) =>
            candidate > 0 && rows.some((r) => r.type === 'episode' && r.episode === candidate),
        ),
      ))
        samples.push({
          origin: 'simkl',
          n,
          item: { ...base, id: `simkl-${simklId}`, externalIds: simklItem.externalIds },
        });
    }
    let proved = 0;
    for (const sample of samples) {
      const source = sample.origin === 'simkl' ? { entryEpisodeSource: 'simkl' as const } : {};
      const plan = await planFor({ item: sample.item, entryEpisodes: [sample.n], ...source });
      cases++;
      const name = `${media.id} ${sample.origin}`;
      record(`${name} e${sample.n}`, plan);
      const whole = Array.from({ length: Math.min(sample.n, 30) }, (_, i) => sample.n - i).sort(
        (a, b) => a - b,
      );
      const { item } = sample;
      record(`${name} to ${sample.n}`, await planFor({ item, entryEpisodes: whole, ...source }));
      record(
        `${name} next after ${sample.n}`,
        await planFor({ item, entryEpisodes: [sample.n + 1], ...source }),
      );
      record(
        `${name} replay e${sample.n}`,
        await planFor({ item, entryEpisodes: [sample.n], replay: 'sweep' }),
      );
      const placed = plan.mappingSkips.has('serializd') ? undefined : plan.variables.episodes;
      if (placed != null)
        record(
          `${name} canonical e${sample.n}`,
          await planFor({
            item: { ...item, id: `tmdb-tv-${tmdb}`, type: 'TV', externalIds: plan.item.externalIds },
            episodes: placed,
          }),
        );
      const planTmdb = plan.variables.item.externalIds.tmdb;
      if (
        tmdb != null &&
        plan.targets.includes('serializd') &&
        !plan.mappingSkips.has('serializd') &&
        planTmdb !== tmdb
      )
        problems.push(
          `${media.id} ${media.title.romaji} | ${sample.origin} e${sample.n} -> serializd | wrong-show: expected TMDB ${tmdb}, got ${planTmdb}`,
        );
      const ani =
        sample.origin === 'anilist' ? sample.n : (parts ?? anilistTruth(schedule, rows, sample.n));
      const expectedSimkl =
        sample.origin === 'simkl'
          ? sample.n
          : parts == null
            ? entryTruth(schedule, rows, sample.n)
            : sample.n === parts
              ? 1
              : 'special';
      /** The last of all the parts that one combined Simkl episode logs. */
      const lastPart = <T>(batch: readonly T[] | undefined) =>
        sample.origin === 'simkl' && parts != null && batch?.length === parts
          ? batch.slice(-1)
          : batch;
      const expectedCanonical = typeof ani === 'number' ? canonical(ani) : undefined;
      const proven = entryMappingProven(schedule, table, rows, ani ?? 0, now);
      const actualAni = plan.variables.entryEpisodes;
      const actualSimkl = plan.simklEntryEpisodes ?? plan.variables.entryEpisodes;
      for (const [provider, expected, actual, requireMapping] of [
        [
          'anilist',
          ani,
          lastPart(actualAni),
          sample.origin === 'anilist' || proven || parts != null,
        ],
        ['simkl', expectedSimkl, actualSimkl, sample.origin === 'simkl' || proven],
        [
          'serializd',
          expectedCanonical,
          lastPart(plan.variables.episodes),
          sample.origin === 'anilist' || proven || parts != null,
        ],
      ] as const) {
        const skipped = plan.mappingSkips.has(provider) || !plan.targets.includes(provider);
        const result = verdict(expected, actual, skipped, requireMapping);
        const reason = plan.mappingSkips.get(provider) ?? (skipped ? 'target absent' : result);
        const key = `${result} | ${provider} | ${reason}`;
        summary.set(key, (summary.get(key) ?? 0) + 1);
        if (result === 'ok') {
          checked++;
          if (provider !== sample.origin) proved++;
        }
        if (result === 'wrong-skip' || result === 'wrong-number')
          problems.push(
            `${media.id} ${media.title.romaji} | ${sample.origin} e${sample.n} -> ${provider} | ${result}: ${reason} | expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
          );
      }
    }
    if (proved > 0) checkedPins.add(media.id);
    console.log(
      `${media.id} ${media.title.romaji}: ${samples.length} plans, ${proved} cross-provider checks`,
    );
  } catch (error) {
    failures.push(`${media.id} ${media.title.romaji}: ${String(error)}`);
  }
}
const queue = shows.values();
const work = async () => {
  for (const media of queue) await checkShow(media);
};
await Promise.all([work(), work(), work(), work()]);
client.clear();
await saveSweep(plans);
for (const id of [213805, 203275, 146065, 195448])
  if (!checkedPins.has(id)) failures.push(`No proved cross-provider plan for pinned entry ${id}`);
if (checked === 0) failures.push('No plans were checked');
console.log('\nPer-reason summary:');
for (const [reason, count] of [...summary].sort(([a], [b]) => a.localeCompare(b)))
  console.log(`${count} ${reason}`);
for (const problem of problems) console.error(problem);
const errors = [...new Set(failures)];
for (const error of errors) console.error(`ERROR ${error}`);
console.log(
  `${shows.size} shows, ${cases} plans, ${checked} proved targets, ${problems.length} wrong cases, ${errors.length} errors; ${(performance.now() - started).toFixed(0)} ms; requests ${JSON.stringify(Object.fromEntries(requests))}`,
);
process.exitCode = problems.length > 0 || errors.length > 0 ? 1 : 0;
