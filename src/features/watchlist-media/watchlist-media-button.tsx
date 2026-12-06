import { useState } from 'react';
import { View } from 'react-native';
import { useQueryClient } from '@tanstack/react-query';

import { Button } from '@/components/button';
import {
  findWatchlistRemoval,
  type WatchlistRemovalTarget,
} from '@/features/watchlist/find-watchlist-removal';
import type { WatchlistInputs } from '@/features/watchlist/types';
import { useIsWatchlisted } from '@/features/watchlist/use-is-watchlisted';
import { cn } from '@/lib/cn';
import { haptics } from '@/lib/haptics';
import { HardcoverStatus } from '@/lib/providers/hardcover/reads';
import { Provider } from '@/lib/providers/types';
import { cachedMangaList, useAniListEntryStateQuery } from '@/state/queries/anilist';
import { useHardcoverBookEntryQuery } from '@/state/queries/hardcover';
import { watchlistQueryKeys } from '@/state/queries/watchlist';
import { useConnectedProviders } from '@/state/session';
import type { NormalizedMediaItem } from '@/types/media';

import { isReadIntent, isWatchlistCtaSettled, watchlistCtaCopy, watchlistResultView } from './copy';
import { useWriteTargetsSplit } from './targets';
import { WatchlistAddPickerSheet, WatchlistRemovePickerSheet } from './watchlist-picker-sheet';
import { useWatchlistAddStillOffered } from './use-watchlist-add-offered';
import { useIsWatchlistWritePending, useLatestWatchlistResult } from './use-watchlist-media';

export function WatchlistMediaButton({
  item,
  onOpenPicker,
  className,
}: {
  item: NormalizedMediaItem;
  className?: string;
  onOpenPicker?: () => void;
}) {
  const queryClient = useQueryClient();
  const pending = useIsWatchlistWritePending(item.id);
  const result = useLatestWatchlistResult(item.id);
  const [sheet, setSheet] = useState<{
    nonce: number;
    open: boolean;
    view: { kind: 'add' } | { kind: 'remove'; target: WatchlistRemovalTarget };
  } | null>(null);

  const onList = useIsWatchlisted(item);
  const stillOffered = useWatchlistAddStillOffered(item);

  const copy = watchlistCtaCopy(item);
  const view = result == null ? null : watchlistResultView(result, item);
  const settled = isWatchlistCtaSettled(onList, view, stillOffered);

  function openSheet(next: NonNullable<typeof sheet>['view']) {
    // A new key per open: the native sheet keeps its picker mounted while
    // closed, so a reopen would land on the last step it showed.
    setSheet({ nonce: (sheet?.nonce ?? 0) + 1, open: true, view: next });
  }

  const closeSheet = () => setSheet((current) => current && { ...current, open: false });

  function openRemovePicker() {
    const data = queryClient.getQueryData<WatchlistInputs>(watchlistQueryKeys.inputs());
    const target =
      data == null ? null : findWatchlistRemoval(data, item, cachedMangaList(queryClient));
    if (target == null) return;
    haptics.selection();
    openSheet({ kind: 'remove', target });
  }

  function openPicker() {
    if (pending) return;
    if (settled) {
      if (onOpenPicker == null) openRemovePicker();
      return;
    }
    haptics.selection();
    if (onOpenPicker != null) {
      onOpenPicker();
      return;
    }
    openSheet({ kind: 'add' });
  }

  return (
    <View className={cn('mb-6', className)}>
      <Button
        disabled={settled && onOpenPicker != null}
        icon={<Button.Icon name={settled ? 'bookmark' : 'bookmark-outline'} />}
        label={settled ? copy.settled : copy.idle}
        loading={pending}
        loadingLabel={copy.pending}
        morphLabel
        onPress={openPicker}
        variant="quiet"
      />
      {sheet?.view.kind === 'add' && (
        <WatchlistAddPickerSheet
          item={item}
          key={sheet.nonce}
          onClose={closeSheet}
          open={sheet.open}
        />
      )}
      {sheet?.view.kind === 'remove' && (
        <WatchlistRemovePickerSheet
          entry={sheet.view.target.entry}
          errors={sheet.view.target.errors}
          incomplete={sheet.view.target.incomplete}
          key={sheet.nonce}
          onClose={closeSheet}
          open={sheet.open}
        />
      )}
    </View>
  );
}

export function useWatchlistCtaShown(item: NormalizedMediaItem): boolean {
  const { writable, manual } = useWriteTargetsSplit(item, 'watchlist');
  const connected = useConnectedProviders();
  const anilistEntry = useAniListEntryStateQuery({
    type: item.type,
    mediaId: item.externalIds.anilist,
    enabled: isReadIntent(item) && connected.includes(Provider.AniList),
  });
  const trackedManga =
    isReadIntent(item) &&
    anilistEntry.data?.entry != null &&
    anilistEntry.data.entry.status !== 'PLANNING';
  const hardcoverEntry = useHardcoverBookEntryQuery({
    bookId: item.externalIds.hardcover,
    enabled: connected.includes(Provider.Hardcover),
  });
  const trackedBook =
    hardcoverEntry.data != null && hardcoverEntry.data.statusId !== HardcoverStatus.WantToRead;
  return (writable.length > 0 || manual.length > 0) && !trackedManga && !trackedBook;
}
