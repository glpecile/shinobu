import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, beforeEach, describe, expect, mock, test } from 'bun:test';
import type { ReactNode } from 'react';

import type { NormalizedMediaItem } from '@/types/media';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());

interface CapturedCopyProps {
  alternates?: string[];
  title: string;
  tmdbId?: number;
  year?: number | null;
}

let captured: CapturedCopyProps | null = null;
let capturedItem: NormalizedMediaItem | null = null;
let animeCalls: Array<{ mediaId: number | null; type: string | undefined; active: boolean | undefined }> = [];
let detailsCalls: Array<{ item: NormalizedMediaItem | undefined; active: boolean | undefined }> = [];
let animeData: NormalizedMediaItem | undefined;
let catalogueData: NormalizedMediaItem | null | undefined;

function PassThrough({ children }: { children?: ReactNode }) {
  return <div>{children}</div>;
}

mock.module('@/features/write-sheet/write-sheet', () => ({
  WriteSheet: { Step: PassThrough },
}));
mock.module('@/features/copy-title/copy-title', () => ({
  alternateTitles: (item: NormalizedMediaItem): string[] => {
    capturedItem = item;
    return [];
  },
  CopyTitleOptions: (props: CapturedCopyProps) => {
    captured = props;
    return null;
  },
}));
mock.module('@/state/queries/anilist', () => ({
  useAnimeByIdQuery: (mediaId: number | null, type?: string, active?: boolean) => {
    animeCalls.push({ mediaId, type, active });
    return { data: mediaId != null ? animeData : undefined };
  },
}));
mock.module('@/state/queries/media-details', () => ({
  useMediaDetailsQuery: (item: NormalizedMediaItem | undefined, active?: boolean) => {
    detailsCalls.push({ item, active });
    return { data: item != null && catalogueData !== undefined ? { catalogue: catalogueData } : undefined };
  },
}));

const { cleanup, render } = await import('@testing-library/react');
const { CopyTitleView } = await import('./copy-title-view');

function makeItem(overrides: Partial<NormalizedMediaItem>): NormalizedMediaItem {
  return {
    id: 'simkl-1',
    title: 'Seitokai ni mo Ana wa Aru!',
    type: 'ANIME',
    coverImage: '',
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '',
    externalIds: {},
    ...overrides,
  };
}

function noop() {}

beforeEach(() => {
  cleanup();
  captured = null;
  capturedItem = null;
  animeCalls = [];
  detailsCalls = [];
  animeData = undefined;
  catalogueData = undefined;
});

