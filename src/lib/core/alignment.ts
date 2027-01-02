import * as Effect from 'effect/Effect';

import {
  buildAlignment,
  type Alignment,
  type AlignmentFacts,
} from '@/lib/providers/mapping/alignment';
import type { AniZipEpisodeMapping } from '@/lib/providers/mapping/anizip';
import type { NormalizedMediaItem } from '@/types/media';

import type { CachedRead, ShinobuEnv } from './env';
import {
  cachedAiredPlacement,
  cachedAniListLaterCours,
  cachedAniListPrequel,
  cachedAniZipEpisodeMap,
  cachedAniZipIds,
  cachedSimklDates,
  cachedTmdbTvIdByTvdb,
} from './mapping';
import { mappingQueryKeys } from './query-keys';

const HOUR_MS = 60 * 60_000;

export interface AlignmentRequest {
  anilist: number;
  /** The last episode that the caller logs or shows. */
  through?: number;
  /** The episode count of the entry. */
  total?: number;
  /** Compares the lists of Simkl and AniList when ani.zip has no table. */
  simkl?: boolean;
  /** The Simkl id of a library entry. Also finds a combined release in a table of one row. */
  simklId?: number;
  /** Finds the season of episodes that ani.zip does not have. The ids are those of the show. */
  show?: Pick<NormalizedMediaItem['externalIds'], 'tvdb' | 'tmdb'>;
}

/** The prequel that an entry without a table continues, when the prequel is of the same show. */
const lastCour = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  anilist: number,
  show: NonNullable<AlignmentRequest['show']>,
): Effect.fn.Return<AlignmentFacts['lastCour'], unknown> {
  const [prequel, later] = yield* Effect.all(
    [cachedAniListPrequel(env, anilist), cachedAniListLaterCours(env, anilist)],
    { concurrency: 'unbounded' },
  );
  if (later?.length !== 0) return null;
  if (prequel === 'none') return { prequel };
  if (prequel == null) return {};
  const ids = yield* cachedAniZipIds(env, { anilistId: prequel.id });
  const sameShow =
    ids?.tvdb != null &&
    (show.tvdb != null
      ? ids.tvdb === show.tvdb
      : show.tmdb != null && (yield* cachedTmdbTvIdByTvdb(env, ids.tvdb)) === show.tmdb);
  if (!sameShow) return {};
  const table = yield* cachedAniZipEpisodeMap(env, prequel.id);
  return table === 'unverified' ? {} : { prequel: { table, episodes: prequel.episodes } };
});

/** The facts for an entry without a table: its air dates, then the cours around it. */
const seasonFacts = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  anilist: number,
  show: AlignmentRequest['show'],
): Effect.fn.Return<Pick<AlignmentFacts, 'aired' | 'lastCour'>, unknown> {
  if (show == null) return {};
  const aired = yield* cachedAiredPlacement(env, anilist);
  return aired != null && aired.tmdb === show.tmdb
    ? { aired: aired.episodes }
    : { lastCour: yield* lastCour(env, anilist, show) };
});

/**
 * The alignment of one AniList entry. Each list it reads stays cached for an hour. It reads
 * more than the ani.zip table only when that table does not settle what the request needs.
 */
export const cachedAlignment = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  { anilist, through = 0, total, simkl = false, simklId, show }: AlignmentRequest,
): Effect.fn.Return<Alignment, unknown> {
  const table = yield* cachedAniZipEpisodeMap(env, anilist);
  const facts: AlignmentFacts = { table, through, total };
  if (table === 'unverified') return buildAlignment(facts);
  if (table != null && table.size > 0) {
    const late = show != null && through > Math.max(...table.keys());
    const isLast = late && (yield* cachedAniListLaterCours(env, anilist))?.length === 0;
    const dates =
      simklId != null && table.size === 1 && through > 1
        ? yield* cachedSimklDates(env, anilist, simklId)
        : null;
    return buildAlignment({ ...facts, dates, lastCour: isLast ? {} : null });
  }
  const [dates, season] = yield* Effect.all(
    [
      simkl ? cachedSimklDates(env, anilist, simklId) : Effect.succeed(null),
      seasonFacts(env, anilist, show),
    ],
    { concurrency: 'unbounded' },
  );
  return buildAlignment({ ...facts, dates, ...season });
});

/** The alignment that the ani.zip table alone gives. */
export function tableAlignment(table: AniZipEpisodeMapping): Alignment {
  return buildAlignment({ table });
}

/** The alignment with the Simkl list, up to episode `through`, for a screen. */
export function simklAlignmentRead(
  env: ShinobuEnv,
  anilist: number,
  through: number,
  simklId: number,
): CachedRead<Alignment> {
  return {
    key: mappingQueryKeys.alignment(anilist, through, simklId),
    run: () => cachedAlignment(env, { anilist, through, simkl: true, simklId }),
    staleMs: (alignment) =>
      alignment?.every(({ simkl }) => 'episodes' in simkl && simkl.evidence !== 'inferred') === true
        ? HOUR_MS
        : 0,
    gcMs: HOUR_MS,
  };
}
