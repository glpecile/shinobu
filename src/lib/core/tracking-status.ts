import * as Effect from 'effect/Effect';

import { setAniListTrackingStatus } from '@/lib/providers/anilist/writes';
import { setHardcoverTrackingStatus } from '@/lib/providers/hardcover/writes';
import { resolveWriteTargets, splitWriteTargets } from '@/lib/providers/routing';
import { setSerializdTrackingStatus } from '@/lib/providers/serializd/tracking';
import { findLibraryEntry } from '@/lib/providers/simkl/library';
import { getAllItems } from '@/lib/providers/simkl/reads';
import { setSimklTrackingStatus } from '@/lib/providers/simkl/writes';
import {
  Provider,
  type ProviderId,
  type TrackingStatus,
  type WriteAdapter,
} from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import { enrichExternalIds } from './enrich';
import type { ShinobuEnv } from './env';
import { runProviderWrites, type ProviderWriteReport } from './log/fan-out';
import { serializdTracking } from './reads';

interface TrackingStatusPayload {
  item: NormalizedMediaItem;
  status: TrackingStatus;
}

export interface TrackingStatusVariables {
  status: TrackingStatus;
  providers: ProviderId[];
}

function trackingAdapters(
  env: ShinobuEnv,
): Partial<Record<ProviderId, WriteAdapter<TrackingStatusPayload>>> {
  return {
    [Provider.AniList]: ({ item, status }) =>
      Effect.runPromise(setAniListTrackingStatus(env.anilist, item, status)),
    [Provider.Simkl]: ({ item, status }) =>
      Effect.runPromise(
        Effect.flatMap(getAllItems(env.simkl, {}), (library) =>
          setSimklTrackingStatus(env.simkl, findLibraryEntry(library, item), status),
        ),
      ),
    [Provider.Hardcover]: ({ item, status }) =>
      Effect.runPromise(setHardcoverTrackingStatus(env.hardcover, item, status)),
    [Provider.Serializd]: async ({ item, status }) => {
      const tmdbId = item.externalIds.tmdb;
      const current =
        tmdbId == null ? null : await Effect.runPromise(serializdTracking(env, tmdbId));
      return Effect.runPromise(setSerializdTrackingStatus(env.serializd, item, current, status));
    },
  };
}

/** Pauses, drops or resumes the item on the named providers. */
export const setTrackingStatus = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  item: NormalizedMediaItem,
  connected: readonly ProviderId[],
  { status, providers }: TrackingStatusVariables,
): Effect.fn.Return<
  ProviderWriteReport & { item: NormalizedMediaItem; manual: ProviderId[] },
  unknown
> {
  const enriched = yield* enrichExternalIds(env, item, connected);
  const targets = resolveWriteTargets(enriched, connected, {
    capability: 'tracking',
    platform: env.platform,
    onlyProviders: providers,
  });
  const { manual } = splitWriteTargets(enriched, connected, env.platform, 'tracking');
  if (targets.length === 0 && manual.length === 0) {
    return yield* Effect.fail(
      new Error(`No connected provider can change the status of “${enriched.title}”`),
    );
  }
  const report = yield* Effect.promise(() =>
    runProviderWrites(trackingAdapters(env), targets, { item: enriched, status }),
  );
  return { ...report, item: enriched, manual };
});
