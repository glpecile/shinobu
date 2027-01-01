import Ionicons from '@react-native-vector-icons/ionicons/static';
import { type ReactNode, useState } from 'react';
import { Text, View } from 'react-native';

import { AnimatedView } from '@/components/animated-view';
import { Button } from '@/components/button';
import { PresstableOpacity } from '@/components/presstable';
import { Poster } from '@/components/poster';
import { ShareButton } from '@/components/share-button';
import { Sheet } from '@/components/sheet';
import { SheetHeader } from '@/components/sheet-header';
import { CopyTitleView } from './copy-title-view';
import { MoreActionsCapsule } from './more-actions';
import { MoreActions } from './more-actions-sheet/more-actions-sheet';
import { type CardActionsStep, type CardActionsView, syncStep } from './card-actions-step';
import type { WatchlistRemovalTarget } from '@/features/watchlist/find-watchlist-removal';
import { AddToListPicker } from '@/features/lists/add-to-list-picker';
import { ListMembershipForm } from '@/features/lists/list-membership-form';
import type { ListEditTarget } from '@/state/queries/list-membership';
import { LogMediaButton } from '@/features/log-media/log-media-button';
import { needsReleaseEnrichment, watchlistCtaIsPrimary } from '@/features/log-media/release-gate';
import { currentPlatform } from '@/features/log-media/use-log-targets';
import { useSeriesNextEpisode } from '@/features/log-media/use-series-next-episode';
import { LogSheetContent } from '@/features/log-media/session/catch-up-log-sheet';
import { PersonAvatar } from '@/features/person/person-avatar';
import { creditRoleLine, type PersonCredit } from '@/features/person/person-credit-sheet';
import { TvCreditLine } from '@/features/person/tv-credit-line';
import { shouldOfferWatchlistAdd } from '@/lib/core/watchlist/remove-targets';
import { UnwatchlistMediaButton } from '@/features/watchlist-media/unwatchlist-media-button';
import {
  useWatchlistCtaShown,
  WatchlistMediaButton,
} from '@/features/watchlist-media/watchlist-media-button';
import {
  WatchlistAddPicker,
  WatchlistRemovePicker,
} from '@/features/watchlist-media/watchlist-picker-sheet';
import { mediaKindLabel } from '@/features/media-layout/watchlist-rows';
import { useCachedWatchlistRemoval } from '@/features/watchlist/use-cached-watchlist-removal';
import { ProviderLinkRow } from '@/features/provider-links/provider-link-row';
import { haptics } from '@/lib/haptics';
import { mediaRuntimeMinutes, mediaSortValue } from '@/lib/media-sort';
import { DURATION, EASE_OUT } from '@/lib/motion';
import { applyPrimaryMetadata, mergeCatalogueMetadata } from '@/lib/providers/merge-metadata';
import type { TvCredit } from '@/lib/providers/tmdb/normalize';
import { Provider } from '@/lib/providers/types';
import { providerLinksFor } from '@/lib/providers/provider-links';
import { usePushRoute } from '@/lib/navigation';
import { routes } from '@/lib/routes';
import { useThemeColor } from '@/lib/theme-color';
import { hideItem } from '@/state/prefs/hidden-items';
import { useConnectedProviders } from '@/state/session';
import { useTraktMediaImages } from '@/state/queries/trakt';
import { useLetterboxdFilmQuery } from '@/state/queries/letterboxd';
import { useMediaDetailsQuery } from '@/state/queries/media-details';
import { editTargets } from '@/features/diary/edit-log';
import { EditLogSheet } from '@/features/diary/edit-log-sheet';
import type { MergedDiaryEntry, NormalizedMediaItem } from '@/types/media';

export type CardCredit = Pick<PersonCredit, 'name' | 'headshot' | 'role' | 'kind'> & {
  tvCredits?: readonly TvCredit[];
};

