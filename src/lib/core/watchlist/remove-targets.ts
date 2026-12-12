import * as Effect from 'effect/Effect';

import { enrichExternalIds } from '@/lib/core/enrich';
import type { ShinobuEnv } from '@/lib/core/env';
import type { ProviderFailure } from '@/lib/core/settle';
import { providersForWrite, removalItem, splitWriteTargets } from '@/lib/providers/routing';
import { Provider, type ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import { watchlistReadProviders } from './inputs';
import type { WatchlistEntry } from './types';

export interface UnwatchlistMediaVariables {
  providers?: ProviderId[];
  /** Providers whose destructive-delete refusal guard the user explicitly confirmed lifting. */
  destructive?: ProviderId[];
}

/** What the watchlist read did not answer. A provider named here may hold the entry too. */
export interface WatchlistReadGaps {
  errors?: readonly ProviderFailure[];
  incomplete?: readonly ProviderId[];
}

export interface WatchlistRemovePlan {
  item: NormalizedMediaItem;
  targets: ProviderId[];
  manual: ProviderId[];
  unknown: ProviderId[];
}

export function hasWatchlistReadLeg(
  provider: ProviderId,
  connected: readonly ProviderId[],
  errors: readonly ProviderFailure[],
  incomplete: readonly ProviderId[] = [],
): boolean {
  if (!watchlistReadProviders(connected).includes(provider)) return false;
  if (incomplete.includes(provider)) return false;
  return !errors.some((failure) => failure.provider === provider);
}

export function splitWatchlistRemoveTargets(
  item: NormalizedMediaItem,
  sources: readonly ProviderId[],
  connected: readonly ProviderId[],
  platform: string,
  errors: readonly ProviderFailure[],
  incomplete: readonly ProviderId[] = [],
  letterboxdUserscript = false,
): {
  item: NormalizedMediaItem;
  targets: ProviderId[];
  manual: ProviderId[];
  unknown: ProviderId[];
} {
  const routed = removalItem(item, sources);
  const { writable, manual } = splitWriteTargets(
    routed,
    connected,
    platform,
    'watchlist-remove',
    letterboxdUserscript,
  );
  const probe =
    item.bridgedAniList != null &&
    !hasWatchlistReadLeg(Provider.AniList, connected, errors, incomplete)
      ? removalItem(item, [...sources, Provider.AniList])
      : routed;
  const unknown = providersForWrite(probe, connected, 'watchlist-remove').filter(
    (provider) =>
      !sources.includes(provider) && !hasWatchlistReadLeg(provider, connected, errors, incomplete),
  );
  return {
    item: routed,
    targets: writable.filter((provider) => sources.includes(provider)),
    manual: manual.filter((provider) => sources.includes(provider)),
    unknown,
  };
}

export const planWatchlistRemove = Effect.fnUntraced(function* (
  env: ShinobuEnv,
  entry: WatchlistEntry,
  connected: readonly ProviderId[],
  { providers: only, errors = [], incomplete = [] }: UnwatchlistMediaVariables & WatchlistReadGaps,
): Effect.fn.Return<WatchlistRemovePlan, unknown> {
  const base =
    entry.item.type === 'BOOK' ? entry.item : yield* enrichExternalIds(env, entry.item, connected);
  const split = splitWatchlistRemoveTargets(
    base,
    entry.sources,
    connected,
    env.platform,
    errors,
    incomplete,
    env.letterboxdUserscript('watchlist-remove'),
  );
  const targets =
    only == null || only.length === 0
      ? split.targets
      : split.targets.filter((provider) => only.includes(provider));

  return { item: split.item, targets, manual: split.manual, unknown: split.unknown };
});

export function shouldOfferWatchlistAdd(
  entry: Pick<WatchlistEntry, 'item' | 'sources'>,
  connected: readonly ProviderId[],
  platform: string,
  errors: readonly ProviderFailure[] = [],
  incomplete: readonly ProviderId[] = [],
): boolean {
  const { writable, manual } = splitWriteTargets(entry.item, connected, platform, 'watchlist');
  return [...writable, ...manual].some(
    (provider) =>
      !entry.sources.includes(provider) &&
      hasWatchlistReadLeg(provider, connected, errors, incomplete),
  );
}
