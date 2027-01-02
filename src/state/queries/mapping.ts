import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSyncExternalStore } from 'react';

import { simklAlignmentRead, tableAlignment } from '@/lib/core/alignment';
import {
  aniListByTitleRead,
  aniZipIdsRead,
  episodeMapRead,
  identityLookupRead,
  identityLookupVia,
  isAnimated,
  movieSearchRead,
  movieSearchVia,
  seasonLayoutRead,
  simklEpisodesRead,
  simklItemRead,
  simklLookupRead,
  simklVia,
  tmdbByImdbRead,
  tmdbVia,
} from '@/lib/core/mapping';
import {
  mappingQueryKeys,
  type IdentityLookupVia,
  type MovieSearchVia,
  type SimklVia,
} from '@/lib/core/query-keys';
import { aniZipTmdbKind } from '@/lib/providers/mapping/anizip';
import { watchedKeysInLayout } from '@/lib/providers/mapping/alignment';
import { parseSimklItemId, type SimklLibraryEntry } from '@/lib/providers/simkl/normalize';
import type { SimklLookupParams } from '@/lib/providers/simkl/reads';
import { Provider } from '@/lib/providers/types';
import { appDeps, appEnv, toQuery } from '@/state/env';
import { hasBuilderTmdbToken } from '@/state/session/tmdb-token';
import { onSessionChange } from '@/state/session/tokens';
import type { NormalizedMediaItem } from '@/types/media';

import { useAniListEntryStateQuery } from './anilist';

export { mappingQueryKeys };

/**
 * Render-path `via` reads subscribe to the session store: credentials and the
 * TMDB token live in the same MMKV file (`state/session/tokens.ts`), so saving
 * either re-renders the hooks below with the new key — an already-mounted
 * details screen refetches instead of waiting for a remount. Server snapshots
 * never touch MMKV:
 * post-detachment there are no builder Trakt credentials (plan 0034 R12), so
 * only the builder TMDB token can be known during SSR.
 */
function useIdentityLookupVia(): IdentityLookupVia {
  return useSyncExternalStore(
    onSessionChange,
    () => identityLookupVia(appDeps),
    () => Provider.Simkl,
  );
}

function useSimklVia(): SimklVia {
  return useSyncExternalStore(
    onSessionChange,
    () => simklVia(appDeps),
    () => Provider.Simkl,
  );
}

function useMovieSearchVia(): MovieSearchVia {
  return useSyncExternalStore(
    onSessionChange,
    () => movieSearchVia(appDeps),
    () => (hasBuilderTmdbToken() ? 'tmdb' : 'none'),
  );
}

/**
 * A TMDB-keyed anime's AniList id, for the details variants row and the
 * discussion lookup: ani.zip first, then a title match when ani.zip has none.
 * Only for an animated title: ani.zip documents run to ~1 MB, and every
 * live-action show would spend a request on a guaranteed miss. TMDB's movie
 * and TV ids share a number space, so the kind comes from `aniZipTmdbKind`.
 */
export function useAniListIdByTmdbQuery(item: NormalizedMediaItem) {
  const { tmdb, anilist } = item.externalIds;
  const lookup = { tmdbId: tmdb ?? 0 };
  const isMovie = item.type === 'MOVIE';
  const enabled = tmdb != null && anilist == null && isAnimated(item);
  const mapped = useQuery({
    ...toQuery(aniZipIdsRead(appDeps, lookup)),
    enabled,
    select: (ids) =>
      ids?.anilist != null && aniZipTmdbKind(ids) === (isMovie ? 'movie' : 'tv')
        ? ids.anilist
        : null,
  });
  // `null` only once ani.zip has answered without a usable id.
  const byTitle = useQuery({
    ...toQuery(aniListByTitleRead(appDeps, item)),
    enabled: enabled && mapped.data === null && item.year != null && item.title !== '',
  });
  return {
    data: mapped.data ?? byTitle.data,
    isLoading: mapped.isLoading || byTitle.isLoading,
  };
}

/**
 * The Simkl record behind a foreign id, with or without a Simkl session.
 * `null` params disable it.
 */