interface CardActionsSheetProps {
  listRemoval?: { target: ListEditTarget; entryId?: string; subtitle?: string } | null;
  /** Kept (not nulled) while closing so content doesn't vanish mid-animation. */
  item: NormalizedMediaItem | null;
  open: boolean;
  onClose: () => void;
  hideLabel?: string;
  providerLinks?: 'source' | 'connected';
  canHide?: boolean;
  canWatchlist?: boolean;
  credit?: CardCredit | null;
  /** A diary row's log: adds "Edit log". */
  diaryEntry?: MergedDiaryEntry | null;
  watchlistRemoval?: WatchlistRemovalTarget | null;
}

const runtimeFade = { from: { opacity: 0 }, to: { opacity: 1 } };

function SheetPoster({ item }: { item: NormalizedMediaItem }) {
  const { coverImage } = useTraktMediaImages(item);
  return <Poster uri={coverImage} recyclingKey={item.id} size="lg" />;
}

export function CardActionsSheet({
  item: sourceItem,
  open,
  onClose,
  hideLabel = 'Hide from feed',
  providerLinks = 'source',
  canHide = true,
  canWatchlist = true,
  credit = null,
  diaryEntry = null,
  watchlistRemoval = null,
  listRemoval = null,
}: CardActionsSheetProps) {
  const pushRoute = usePushRoute();
  const connected = useConnectedProviders();
  const canEditLog = diaryEntry != null && editTargets(diaryEntry).length > 0;
  const muted = useThemeColor('--color-muted');
  const film = useLetterboxdFilmQuery(sourceItem?.externalIds.letterboxd ?? null, open);
  const resolved =
    sourceItem != null && film.data != null
      ? { ...mergeCatalogueMetadata(sourceItem, film.data), tmdbTvVariant: film.data.tmdbTvVariant }
      : sourceItem;
  const details = useMediaDetailsQuery(
    film.data != null || (sourceItem != null && needsReleaseEnrichment(sourceItem))
      ? (resolved ?? undefined)
      : undefined,
    open,
  );
  const item = resolved == null ? null : applyPrimaryMetadata(resolved, details.data?.catalogue);
  const runtime = item == null ? undefined : mediaRuntimeMinutes(item);
  const episodeRuntime = item == null ? undefined : mediaSortValue(item, 'runtime');
  const isSeries = item?.type === 'TV' || (item?.type === 'ANIME' && !item.isFilm);
  const runtimeLabel = isSeries
    ? [
        episodeRuntime == null ? null : `${Math.round(episodeRuntime)} min/episode`,
        runtime == null ? null : `${Math.round(runtime)} min total`,
      ]
        .filter(Boolean)
        .join(' · ')
    : runtime == null
      ? ''
      : `${Math.round(runtime)} min`;
  const itemId = item?.id;
  const [chosen, setChosen] = useState<CardActionsStep>({
    open,
    itemId,
    view: { kind: 'actions' },
  });
  const synced = syncStep(chosen, open, itemId);
  if (synced !== chosen) setChosen(synced);
  const { view } = synced;
  const go = (next: CardActionsView) => setChosen((step) => ({ ...step, view: next }));
  const back = () => go({ kind: 'actions' });
  const seriesNext = useSeriesNextEpisode(item);
  const links =
    item == null
      ? []
      : providerLinks === 'connected'
        ? providerLinksFor(item, connected)
        : providerLinksFor(item, item.bridgedAniList == null ? [] : [Provider.AniList]);
  const hostRemoval =
    watchlistRemoval != null && watchlistRemoval.entry.item.id === itemId ? watchlistRemoval : null;
  const cachedRemoval = useCachedWatchlistRemoval(
    canWatchlist && hostRemoval == null ? item : null,
    open,
  );
  const removal = hostRemoval ?? cachedRemoval;
  const pickerRemoval = view.kind === 'watchlist-remove' ? (removal ?? view.removal) : null;
  const watchlistVerb = !canWatchlist
    ? null
    : removal != null &&
        (hostRemoval != null ||
          !shouldOfferWatchlistAdd(
            removal.entry,
            connected,
            currentPlatform(),
            removal.errors,
            removal.incomplete,
          ))
      ? 'remove'
      : 'add';

  return (
    <Sheet onClose={onClose} open={open && item != null}>
      {item != null && view.kind === 'list-add' && (
        <AddToListPicker item={item} onBack={back} onClose={onClose} />
      )}
      {item != null && view.kind === 'more' && (
        <MoreActions item={item} key={`more-${item.id}`} onBack={back} onClose={onClose} />
      )}
      {item != null && view.kind === 'list-remove' && listRemoval != null && (
        <ListMembershipForm
          entryId={listRemoval.entryId}
          item={sourceItem ?? item}
          key={`list-remove-${listRemoval.entryId ?? item.id}`}
          onBack={back}
          onDone={onClose}
          present={false}
          subtitle={listRemoval.subtitle}
          target={listRemoval.target}
        />
      )}
      {item != null && view.kind === 'watchlist-add' && (
        <WatchlistAddPicker
          item={item}
          key={`watchlist-add-${item.id}`}
          onCancel={back}
          onCleanClose={onClose}
        />
      )}
      {item != null && pickerRemoval != null && (
        <WatchlistRemovePicker
          entry={pickerRemoval.entry}
          errors={pickerRemoval.errors}
          incomplete={pickerRemoval.incomplete}
          key={`watchlist-remove-${item.id}`}
          onCancel={back}
          onCleanClose={onClose}
        />
      )}
      {item != null && view.kind === 'log' && (
        <LogSheetContent
          key={`log-${view.request.item.id}-${view.request.title}`}
          onClose={back}
          onDismiss={onClose}
          onOpenRequest={(request) => go({ kind: 'log', request })}
          open={open}
          request={view.request}
        />
      )}
      {item != null && view.kind === 'edit-log' && diaryEntry != null && (
        <EditLogSheet
          entry={diaryEntry}
          key={`edit-${diaryEntry.id}`}
          onBack={back}
          onDone={onClose}
          open={open}
        />
      )}
      {item != null && view.kind === 'copy-title' && (
        <CopyTitleView
          catalogueLoaded={details.data != null}
          item={item}
          key={`copy-${item.id}`}
          onBack={back}
          onClose={onClose}
          open={open}
        />
      )}
      {item != null && view.kind === 'actions' && (
        <>
          <SheetHeader>
            <SheetPoster item={item} />
            <SheetHeader.Content>
              <PresstableOpacity
                accessibilityHint="Opens copy options"
                accessibilityRole="button"
                className="min-h-11 justify-center"
                onPress={() => go({ kind: 'copy-title' })}
              >
                <SheetHeader.Title>{item.title}</SheetHeader.Title>
              </PresstableOpacity>
              <SheetHeader.Subtitle>
                {[mediaKindLabel(item), item.year != null ? String(item.year) : null]
                  .filter((part) => part != null)
                  .join(' · ')}
              </SheetHeader.Subtitle>
              {item.type !== 'MANGA' && item.type !== 'BOOK' && (
                <AnimatedView
                  accessible={runtimeLabel !== ''}
                  accessibilityLabel={runtimeLabel}
                  key={`${item.id}-${runtimeLabel}`}
                  className="min-h-5 flex-row items-center gap-1.5 mt-1"
                  style={{
                    animationName: runtimeFade,
                    animationDuration: DURATION.swap,
                    animationTimingFunction: EASE_OUT,
                  }}
                >
                  {runtimeLabel !== '' && (
                    <Ionicons accessible={false} color={muted} name="time-outline" size={14} />
                  )}
                  <Text className="flex-1 text-muted font-sans text-sm">{runtimeLabel}</Text>
                </AnimatedView>
              )}
            </SheetHeader.Content>
          </SheetHeader>

          {credit != null && (
            <View className="mt-4">
              <View className="flex-row items-center gap-3">
                <PersonAvatar
                  className="bg-surface"
                  headshot={credit.headshot}
                  name={credit.name}
                  size="xs"
                />
                <View className="flex-1">
                  <Text className="text-foreground font-sans-semibold text-sm">{credit.name}</Text>
                  {credit.tvCredits == null && (
                    <Text className="text-muted font-sans text-sm">{creditRoleLine(credit)}</Text>
                  )}
                </View>
              </View>
              {credit.tvCredits != null && (
                <View className="mt-2">
                  {credit.tvCredits.map((tvCredit) => (
                    <TvCreditLine
                      credit={tvCredit}
                      key={tvCredit.creditId}
                      onNavigate={onClose}
                      show={item}
                    />
                  ))}
                </View>
              )}
            </View>
          )}

          <View className="mt-5">
            {!watchlistCtaIsPrimary(item) && (
              <LogMediaButton
                item={item}
                key={item.id}
                onOpenRequest={(request) => go({ kind: 'log', request })}
              />
            )}
            {canEditLog && (
              <Button
                className="mb-3"
                icon={<Button.Icon name="create-outline" />}
                label="Edit log"
                onPress={() => go({ kind: 'edit-log' })}
                variant="quiet"
              />
            )}
            <WatchlistRow item={item} onOpenView={go} removal={removal} verb={watchlistVerb} />
            {item.type === 'TV' && seriesNext.status === 'unavailable' && (
              <Text className="text-muted font-sans text-sm mb-6">
                Episodes are logged per season from the details page.
              </Text>
            )}
          </View>

          <ShareButton.Capsule href={routes.details(item.id, item.type)}>
            <Button
              icon={<Button.Icon name="open-outline" />}
              label="View details"
              onPress={() => {
                onClose();
                pushRoute(routes.details(item.id, item.type));
              }}
              variant="quiet"
            />
          </ShareButton.Capsule>
          {links.map((link) => (
            <ProviderLinkRow className="mt-2" key={link.provider} link={link} onOpened={onClose} />
          ))}
          {listRemoval != null && (
            <Button
              className="mt-2"
              icon={<Button.Icon name="trash-outline" />}
              label="Remove from list"
              onPress={() => go({ kind: 'list-remove' })}
              variant="quiet"
            />
          )}
          {canHide && (
            <Button
              className="mt-2"
              icon={<Button.Icon name="eye-off-outline" />}
              label={hideLabel}
              onPress={() => {
                haptics.destructive();
                hideItem({ id: item.id, title: item.title, type: item.type });
                onClose();
              }}
              variant="quiet"
            />
          )}
        </>
      )}
    </Sheet>
  );
}

