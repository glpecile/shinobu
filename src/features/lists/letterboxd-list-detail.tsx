import { LinearTransition, useReducedMotion } from 'react-native-reanimated';
import { Platform, View } from 'react-native';
import { useWindowDimensions } from '@/lib/window-dimensions';

import { CenteredNotice } from '@/components/centered-notice';
import Head from '@/components/head';
import { LoadMoreFooter } from '@/components/load-more-footer';
import { Skeleton } from '@/components/skeleton';
import { WallSkeleton } from '@/features/anime-seasons/wall-skeleton';
import { CardActionsSheet } from '@/features/card-actions';
import { useCardActions } from '@/features/card-actions/use-card-actions';
import { MediaLayout } from '@/features/media-layout/media-layout';
import { MediaSortControl, SortingLoadedNotice } from '@/features/media-layout/media-sort-control';
import { MediaToolbar, MediaToolbarSkeleton } from '@/features/media-layout/media-toolbar';
import { DURATION, TIMING_EASE_IN_OUT } from '@/lib/motion';
import { sortMediaEntries } from '@/lib/media-sort';
import { ProviderBlockedError } from '@/lib/providers/errors';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { useMediaSort } from '@/state/prefs/media-sort';
import { usePushRoute } from '@/lib/navigation';
import { routes } from '@/lib/routes';
import { useWatchlistView } from '@/state/prefs/watchlist-view';
import { useSuspenseLetterboxdListFilmsQuery } from '@/state/queries/letterboxd';
import { useMediaProgress } from '@/state/queries/media-progress';
import type { NormalizedMediaItem } from '@/types/media';
import { ListsHeader, ProviderListLink, ToolbarIcon } from './list-header';
import { LetterboxdBlockedNote } from './letterboxd-blocked';
import { AddToList } from './list-membership-form';
import { RenameList } from './rename-list';
import { ListLikeButton } from './list-like-button';
import { ListProgress } from './list-progress';
import { ListsLoadError } from './lists-page';

const membershipLayout = LinearTransition.duration(DURATION.swap).easing(TIMING_EASE_IN_OUT);
const NO_SOURCES: ProviderId[] = [];

