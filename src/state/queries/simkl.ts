import { useQuery, useSuspenseQuery, type QueryClient } from '@tanstack/react-query';
import * as Effect from 'effect/Effect';

import { simklQueryKeys } from '@/lib/core/query-keys';
import { simklLibrary, simklLibraryRead } from '@/lib/core/reads';
import { exchangeSimklCode as exchangeSimklCodeForSession } from '@/lib/providers/simkl/auth';
import {
  findLibraryEntry,
  findLibraryEpisodeState,
  findLibraryProgress,
  libraryEpisodeEntries,
} from '@/lib/providers/simkl/library';
import type { SimklLibrary } from '@/lib/providers/simkl/normalize';
import { revokeSimklSession } from '@/lib/providers/simkl/session';
import { getRatings, getUserSettings, ratingsLookup } from '@/lib/providers/simkl/reads';
import { Provider } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';
import type { ProviderSession } from '@/types/session';
import { connectProviderSession, getProviderSession } from '@/state/session/tokens';
import { simklAuthFlow } from '@/state/session/auth-flows';
import { useConnectedProviders } from '@/state/session';
import { simklDeps, simklTokenStore } from '@/state/deps';
import { appDeps, appEnv, runCore, toQuery } from '@/state/env';

export { simklDeps };

export function exchangeSimklCode(params: {
  code: string;
  state: string;
  redirectUri: string;
}): Promise<ProviderSession> {
  const tokens = {
    ...simklTokenStore,
    set: (session: ProviderSession) => connectProviderSession(Provider.Simkl, session),
  };
  return Effect.runPromise(
    exchangeSimklCodeForSession({ ...simklDeps(), tokens }, simklAuthFlow, params),
  );
}

/** Best effort, before disconnect clears the session it needs. */
export function revokeSimkl(): void {
  const session = getProviderSession(Provider.Simkl);
  if (session == null) return;
  void Effect.runPromise(revokeSimklSession(simklDeps(), session)).catch(() => {});
}

export { simklQueryKeys };
export { findLibraryEntry, findLibraryEpisodeState, findLibraryProgress, libraryEpisodeEntries };

/**
 * The `watching` snapshot — one cache entry shared by Up Next's Continue
 * Watching and the details screen: per-item `status`, per-episode watched
 * instants, and the server-computed `next_to_watch` pointer with its air instant.
 */
export function simklWatchingLibraryQuery() {
  return toQuery(simklLibraryRead(appDeps, 'watching'));
}

export function useSimklEpisodeStateQuery(params: {
  item: NormalizedMediaItem;
  enabled?: boolean;
}) {
  return useQuery({
    ...simklLibraryQuery(),
    enabled: params.enabled,
    select: (library: SimklLibrary) => findLibraryEpisodeState(library, params.item),
  });
}

/** Reads the whole library. When a log cancels the read, it reads again. */
export function fetchSimklLibrary(
  queryClient: QueryClient,
  options: { staleMs?: number } = {},
): Promise<SimklLibrary> {
  return runCore(simklLibrary(appEnv(queryClient), options));
}

/** All item-level Simkl details share the unfiltered library snapshot. */
export function simklLibraryQuery() {
  return toQuery(simklLibraryRead(appDeps));
}

/**
 * One item's Simkl library entry — watched keys, status, next-to-watch
 * pointer. `null` data means "the snapshot loaded and this item is not in the
 * user's library at all", which is now the only reason to degrade: every
 * status resolves.
 */
export function useSimklLibraryEntryQuery(params: {
  item: NormalizedMediaItem | null;
  enabled?: boolean;
}) {
  const { item, enabled = true } = params;
  return useQuery({
    ...simklLibraryQuery(),
    enabled: enabled && item != null,
    select: (library: SimklLibrary) => (item == null ? null : findLibraryEntry(library, item)),
  });
}

/** Shares the library cache with the episode marks and per-cour entry reads. */
export function useSimklProgressQuery(params: {
  item: NormalizedMediaItem | null;
  enabled?: boolean;
}) {
  const { item, enabled = true } = params;
  return useQuery({
    ...simklLibraryQuery(),
    enabled: enabled && item != null,
    select: (library: SimklLibrary) => (item == null ? null : findLibraryProgress(library, item)),
  });
}

/**
 * Whether Simkl already records this item as watched — the Simkl half of
 * `useWatchedInfo` (`state/queries/watched-info.ts`).
 *
 * Films count once `completed` (owner report 2026-08-01, Hokum: a movie
 * logged to Simkl and not Trakt kept offering "Mark as watched" forever);
 * `plays` is always ≥ 1 because Simkl records only the latest play, with no
 * rewatch counter. A series counts once any episode is logged, whatever its
 * status — the same contract as Trakt's TV leg, so a studio or person page
 * marks a Simkl-only user's shows the way it marks a Trakt user's. The details
 * screen still reads the richer status verb off `useSimklLibraryEntryQuery`.
 */
export function useSimklWatchedInfo(
  item: NormalizedMediaItem,
): { plays: number; lastWatchedAt: string } | null {
  const filmLike = item.type === 'MOVIE' || (item.type === 'ANIME' && item.isFilm === true);
  const entry = useSimklLibraryEntryQuery({
    item,
    enabled: useConnectedProviders().includes(Provider.Simkl) && (filmLike || item.type === 'TV'),
  }).data;
  const progress = useSimklProgressQuery({
    item,
    enabled: useConnectedProviders().includes(Provider.Simkl) && (filmLike || item.type === 'TV'),
  }).data;
  // `enabled: false` stops the *fetch*, not the read: the snapshot is one
  // shared cache entry, so a screen another hook populated it for still
  // selects a real entry here. Gate the answer, not just the request.
  if (entry == null || !(filmLike || item.type === 'TV')) return null;
  if (filmLike && entry.status !== 'completed') return null;
  if (!filmLike && (progress ?? 0) <= 0) return null;
  // No instant means Simkl knows it's watched but not when — the entry's own
  // `lastUpdated` stands in rather than dropping a true watch on the floor.
  return {
    plays: Math.max(1, progress ?? entry.item.currentProgress),
    lastWatchedAt: entry.lastWatchedAt ?? entry.item.lastUpdated,
  };
}

/**
 * The connected Simkl account's username and avatar, for "connected as who" on Manage
 * Trackers — the same contract as `useTraktViewerQuery`: cached forever (a
 * handle can't change under a live session, and a settings-screen nicety must
 * not cost a request per visit) and disabled until Simkl is connected.
 * `/users/settings` is POST-shaped despite being a read ("historical reasons",
 * api.simkl.org) — `getUserSettings` owns that; nothing here assumes GET.
 */
export function useSimklUserSettingsQuery(options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: simklQueryKeys.userSettings(),
    queryFn: ({ signal }) => Effect.runPromise(getUserSettings(simklDeps()), { signal }),
    enabled: options.enabled,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
}

const RATINGS_STALE_MS = 24 * 60 * 60_000;

/**
 * Simkl's score and the IMDb or MAL one beside it, for the details Ratings
 * section. Scores move slowly and Simkl caches `/ratings` for two days, so a
 * day here costs nothing in freshness.
 */
export function useSuspenseSimklRatingsQuery(item: NormalizedMediaItem) {
  const lookup = ratingsLookup(item);
  return useSuspenseQuery({
    queryKey: simklQueryKeys.ratings(lookup),
    queryFn: ({ signal }) =>
      lookup == null ? [] : Effect.runPromise(getRatings(simklDeps(), lookup), { signal }),
    staleTime: RATINGS_STALE_MS,
    gcTime: RATINGS_STALE_MS,
  });
}