function WatchlistRow({
  item,
  verb,
  removal,
  onOpenView,
}: {
  item: NormalizedMediaItem;
  verb: 'add' | 'remove' | null;
  removal: WatchlistRemovalTarget | null;
  onOpenView: (view: CardActionsView) => void;
}) {
  let main: ReactNode = null;
  switch (verb) {
    case 'add':
      return <WatchlistAddRow item={item} onOpenView={onOpenView} />;
    case 'remove':
      if (removal != null) {
        main = (
          <UnwatchlistMediaButton
            className="mb-0"
            entry={removal.entry}
            errors={removal.errors}
            incomplete={removal.incomplete}
            key={`unwatchlist-${item.id}`}
            onOpenPicker={() => onOpenView({ kind: 'watchlist-remove', removal })}
          />
        );
      }
      break;
    case null:
      break;
  }
  return (
    <MoreActionsCapsule className="mb-3" item={item} onOpen={(kind) => onOpenView({ kind })}>
      {main}
    </MoreActionsCapsule>
  );
}

function WatchlistAddRow({
  item,
  onOpenView,
}: {
  item: NormalizedMediaItem;
  onOpenView: (view: CardActionsView) => void;
}) {
  const ctaShown = useWatchlistCtaShown(item);
  return (
    <MoreActionsCapsule className="mb-3" item={item} onOpen={(kind) => onOpenView({ kind })}>
      {ctaShown ? (
        <WatchlistMediaButton
          className="mb-0"
          item={item}
          key={`watchlist-${item.id}`}
          onOpenPicker={() => onOpenView({ kind: 'watchlist-add' })}
        />
      ) : null}
    </MoreActionsCapsule>
  );
}
