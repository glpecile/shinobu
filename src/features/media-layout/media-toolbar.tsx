import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/button';
import { Rail } from '@/components/rail';
import { Skeleton } from '@/components/skeleton';
import { ViewToggle } from '@/components/view-toggle';
import { cn } from '@/lib/cn';
import { useMediaSort, type MediaSortScope } from '@/state/prefs/media-sort';
import {
  setWatchlistView,
  useWatchlistView,
  type WatchlistView,
} from '@/state/prefs/watchlist-view';

import { MediaSortControl } from './media-sort-control';

export function MediaToolbar({
  children,
  view,
  notice,
}: {
  children: ReactNode;
  view?: WatchlistView;
  notice?: ReactNode;
}) {
  return (
    <View className={cn('gap-2 px-6 pb-3', notice == null && 'pointer-fine:pb-0')}>
      <View className="flex-row items-center pointer-fine:items-start gap-3">
        <View className="flex-1 min-w-0">
          <Rail accessibilityLabel="Title controls" role="group">
            <Rail.Content className="min-h-11 items-center gap-2 pe-8">{children}</Rail.Content>
          </Rail>
        </View>
        {view != null && (
          <View className="shrink-0 min-h-11 justify-center">
            <ViewToggle size="sm" onChange={setWatchlistView} view={view} />
          </View>
        )}
      </View>
      {notice}
    </View>
  );
}

export function MediaToolbarSkeleton({
  filter = false,
  labelled = false,
  deletable = false,
  actions = 0,
  layout = false,
  scope = 'watchlist',
}: {
  filter?: boolean;
  labelled?: boolean;
  deletable?: boolean;
  actions?: number;
  layout?: boolean;
  scope?: MediaSortScope;
}) {
  const view = useWatchlistView();
  const sort = useMediaSort(scope);
  return (
    <MediaToolbar view={layout ? view : undefined}>
      {filter && <Skeleton className="h-9.5 w-36 shrink-0 rounded-full" />}
      <MediaSortControl scope={scope} sort={sort} />
      {labelled && (
        <Button
          disabled
          icon={<Button.Icon name="create-outline" />}
          label="Rename"
          onPress={() => {}}
          size="sm"
          variant="quiet"
        />
      )}
      {deletable && (
        <Button
          disabled
          icon={<Button.Icon name="trash-outline" />}
          label="Delete"
          onPress={() => {}}
          size="sm"
          variant="quiet"
        />
      )}
      {Array.from({ length: actions }).map((_, index) => (
        <View className="size-11 -mx-0.75 items-center justify-center" key={index}>
          <Skeleton className="size-9.5 rounded-full" />
        </View>
      ))}
    </MediaToolbar>
  );
}