describe('CopyTitleView', () => {
  test('fetches AniList alternates for a Simkl anime row and forwards open', () => {
    const row = makeItem({
      externalIds: { simkl: 10, anilist: 192345, tmdb: 280000 },
      year: 2026,
    });
    animeData = makeItem({
      id: 'anilist-192345',
      titles: {
        english: 'There Is Also a Hole in the Student Organization!',
        romaji: 'Seitokai ni mo Ana wa Aru!',
        native: '生徒会にも穴はある！',
      },
      externalIds: { anilist: 192345 },
    });

    const view = render(
      <CopyTitleView catalogueLoaded={false} item={row} onBack={noop} onClose={noop} open />,
    );
    expect(animeCalls).toEqual([{ mediaId: 192345, type: 'ANIME', active: true }]);
    expect(detailsCalls).toEqual([{ item: undefined, active: true }]);
    expect(capturedItem?.titles).toEqual({
      english: 'There Is Also a Hole in the Student Organization!',
      romaji: 'Seitokai ni mo Ana wa Aru!',
      native: '生徒会にも穴はある！',
    });
    expect(captured?.tmdbId).toBe(280000);
    expect(captured?.year).toBe(2026);

    view.rerender(
      <CopyTitleView
        catalogueLoaded={false}
        item={row}
        onBack={noop}
        onClose={noop}
        open={false}
      />,
    );
    expect(animeCalls.at(-1)).toEqual({ mediaId: 192345, type: 'ANIME', active: false });
    expect(detailsCalls.at(-1)).toEqual({ item: undefined, active: false });
  });

  test('fetches TMDB titles for anime films missing English or AniList id, and skips AniList when romaji is present', () => {
    const anilistFilm = makeItem({
      id: 'anilist-21519',
      title: 'Kimi no Na wa.',
      isFilm: true,
      titles: { romaji: 'Kimi no Na wa.', native: '君の名は。' },
      externalIds: { anilist: 21519 },
    });
    catalogueData = makeItem({
      id: 'tmdb-movie-372058',
      type: 'MOVIE',
      title: 'Your Name.',
      titles: { english: 'Your Name.', native: '君の名は。' },
      year: 2016,
      externalIds: { tmdb: 372058 },
    });

    render(
      <CopyTitleView
        catalogueLoaded={false}
        item={anilistFilm}
        onBack={noop}
        onClose={noop}
        open
      />,
    );
    expect(animeCalls).toEqual([{ mediaId: null, type: 'ANIME', active: true }]);
    expect(detailsCalls).toEqual([{ item: anilistFilm, active: true }]);
    expect(capturedItem?.titles).toEqual({
      english: 'Your Name.',
      romaji: 'Kimi no Na wa.',
      native: '君の名は。',
    });
    expect(captured?.tmdbId).toBe(372058);
    expect(captured?.year).toBe(2016);

    cleanup();
    animeCalls = [];
    detailsCalls = [];
    const simklFilm = makeItem({
      id: 'simkl-2',
      title: 'Kimi no Na wa.',
      isFilm: true,
      externalIds: { simkl: 2, tmdb: 372058 },
    });
    render(
      <CopyTitleView catalogueLoaded={false} item={simklFilm} onBack={noop} onClose={noop} open />,
    );
    expect(animeCalls).toEqual([{ mediaId: null, type: 'ANIME', active: true }]);
    expect(detailsCalls).toEqual([{ item: simklFilm, active: true }]);
    expect(capturedItem?.titles).toEqual({
      english: 'Your Name.',
      native: '君の名は。',
    });
  });

  test('enriches movies with TMDB titles, id and year, and skips books and already-loaded catalogues', () => {
    const movie = makeItem({
      id: 'simkl-movie-1',
      type: 'MOVIE',
      title: 'Parasite',
      externalIds: { simkl: 99 },
    });
    catalogueData = makeItem({
      id: 'tmdb-movie-496243',
      type: 'MOVIE',
      title: 'Parasite',
      titles: { english: 'Parasite', native: '기생충' },
      year: 2019,
      externalIds: { tmdb: 496243 },
    });

    const view = render(
      <CopyTitleView catalogueLoaded={false} item={movie} onBack={noop} onClose={noop} open />,
    );
    expect(animeCalls).toEqual([{ mediaId: null, type: 'ANIME', active: true }]);
    expect(detailsCalls).toEqual([{ item: movie, active: true }]);
    expect(capturedItem?.titles).toEqual({ english: 'Parasite', native: '기생충' });
    expect(captured?.tmdbId).toBe(496243);
    expect(captured?.year).toBe(2019);

    animeCalls = [];
    detailsCalls = [];
    view.rerender(
      <CopyTitleView catalogueLoaded item={movie} onBack={noop} onClose={noop} open />,
    );
    expect(detailsCalls).toEqual([{ item: undefined, active: true }]);

    animeCalls = [];
    detailsCalls = [];
    const book = makeItem({
      id: 'hardcover-1',
      type: 'BOOK',
      title: 'Dune',
      externalIds: { hardcover: 1 },
    });
    view.rerender(
      <CopyTitleView catalogueLoaded={false} item={book} onBack={noop} onClose={noop} open />,
    );
    expect(animeCalls).toEqual([{ mediaId: null, type: 'ANIME', active: true }]);
    expect(detailsCalls).toEqual([{ item: undefined, active: true }]);
  });
});
