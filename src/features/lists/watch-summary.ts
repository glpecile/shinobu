import type { MediaProgress } from '@/lib/media-progress';

export function watchSummary(progress: readonly MediaProgress[], films: boolean, partial: boolean) {
  const seen = progress.filter((entry) => entry.watched).length;
  return {
    seen,
    label: `${seen} of ${progress.length}${partial ? ' loaded' : ''} ${films ? 'watched' : 'series with watch history'}`,
  };
}
