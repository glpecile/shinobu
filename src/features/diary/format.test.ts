import { expect, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';

import { matchesDiaryFormat } from './format';

function item(id: string, type: NormalizedMediaItem['type'] = 'MOVIE'): NormalizedMediaItem {
  return {
    id,
    title: 'Untitled',
    coverImage: '',
    type,
    currentProgress: 0,
    progressUnit: 'episode',
    lastUpdated: '2026-07-20T00:00:00.000Z',
    externalIds: {},
  };
}

test('matchesDiaryFormat keeps each kind and puts manga and books under Reading', () => {
  const film = item('film');
  const series = item('tv', 'TV');
  expect(matchesDiaryFormat(film, 'ALL')).toBe(true);
  expect(matchesDiaryFormat(film, 'MOVIE')).toBe(true);
  expect(matchesDiaryFormat(series, 'TV')).toBe(true);
  expect(matchesDiaryFormat(film, 'TV')).toBe(false);
  expect(
    [film, item('manga', 'MANGA'), item('book', 'BOOK')]
      .filter((candidate) => matchesDiaryFormat(candidate, 'READING'))
      .map((candidate) => candidate.id),
  ).toEqual(['manga', 'book']);
});
