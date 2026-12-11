import { expect, test } from 'bun:test';

const source = (path: string) => Bun.file(path).text();

test('watchlist rows stay on the surfaces plan 0031 gives them (R12, R13, R35)', async () => {
  const sheet = await source('src/features/card-actions/card-actions-sheet.tsx');
  for (const text of [
    'canWatchlist?: boolean',
    'canWatchlist = true',
    'WatchlistMediaButton',
    'watchlistRemoval = null',
    'UnwatchlistMediaButton',
    'useCachedWatchlistRemoval',
  ])
    expect(sheet).toContain(text);

  const hook = await source('src/features/watchlist/use-cached-watchlist-removal.ts');
  expect(hook).toContain('findWatchlistRemoval');
  expect(hook).toContain('watchlistQueryKeys.inputs()');
  expect(hook).toContain('useSyncExternalStore');
  expect(hook).not.toContain('useQuery(');
  expect(hook).not.toContain('fetchQuery');

  expect(await source('src/app/(tabs)/diary.tsx')).toContain('canWatchlist={false}');
  expect(await source('src/app/watchlist/index.tsx')).toContain('watchlistRemoval={');

  for (const path of [
    'src/app/(tabs)/search.tsx',
    'src/app/(tabs)/index.tsx',
    'src/features/person/person-details-view.tsx',
    'src/features/studio/studio-details-view.tsx',
  ]) {
    const text = await source(path);
    expect({ path, sheet: text.includes('CardActionsSheet') }).toEqual({ path, sheet: true });
    expect({ path, opted: text.includes('canWatchlist') }).toEqual({ path, opted: false });
  }
  for (const path of [
    'src/app/details/[provider]/[id]/index.tsx',
    'src/app/(tabs)/search.tsx',
    'src/app/(tabs)/index.tsx',
    'src/app/(tabs)/diary.tsx',
    'src/features/person/person-details-view.tsx',
    'src/features/studio/studio-details-view.tsx',
  ]) {
    const text = await source(path);
    expect({ path, removal: /watchlistRemoval|UnwatchlistMediaButton/.test(text) }).toEqual({
      path,
      removal: false,
    });
  }

  const card = await source('src/features/up-next/ui/episode-card.tsx');
  expect(card).not.toContain('WatchlistMediaButton');
  expect(card).not.toContain('CardActionsSheet');
});
