import type { LogRequest } from '@/features/log-media/log-request';
import { simklEpisodesOf } from '@/lib/providers/mapping/alignment';
import { simklEpisodeIsWatched } from '@/lib/providers/simkl/episode-state';
import { Provider } from '@/lib/providers/types';
import { hasAired } from '@/lib/time/has-aired';
import { useAniListEntryStateQuery, useAniListEpisodesQuery } from '@/state/queries/anilist';
import {
  useAniListEpisodeWatchedQuery,
  useSimklAlignmentQuery,
  useSimklCombinedProgressQuery,
} from '@/state/queries/mapping';
import { useShowSeasonsQuery, useShowSeasonsSource } from '@/state/queries/show-seasons';
import { useSimklEpisodeStateQuery, useSimklLibraryEntryQuery } from '@/state/queries/simkl';
import { useTraktShowProgressQuery } from '@/state/queries/trakt';
import { useConnectedProviders } from '@/state/session';
import { airedAnimeEpisodes, catalogueCatchUpQueue, type CatchUpEpisode } from './queue';

export function useEpisodeLogQueue(request: LogRequest): CatchUpEpisode[] | null {
  const { item } = request;
  const first: CatchUpEpisode = request.episodes?.[0] ?? { number: request.entryEpisodes![0] };
  const canonical = first.season != null;
  const simklNumbering = request.entryEpisodeSource === Provider.Simkl;
  const connected = useConnectedProviders();
  const source = useShowSeasonsSource(item);
  const seasons = useShowSeasonsQuery(canonical ? source : null);
  const anime = useAniListEpisodesQuery({
    mediaId: item.externalIds.anilist,
    enabled: !canonical && !simklNumbering,
  });
  const anilist = useAniListEntryStateQuery({
    mediaId: item.externalIds.anilist,
    enabled: !canonical && !simklNumbering && connected.includes(Provider.AniList),
  });
  const canonicalAnilist = useAniListEpisodeWatchedQuery({
    item,
    enabled: canonical && connected.includes(Provider.AniList),
  });
  const trakt = useTraktShowProgressQuery({
    traktId: canonical ? item.externalIds.trakt : undefined,
    enabled: canonical && connected.includes(Provider.Trakt),
  });
  const simkl = useSimklEpisodeStateQuery({
    item,
    enabled: canonical && connected.includes(Provider.Simkl),
  });
  const simklAnime = useSimklLibraryEntryQuery({
    item: !canonical ? item : null,
    enabled: connected.includes(Provider.Simkl),
  });
  const combined = useSimklCombinedProgressQuery({
    entry:
      !canonical && !simklNumbering && connected.includes(Provider.Simkl) ? simklAnime.data : null,
    anilistId: item.externalIds.anilist,
    anilistTotal: anime.data?.episodes.length,
  });
  const alignment = useSimklAlignmentQuery(
    item.externalIds.anilist,
    anime.data?.episodes.length ?? 0,
    !simklNumbering && anime.data != null && (simklAnime.data?.watchedKeys.size ?? 0) > 0,
  );

  if (
    seasons.isLoading ||
    anime.isLoading ||
    anilist.isLoading ||
    trakt.isLoading ||
    simkl.isLoading ||
    simklAnime.isLoading ||
    combined.isLoading ||
    alignment.isLoading ||
    canonicalAnilist.isLoading
  )
    return null;
  if (canonicalAnilist.isError) return [first];

  if (
    canonical
      ? connected.includes(Provider.Trakt) && item.externalIds.trakt != null
        ? trakt.isError
        : connected.includes(Provider.Simkl) && simkl.isError
      : !simklNumbering && connected.includes(Provider.AniList) && item.externalIds.anilist != null
        ? anilist.isError
        : connected.includes(Provider.Simkl) && simklAnime.isError
  )
    return [first];

  const candidates: CatchUpEpisode[] = [];
  if (canonical) {
    for (const season of seasons.data ?? []) {
      if (season.number === 0) continue;
      for (const episode of season.episodes) {
        const watched =
          connected.includes(Provider.Trakt) && trakt.data != null
            ? trakt.data.watchedKeys.has(`${season.number}-${episode.number}`)
            : connected.includes(Provider.Simkl) &&
              simklEpisodeIsWatched(simkl.data, season.number, episode.number, episode.firstAired);
        if (
          hasAired(episode.firstAired) &&
          !watched &&
          !canonicalAnilist.data.has(`${season.number}-${episode.number}`)
        ) {
          candidates.push({ season: season.number, number: episode.number, title: episode.title });
        }
      }
    }
    return catalogueCatchUpQueue(first, candidates);
  }

  const progress =
    !simklNumbering && connected.includes(Provider.AniList) && anilist.data != null
      ? (anilist.data.entry?.progress ?? combined.data ?? 0)
      : connected.includes(Provider.Simkl) && simklAnime.data != null
        ? (combined.data ?? simklAnime.data.item.currentProgress)
        : item.currentProgress;
  const entry = connected.includes(Provider.Simkl) ? simklAnime.data : null;
  const total = entry?.item.totalEpisodes;
  const airedCount =
    total != null && entry?.notAiredEpisodes != null ? total - entry.notAiredEpisodes : null;
  if ((simklNumbering || item.externalIds.anilist == null) && airedCount != null) {
    for (
      let number = first.number + 1;
      number <= Math.min(airedCount, first.number + 200);
      number++
    ) {
      if (number <= progress || entry?.watchedKeys.has(`1-${number}`)) continue;
      candidates.push({ number });
    }
  }
  if (!simklNumbering) {
    const onSimkl = (number: number) => {
      const saved = simklEpisodesOf(alignment.data ?? [], [number]);
      return (
        'episodes' in saved &&
        saved.episodes.every((episode) => entry?.watchedKeys.has(`1-${episode}`))
      );
    };
    for (const episode of airedAnimeEpisodes(item, anime.data?.episodes ?? [], airedCount)) {
      if (episode.number > progress && !onSimkl(episode.number)) {
        candidates.push({ number: episode.number, title: episode.title });
      }
    }
  }
  return catalogueCatchUpQueue(first, candidates);
}
