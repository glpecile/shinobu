import * as Effect from 'effect/Effect';

import { enrichExternalIds } from '@/lib/core/enrich';
import type { ProviderDeps, ShinobuEnv } from '@/lib/core/env';
import { runProviderWrites, type ProviderWriteReport } from '@/lib/core/log/fan-out';
import { deleteAniListEntry, planOnAniList } from '@/lib/providers/anilist/writes';
import {
  addToHardcoverReadingList,
  removeFromHardcoverReadingList,
} from '@/lib/providers/hardcover/writes';
import {
  addToLetterboxdWatchlist,
  removeFromLetterboxdWatchlist,
} from '@/lib/providers/letterboxd/watchlist-writes';
import { resolveWriteTargets, splitWriteTargets } from '@/lib/providers/routing';
import {
  addToSerializdWatchlist,
  removeFromSerializdWatchlist,
} from '@/lib/providers/serializd/writes';
import { addToSimklWatchlist, removeFromSimklWatchlist } from '@/lib/providers/simkl/writes';
import { addToTraktWatchlist, removeFromTraktWatchlist } from '@/lib/providers/trakt/writes';
import { Provider, type ProviderId, type WriteAdapter } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import {
  planWatchlistRemove,
  type UnwatchlistMediaVariables,
  type WatchlistReadGaps,
} from './remove-targets';
import type { WatchlistEntry } from './types';

type Adapters<V> = Partial<Record<ProviderId, WriteAdapter<V>>>;

export interface WatchlistMediaVariables {
  providers?: ProviderId[];
}

export interface WatchlistWritePayload {
  item: NormalizedMediaItem;
}

export interface WatchlistRemovePayload {
  item: NormalizedMediaItem;
  destructive?: readonly ProviderId[];
}

export type WatchlistMediaResult = ProviderWriteReport & {
  item: NormalizedMediaItem;
  manual: ProviderId[];
};

export type UnwatchlistMediaResult = WatchlistMediaResult & { unknown: ProviderId[] };

function watchlistAdapters(env: ProviderDeps): Adapters<WatchlistWritePayload> {
  return {
    trakt: ({ item }) => Effect.runPromise(addToTraktWatchlist(env.trakt, item)),
    anilist: ({ item }) => Effect.runPromise(planOnAniList(env.anilist, item)),
    letterboxd: ({ item }) => Effect.runPromise(addToLetterboxdWatchlist(env.letterboxd, item)),
    serializd: ({ item }) => Effect.runPromise(addToSerializdWatchlist(env.serializd, item)),
    simkl: ({ item }) => Effect.runPromise(addToSimklWatchlist(env.simkl, item)),
    hardcover: ({ item }) => Effect.runPromise(addToHardcoverReadingList(env.hardcover, item)),
  };
}

// Simkl's `/sync/history/remove` deletes plan-to-watch, watch history, and rating together.
export function watchlistRemoveAdapters(env: ProviderDeps): Adapters<WatchlistRemovePayload> {
  return {
    trakt: ({ item }) => Effect.runPromise(removeFromTraktWatchlist(env.trakt, item)),
    letterboxd: ({ item }) =>
      Effect.runPromise(removeFromLetterboxdWatchlist(env.letterboxd, item)),
    serializd: ({ item }) => Effect.runPromise(removeFromSerializdWatchlist(env.serializd, item)),
    simkl: ({ item, destructive }) =>
      Effect.runPromise(
        removeFromSimklWatchlist(
          env.simkl,
          item,
          destructive?.includes(Provider.Simkl) === true ? { allowDestructive: true } : {},
        ),
      ),
    hardcover: ({ item }) => Effect.runPromise(removeFromHardcoverReadingList(env.hardcover, item)),
    anilist: ({ item, destructive }) => {
      const mediaId = item.externalIds.anilist;
      if (mediaId == null) {
        return Promise.resolve({
          status: 'skipped' as const,
          reason: 'has no AniList id to remove by',
        });
      }
      return Effect.runPromise(
        deleteAniListEntry(env.anilist, {
          mediaId,
          ...(destructive?.includes(Provider.AniList) === true ? { allowDestructive: true } : {}),
        }),
      );
    },
  };
}

/** Adds the item to the watchlist of every connected provider that can take it. */
export const watchlistMedia = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  item: NormalizedMediaItem,
  connected: readonly ProviderId[],
  variables: WatchlistMediaVariables = {},
  adapters: Adapters<WatchlistWritePayload> = watchlistAdapters(env),
): Effect.fn.Return<WatchlistMediaResult, unknown> {
  const enriched = yield* enrichExternalIds(env, item, connected);
  const letterboxdUserscript = env.letterboxdUserscript('watchlist');
  const targets = resolveWriteTargets(enriched, connected, {
    capability: 'watchlist',
    platform: env.platform,
    letterboxdUserscript,
    ...(variables.providers != null ? { onlyProviders: variables.providers } : {}),
  });
  const { manual } = splitWriteTargets(
    enriched,
    connected,
    env.platform,
    'watchlist',
    letterboxdUserscript,
  );
  if (targets.length === 0 && manual.length === 0) {
    return yield* Effect.fail(new Error(`No connected provider can watchlist “${enriched.title}”`));
  }
  const report = yield* Effect.promise(() =>
    runProviderWrites(adapters, targets, { item: enriched }),
  );
  return { ...report, item: enriched, manual };
});

/** Removes a watchlist entry from the providers that hold it. */
export const unwatchlistMedia = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  entry: WatchlistEntry,
  connected: readonly ProviderId[],
  variables: UnwatchlistMediaVariables & WatchlistReadGaps = {},
  adapters: Adapters<WatchlistRemovePayload> = watchlistRemoveAdapters(env),
): Effect.fn.Return<UnwatchlistMediaResult, unknown> {
  const { item, targets, manual, unknown } = yield* planWatchlistRemove(
    env,
    entry,
    connected,
    variables,
  );
  if (targets.length === 0 && manual.length === 0 && unknown.length === 0) {
    return yield* Effect.fail(new Error(`No connected provider can remove “${item.title}”`));
  }
  const report = yield* Effect.promise(() =>
    runProviderWrites(adapters, targets, {
      item,
      ...(variables.destructive != null ? { destructive: variables.destructive } : {}),
    }),
  );
  return { ...report, item, manual, unknown };
});