export function useSimklLookupQuery(params: SimklLookupParams | null) {
  const env = appEnv(useQueryClient());
  return useQuery({
    ...toQuery(simklLookupRead(env, params ?? {}, useSimklVia())),
    enabled: params != null,
  });
}

/**
 * The lookup params that name `item` to Simkl: its own id needs nothing, a
 * tracker-keyed anime goes by AniList/MAL, and the rest by TMDB (whose movie
 * and TV ids collide, hence `type`). `null` when nothing identifies it.
 */
export function simklLookupParamsFor(
  item: Pick<NormalizedMediaItem, 'type' | 'isFilm' | 'externalIds'>,
): SimklLookupParams | null {
  const { simkl, anilist, mal, tmdb } = item.externalIds;
  if (simkl != null) return null;
  if (item.type === 'MANGA') return null;
  if (anilist != null) return { anilist };
  if (mal != null) return { mal };
  if (tmdb != null) {
    return { tmdb, type: item.type === 'MOVIE' || item.isFilm === true ? 'movie' : 'show' };
  }
  return null;
}

/**
 * R8's display half: the anime seasons accordion header shows the entry's true
 * canonical season ("Season 2") instead of the synthesized "Season 1". Shares
 * its cache entry with `cachedAlignment`, so mounting it on the details
 * screen also warms the log path. Never mount this on a list/feed row.
 */
export function useAlignmentQuery(anilistId: number | undefined) {
  return useQuery({
    ...toQuery(episodeMapRead(appDeps, anilistId ?? -1)),
    enabled: anilistId != null,
    select: tableAlignment,
  });
}

/** The alignment of an entry with the Simkl list, up to its last AniList episode. */
export function useSimklAlignmentQuery(
  anilistId: number | undefined,
  through: number,
  simklId: number | undefined,
  enabled: boolean,
) {
  return useQuery({
    ...toQuery(
      simklAlignmentRead(appEnv(useQueryClient()), anilistId ?? -1, through, simklId ?? -1),
    ),
    enabled: enabled && anilistId != null && simklId != null,
  });
}

/**
 * The same layout as a hook, for the anime accordion: it places each row's
 * ani.zip mapping on the tracker's numbering *before* a tap, so the episode
 * screen and sheet open on the season/episode TMDB actually has. Shares the
 * cache entry with the fan-out's `cachedSeasonLayout`.
 */
export function useSeasonLayoutQuery(ids: {
  tmdb?: number | undefined;
  trakt?: number | undefined;
}) {
  return useQuery({
    ...toQuery(seasonLayoutRead(appDeps, ids.tmdb, ids.trakt)),
    enabled: ids.tmdb != null || ids.trakt != null,
  });
}

/** Share anime progress in canonical coordinates; wait for placement before treating any row as unwatched. */
export function useAniListEpisodeWatchedQuery(params: {
  item: NormalizedMediaItem;
  enabled: boolean;
}) {
  const { item, enabled } = params;
  const mediaId = enabled ? item.externalIds.anilist : undefined;
  const entry = useAniListEntryStateQuery({ mediaId, enabled });
  const episodes = useAlignmentQuery(mediaId);
  const layout = useSeasonLayoutQuery(mediaId == null ? {} : item.externalIds);
  // Only an ANIME item carries entry-relative progress. TV's count covers
  // the whole show and cannot stand in for a single AniList cour.
  const anilistProgress = entry.data?.entry?.progress;
  const progress = anilistProgress ?? (item.type === 'ANIME' ? item.currentProgress : 0);
  return {
    ...entry,
    isLoading: entry.isLoading || episodes.isLoading || layout.isLoading,
    data: watchedKeysInLayout(
      layout.data,
      episodes.data,
      enabled ? progress : 0,
      anilistProgress == null && parseSimklItemId(item.id) != null,
    ),
  };
}

export function useSimklEpisodeDateQuery(simklId: number | null, number: number) {
  return useQuery({
    ...toQuery(simklEpisodesRead(appEnv(useQueryClient()), simklId ?? -1)),
    enabled: simklId != null,
    select: (rows) => rows.find((row) => row.type === 'episode' && row.episode === number)?.date,
  });
}

