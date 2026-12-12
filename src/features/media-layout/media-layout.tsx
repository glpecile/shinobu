import type { WatchlistEntry } from '@/lib/core/watchlist/types';
import { useWatchlistView } from '@/state/prefs/watchlist-view';

import { PosterWall, useWallMetrics } from './poster-wall';
import type { MediaLayoutProps } from './types';
import { useListStart } from './use-list-start';
import { WatchlistRows } from './watchlist-rows';

const entryIds = (entry: WatchlistEntry) => [entry.id];

export function MediaLayout(props: Omit<MediaLayoutProps, 'start'>) {
  const view = useWatchlistView();
  const { columns } = useWallMetrics();
  const Layout = view === 'grid' ? PosterWall : WatchlistRows;
  const start = useListStart(view === 'grid' ? `grid-${columns}` : view, props.entries, entryIds);
  return <Layout {...props} start={start} />;
}
