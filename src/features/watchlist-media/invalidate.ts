import type { QueryClient } from '@tanstack/react-query';

import { filmReleases } from '@/features/log-media/release-gate';
import { hasAired, parseLocalInstant } from '@/lib/time/has-aired';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { anilistMediaKind } from '@/lib/providers/routing';
import { anilistQueryKeys } from '@/state/queries/anilist';
import { hardcoverQueryKeys } from '@/state/queries/hardcover';
import { letterboxdQueryKeys } from '@/state/queries/letterboxd';
import { serializdQueryKeys } from '@/state/queries/serializd';
import { simklQueryKeys } from '@/state/queries/simkl';
import { traktQueryKeys } from '@/state/queries/trakt';
import { upNextQueryKeys } from '@/state/queries/up-next';
import { watchlistQueryKeys } from '@/state/queries/watchlist';
import { getLetterboxdUsername } from '@/state/session/letterboxd';
import { getSerializdUsername } from '@/state/session/serializd';
import type { NormalizedMediaItem } from '@/types/media';

export function invalidateAfterWatchlist(
  queryClient: QueryClient,
  item: NormalizedMediaItem,
  succeeded: readonly ProviderId[],
) {
  if (succeeded.includes(Provider.Trakt)) {
    queryClient.invalidateQueries({ queryKey: traktQueryKeys.myCalendarRoot() });
    queryClient.invalidateQueries({ queryKey: traktQueryKeys.watchlistRoot() });
  }
  if (succeeded.includes(Provider.AniList)) {
    if (item.externalIds.anilist != null)
      queryClient.invalidateQueries({
        queryKey: anilistQueryKeys.relations(item.externalIds.anilist),
      });
    queryClient.invalidateQueries({
      queryKey:
        anilistMediaKind(item) === 'MANGA'
          ? anilistQueryKeys.currentMangaEntries()
          : anilistQueryKeys.currentAnimeEntries(),
    });
    const mediaId = item.externalIds.anilist;
    if (mediaId != null) {
      queryClient.invalidateQueries({ queryKey: anilistQueryKeys.entryState(mediaId) });
    }
  }
  if (succeeded.includes(Provider.Letterboxd)) {
    const username = getLetterboxdUsername();
    if (username != null) {
      queryClient.invalidateQueries({ queryKey: letterboxdQueryKeys.watchlist(username) });
      queryClient.invalidateQueries({
        queryKey: letterboxdQueryKeys.watchlistPages(username),
      });
    }
  }
  if (succeeded.includes(Provider.Serializd)) {
    const username = getSerializdUsername();
    if (username != null) {
      const queryKey = serializdQueryKeys.watchlist(username);
      void queryClient.cancelQueries({ queryKey }, { silent: true });
      queryClient.invalidateQueries({ queryKey });
    }
  }
  if (succeeded.includes(Provider.Simkl)) {
    queryClient.invalidateQueries({ queryKey: simklQueryKeys.allItemsRoot() });
    queryClient.invalidateQueries({ queryKey: simklQueryKeys.activities() });
  }
  if (succeeded.includes(Provider.Hardcover)) {
    queryClient.invalidateQueries({ queryKey: hardcoverQueryKeys.libraryRoot() });
  }
  if (succeeded.length > 0) {
    queryClient.invalidateQueries({ queryKey: upNextQueryKeys.inputs() });
    queryClient.invalidateQueries({ queryKey: watchlistQueryKeys.inputs() });
  }
}

const NOTIFICATION_WINDOW_DAYS = 7;
const NOTIFICATION_WINDOW_MS = NOTIFICATION_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export function shouldRefreshNotifications(
  item: NormalizedMediaItem,
  platform: string,
  now: Date = new Date(),
): boolean {
  if (platform === 'web') return false;
  const horizon = now.getTime() + NOTIFICATION_WINDOW_MS;
  return filmReleases(item).some(({ date }) => {
    if (hasAired(date, now)) return false;
    const instant = parseLocalInstant(date);
    return instant != null && instant.getTime() <= horizon;
  });
}