/**
 * The AniList progress behind a watched Simkl `entry` that is one episode there and
 * `anilistTotal` on AniList. Null for every other entry.
 */
export function useSimklCombinedProgressQuery(params: {
  entry: SimklLibraryEntry | null | undefined;
  anilistId: number | undefined;
  anilistTotal: number | undefined;
}) {
  const { entry, anilistId, anilistTotal = 0 } = params;
  const simklId = entry?.item.externalIds.simkl;
  const enabled =
    anilistId != null &&
    simklId != null &&
    anilistTotal > 1 &&
    entry?.item.totalEpisodes === 1 &&
    entry.item.currentProgress === 1;
  const { data, isLoading } = useSimklAlignmentQuery(
    anilistId,
    anilistTotal,
    simklId,
    enabled,
  );
  const release = data?.find((row) => row.anilist.length > 1);
  return { data: (enabled ? release?.anilist.at(-1) : null) ?? null, isLoading };
}

/**
 * A Simkl record with every id it links. Needs no Simkl session. `null`
 * disables it.
 */
export function useSimklItemQuery(simklId: number | null) {
  return useQuery({ ...toQuery(simklItemRead(appDeps, simklId ?? 0)), enabled: simklId != null });
}

/**
 * The TMDB movie or show behind an IMDb title id. Null on a miss or without a
 * TMDB token. `null` disables it.
 */
export function useTmdbByImdbQuery(imdbId: string | null) {
  const via = useSyncExternalStore(
    onSessionChange,
    () => tmdbVia(appDeps),
    () => (hasBuilderTmdbToken() ? 'tmdb' : 'none'),
  );
  return useQuery({
    ...toQuery(tmdbByImdbRead(appDeps, imdbId ?? '', via)),
    enabled: imdbId != null,
  });
}

/**
 * Catalogue record backing a movie that arrived without one. Letterboxd uses
 * its public film page's typed movie/TV resolution instead. Disabled once the item already has a Trakt id
 * (it *is* a catalogue record then), or a TMDB id — those take the exact
 * `useTraktIdentityQuery` id lookup instead of this fuzzy title+year text
 * search (wrong-match risk).
 * Merge the result with `mergeCatalogueMetadata` (lib/providers/merge-metadata.ts).
 */
export function useMovieCatalogueQuery(item: NormalizedMediaItem | undefined) {
  const title = item?.title ?? '';
  const via = useMovieSearchVia();
  return useQuery({
    ...toQuery(movieSearchRead(appDeps, title, item?.year, via)),
    enabled:
      item != null &&
      item.type === 'MOVIE' &&
      item.externalIds.letterboxd == null &&
      item.externalIds.trakt == null &&
      item.externalIds.tmdb == null &&
      title !== '',
  });
}

/**
 * Catalogue record for an item that knows its TMDB id but not its Trakt one —
 * today that's a filmography credit opened from the person screen
 * (TMDB-normalized, so MOVIE/TV only). Trakt-shaped when Trakt has
 * credentials, else Simkl's public record. The
 * discovered record merges in via
 * `mergeCatalogueMetadata`, lighting up the trakt-id-keyed detail sections
 * (seasons, cast, studios) when Trakt answered, or the tmdb/imdb/mal ids
 * Simkl's answer carries otherwise. Shares its cache entry with the fan-out's
 * `cachedTraktLookup`.
 */
export function useTraktIdentityQuery(item: NormalizedMediaItem | undefined) {
  const tmdbId = item?.externalIds.tmdb;
  const kind = item?.type === 'TV' ? 'show' : 'movie';
  const via = useIdentityLookupVia();
  const env = appEnv(useQueryClient());
  return useQuery({
    ...toQuery(identityLookupRead(env, via, { source: 'tmdb', id: tmdbId ?? 0, kind })),
    enabled:
      item != null &&
      (item.type === 'MOVIE' || item.type === 'TV') &&
      item.externalIds.trakt == null &&
      tmdbId != null,
  });
}
