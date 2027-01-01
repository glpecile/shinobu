import { LinearTransition, useReducedMotion } from 'react-native-reanimated';
import { useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { useWindowDimensions } from '@/lib/window-dimensions';

import { ActionableRow } from '@/components/actionable-row';
import { CenteredNotice } from '@/components/centered-notice';
import Head from '@/components/head';
import { List } from '@/components/List';
import { RefreshControl } from '@/components/refresh-control';
import { Poster } from '@/components/poster';
import { Skeleton, staggerDelay } from '@/components/skeleton';
import { WatchedMark } from '@/components/watched-mark';
import { CardActionsSheet } from '@/features/card-actions/card-actions-sheet';
import { useCardActions } from '@/features/card-actions/use-card-actions';
import { MediaSortControl, SortingLoadedNotice } from '@/features/media-layout/media-sort-control';
import { MediaToolbar, MediaToolbarSkeleton } from '@/features/media-layout/media-toolbar';
import { useListEndPadding } from '@/features/media-layout/watchlist-rows';
import { DURATION, TIMING_EASE_IN_OUT } from '@/lib/motion';
import { sortMediaEntries } from '@/lib/media-sort';
import { Provider } from '@/lib/providers/types';
import { useMediaSort } from '@/state/prefs/media-sort';
import { usePushRoute } from '@/lib/navigation';
import { applyPrimaryMetadata } from '@/lib/providers/merge-metadata';
import { type SerializdListEntry } from '@/lib/providers/serializd/lists';
import { routes } from '@/lib/routes';
import { useSuspenseSerializdListQuery } from '@/state/queries/serializd';
import { useMediaProgress } from '@/state/queries/media-progress';
import type { MediaProgress } from '@/lib/media-progress';
import type { NormalizedMediaItem } from '@/types/media';
import { AddToList } from './list-membership-form';
import { DeleteList } from './delete-list';
import { SerializdListLikeButton } from './list-like-button';
import { RenameList } from './rename-list';
import { ListsHeader, ProviderListLink, ToolbarIcon } from './list-header';
import { ListProgress } from './list-progress';

function entryRoute(entry: SerializdListEntry) {
  return entry.season != null && entry.episode != null
    ? routes.episode(entry.item.id, entry.season, entry.episode)
    : routes.details(entry.item.id, entry.item.type);
}

const membershipLayout = LinearTransition.duration(DURATION.swap).easing(TIMING_EASE_IN_OUT);

export function SerializdListItems({
  username,
  id,
  url,
}: {
  username: string | null;
  id: string;
  url: string;
}) {
  const query = useSuspenseSerializdListQuery(username, id);
  const list = query.data;
  const [actionEntry, setActionEntry] = useState<SerializdListEntry | null>(null);
  const target =
    username != null && username.toLowerCase() === list.owner.toLowerCase()
      ? { provider: Provider.Serializd, username, id, title: list.title, url }
      : null;
  const sort = useMediaSort('lists');
  const reducedMotion = useReducedMotion();
  const progress = useMediaProgress([
    ...new Map(list.entries.map((entry) => [entry.item.id, entry.item])).values(),
  ]);
  const byId = new Map(
    progress.items.map((item, index) => [item.id, { item, state: progress.progress[index] }]),
  );
  const rows = sortMediaEntries(
    list.entries.map((entry) => ({
      id: entry.id,
      entry,
      item: byId.get(entry.item.id)?.item ?? entry.item,
      progress: byId.get(entry.item.id)?.state,
    })),
    sort,
  );
  const pushRoute = usePushRoute();
  const { openActions, sheetProps } = useCardActions();
  const paddingBottom = useListEndPadding(target != null);
  const onEntryActions = (entry: SerializdListEntry, item: NormalizedMediaItem) => {
    setActionEntry(entry);
    openActions(item);
  };
  return (
    <>
      <Head>
        <title>{`${list.title} — Shinobu`}</title>
      </Head>
      <ListsHeader
        copyTitle
        shareHref={routes.serializdList(id)}
        metadata={
          <ListProgress
            countLabel={`${progress.items.length}${list.complete ? '' : '+'} series`}
            partial={!list.complete}
            state={progress}
          />
        }
        provider={Provider.Serializd}
        subtitle={`by ${list.owner}`}
        title={list.title}
      />
      <MediaToolbar
        notice={sort !== 'default' && !list.complete ? <SortingLoadedNotice /> : undefined}
      >
        <MediaSortControl scope="lists" sort={sort} />
        {target != null && <RenameList key={id} target={target} />}
        {target != null && <DeleteList target={target} />}
        <ToolbarIcon>
          <ProviderListLink iconOnly provider={Provider.Serializd} url={url} />
        </ToolbarIcon>
        {username != null && target == null && (
          <ToolbarIcon>
            <SerializdListLikeButton id={id} username={username} />
          </ToolbarIcon>
        )}
      </MediaToolbar>
      <List
        className="flex-1"
        data={rows}
        // Four rows ahead and recycled, as `WatchlistRows`: mounting fresh rows
        // mid-fling is what blanks the list.
        drawDistance={92 * 4}
        estimatedItemSize={92}
        recycleItems
        itemLayoutAnimation={Platform.OS === 'web' || reducedMotion ? undefined : membershipLayout}
        contentContainerStyle={{ paddingBottom }}
        keyExtractor={(entry) => entry.id}
        refreshControl={<RefreshControl onRefresh={query.refetch} />}
        renderItem={({ item: row }) => (
          <SerializdListRow
            entry={row.entry}
            item={row.item}
            onActions={onEntryActions}
            onPress={pushRoute}
            progress={row.progress}
            showActions={target != null}
          />
        )}
        ListFooterComponent={
          !list.complete ? (
            <CenteredNotice>
              <CenteredNotice.Title>More items on Serializd</CenteredNotice.Title>
              <CenteredNotice.Body>{`Serializd returned ${list.entries.length} of ${list.itemCount} items. Open the original list to see the rest.`}</CenteredNotice.Body>
              <CenteredNotice.Actions>
                <ProviderListLink provider={Provider.Serializd} url={url} />
              </CenteredNotice.Actions>
            </CenteredNotice>
          ) : undefined
        }
        ListEmptyComponent={
          list.complete ? (
            <CenteredNotice>
              <CenteredNotice.Icon name="list-outline" />
              <CenteredNotice.Title>This list is empty</CenteredNotice.Title>
              <CenteredNotice.Body>
                {target != null
                  ? 'Use the + button to add your first show.'
                  : 'Items added on Serializd will appear here.'}
              </CenteredNotice.Body>
              <CenteredNotice.Actions>
                <ProviderListLink provider={Provider.Serializd} url={url} />
              </CenteredNotice.Actions>
            </CenteredNotice>
          ) : undefined
        }
      />
      <CardActionsSheet
        {...sheetProps}
        canHide={false}
        listRemoval={
          target == null || actionEntry == null
            ? null
            : { target, entryId: actionEntry.id, subtitle: actionEntry.subtitle }
        }
      />
      {target != null && (
        <AddToList
          items={rows
            .filter((row) => row.entry.season == null && row.entry.episode == null)
            .map((row) => row.item)}
          target={target}
        />
      )}
    </>
  );
}

/** `item` is the list-wide merged item; a season or episode entry keeps its own poster over it. */
function SerializdListRow({
  entry,
  item: merged,
  progress,
  showActions,
  onActions,
  onPress,
}: {
  entry: SerializdListEntry;
  item: NormalizedMediaItem;
  progress: MediaProgress | undefined;
  showActions: boolean;
  onActions: (entry: SerializdListEntry, item: NormalizedMediaItem) => void;
  onPress: (href: string) => void;
}) {
  const item = applyPrimaryMetadata(entry.item, merged);
  return (
    <ActionableRow
      accessibility={{
        accessibilityLabel: `${item.title}. ${entry.subtitle}`,
        accessibilityRole: 'button',
      }}
      className="px-6 py-2.5"
      href={entryRoute(entry)}
      item={item}
      showActions={showActions}
      leading={
        <>
          <Poster recyclingKey={entry.id} size="md" uri={item.coverImage} />
          <View className="shrink ml-4">
            <Text className="font-sans-semibold text-foreground text-base" numberOfLines={2}>
              {item.title}
            </Text>
            <Text className="font-sans text-muted text-xs mt-1" numberOfLines={2}>
              {entry.subtitle}
            </Text>
          </View>
        </>
      }
      onActions={(actionItem) => onActions(entry, actionItem)}
      onPress={() => onPress(entryRoute(entry))}
      trailing={
        <View className="flex-row items-center gap-2">
          {progress != null && <WatchedMark item={item} showProgress state={progress} />}
        </View>
      }
    />
  );
}

/** `signedIn` reserves the slots of Rename and Delete. */
export function SerializdListSkeleton({
  shareHref,
  signedIn,
}: {
  shareHref?: string;
  signedIn: boolean;
}) {
  const compact = useWindowDimensions().width < 640;
  return (
    <>
      <ListsHeader
        metadata={<Skeleton className="h-4 w-28 rounded-full" />}
        provider={Provider.Serializd}
        shareHref={shareHref}
        subtitle=""
      />
      <MediaToolbarSkeleton
        actions={signedIn && compact ? 3 : 1}
        deletable={signedIn && !compact}
        labelled={signedIn && !compact}
        scope="lists"
      />
      {[0, 1, 2, 3].map((index) => (
        <View className="flex-row items-center px-6 py-2.5 gap-4" key={index}>
          <Skeleton className="w-12 h-18 rounded" delay={staggerDelay(index)} />
          <View className="gap-2">
            <Skeleton className="h-5 w-40 rounded-full" delay={staggerDelay(index)} />
            <Skeleton className="h-3 w-24 rounded-full" delay={staggerDelay(index)} />
          </View>
        </View>
      ))}
    </>
  );
}