export function LetterboxdListFilms({
  username,
  owner,
  slug,
  url,
}: {
  username: string | null;
  owner: string;
  slug: string;
  url: string;
}) {
  const pages = useSuspenseLetterboxdListFilmsQuery(owner, slug);
  const pushRoute = usePushRoute();
  const { openActions, sheetProps } = useCardActions();
  const view = useWatchlistView();
  const sort = useMediaSort('lists');
  const reducedMotion = useReducedMotion();
  const loaded = [
    ...new Map(
      (pages.data?.pages.flatMap((page) => page.items) ?? []).map((item) => [item.id, item]),
    ).values(),
  ];
  const progress = useMediaProgress(loaded);
  const items = progress.items;
  const progressById = new Map(items.map((item, index) => [item.id, progress.progress[index]]));
  const shareHref = routes.letterboxdList(owner, slug);
  const blocked = pages.error instanceof ProviderBlockedError;
  if (pages.data == null)
    return (
      <ListsLoadError
        blocked={blocked}
        retrying={pages.isFetching}
        onRetry={() => pages.refetch()}
        provider={Provider.Letterboxd}
        shareHref={shareHref}
        url={url}
      />
    );
  // Outside the JSX below, which depends on `pages` (a new tracked result every
  // render): here React Compiler keeps them stable, so cells skip re-rendering.
  const entries = sortMediaEntries(
    items.map((item) => ({ id: item.id, item, sources: NO_SOURCES, sourceIds: [item.id] })),
    sort,
  );
  const watched = (item: NormalizedMediaItem) => progressById.get(item.id);
  const onItemPress = (item: NormalizedMediaItem) => pushRoute(routes.details(item.id, item.type));
  const title = pages.data.pages[0].title;
  const target =
    username != null && username.toLowerCase() === owner.toLowerCase()
      ? { provider: Provider.Letterboxd, username, owner, slug, title, url }
      : null;
  return (
    <>
      <Head>
        <title>{`${title} — Shinobu`}</title>
      </Head>
      <ListsHeader
        copyTitle
        shareHref={shareHref}
        metadata={
          <ListProgress
            countLabel={`${items.length}${pages.hasNextPage ? '+' : ''} ${items.length === 1 ? 'film' : 'films'}`}
            partial={pages.hasNextPage}
            state={progress}
          />
        }
        provider={Provider.Letterboxd}
        subtitle={`by ${owner}`}
        title={title}
      />
      <MediaToolbar
        notice={sort !== 'default' && pages.hasNextPage ? <SortingLoadedNotice /> : undefined}
        view={view}
      >
        <MediaSortControl scope="lists" sort={sort} />
        {target != null && <RenameList key={`${owner}/${slug}`} target={target} />}
        <ToolbarIcon>
          <ProviderListLink iconOnly provider={Provider.Letterboxd} url={url} />
        </ToolbarIcon>
        {username != null && (
          <ToolbarIcon>
            <ListLikeButton
              key={`${username}/${owner}/${slug}`}
              owner={owner}
              slug={slug}
              url={url}
              username={username}
            />
          </ToolbarIcon>
        )}
      </MediaToolbar>
      {items.length === 0 ? (
        <CenteredNotice>
          <CenteredNotice.Icon name="list-outline" />
          <CenteredNotice.Title>This list is empty</CenteredNotice.Title>
          <CenteredNotice.Body>
            {target != null
              ? 'Use the + button to add your first film.'
              : 'Films added to this list on Letterboxd will appear here.'}
          </CenteredNotice.Body>
          <CenteredNotice.Actions>
            <ProviderListLink provider={Provider.Letterboxd} url={url} />
          </CenteredNotice.Actions>
        </CenteredNotice>
      ) : (
        <MediaLayout
          showActions={target != null}
          itemLayoutAnimation={
            Platform.OS === 'web' || reducedMotion ? undefined : membershipLayout
          }
          watched={watched}
          entries={entries}
          footer={
            blocked && pages.isFetchNextPageError ? (
              <View className="px-4 py-8">
                <LetterboxdBlockedNote
                  onRetry={() => pages.fetchNextPage()}
                  pages="the rest of this list’s films"
                  retrying={pages.isFetchingNextPage}
                  url={url}
                />
              </View>
            ) : (
              <LoadMoreFooter
                failed={pages.isFetchNextPageError}
                loading={pages.isFetchingNextPage}
                noun="films"
                onRetry={() => void pages.fetchNextPage()}
              />
            )
          }
          onEndReached={
            pages.hasNextPage && !pages.isFetchingNextPage && !pages.isFetchNextPageError
              ? () => void pages.fetchNextPage()
              : undefined
          }
          onItemActions={openActions}
          onItemPress={onItemPress}
          onRefresh={pages.refetch}
        />
      )}
      <CardActionsSheet
        {...sheetProps}
        canHide={false}
        listRemoval={target == null ? null : { target }}
      />
      {target != null && <AddToList items={items} target={target} />}
    </>
  );
}

export function ListFilmsSkeleton({
  likeButton,
  owned,
  shareHref,
}: {
  likeButton: boolean;
  owned: boolean;
  shareHref?: string;
}) {
  const compact = useWindowDimensions().width < 640;
  return (
    <View className="flex-1">
      <ListsHeader
        metadata={<Skeleton className="h-4 w-28 rounded-full" />}
        provider={Provider.Letterboxd}
        shareHref={shareHref}
        subtitle=""
      />
      <MediaToolbarSkeleton
        actions={1 + (likeButton ? 1 : 0) + (owned && compact ? 1 : 0)}
        labelled={owned && !compact}
        layout
        scope="lists"
      />
      <WallSkeleton />
    </View>
  );
}
