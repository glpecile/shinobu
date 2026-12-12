import { describe, expect, test } from 'bun:test';
import * as Schema from 'effect/Schema';

import { localDayKey } from '@/lib/core/diary/merge';

import {
  HardcoverBook,
  normalizeHardcoverBook,
  normalizeHardcoverJournal,
  normalizeHardcoverLibraryRow,
} from './normalize';

const NOW = '2026-11-12T12:00:00.000Z';

describe('normalizeHardcoverBook', () => {
  test('a full book carries its cover, pages, description and rating, and missing ones leave no field', () => {
    expect(
      normalizeHardcoverBook(
        {
          id: 1203,
          title: "God's Junk Drawer",
          description: 'A drawer full of strange things.',
          pages: 352,
          release_year: 2025,
          rating: 4.1,
          ratings_count: 87,
          image: { url: 'https://assets.hardcover.app/gjd.jpg' },
        },
        NOW,
      ),
    ).toEqual({
      id: 'hardcover-1203',
      title: "God's Junk Drawer",
      coverImage: 'https://assets.hardcover.app/gjd.jpg',
      overview: 'A drawer full of strange things.',
      year: 2025,
      ratings: [{ source: 'hardcover', value: 4.1, scale: 5, votes: 87 }],
      type: 'BOOK',
      currentProgress: 0,
      progressUnit: 'page',
      totalEpisodes: 352,
      lastUpdated: NOW,
      externalIds: { hardcover: 1203 },
    });

    const item = normalizeHardcoverBook(
      { id: 77, title: 'No Longer Human', description: '  ', pages: 0, rating: 0, image: {} },
      NOW,
    );

    expect(item.coverImage).toBe('');
    expect(item).not.toContainKeys(['overview', 'totalEpisodes', 'ratings', 'year']);

    const book = Schema.decodeUnknownSync(HardcoverBook)({
      id: 61,
      title: 'NISEMONOGATARI, Part 1: Fake Tale (Light Novel)',
      contributions: [{ author: { name: null } }, { author: { name: 'NISIOISIN' } }],
      featured_book_series: { series: { name: null } },
    });
    expect(normalizeHardcoverBook(book, NOW).readingCredits).toEqual({ people: ['NISIOISIN'] });
  });
});

describe('normalizeHardcoverLibraryRow', () => {
  const row = {
    status_id: 2,
    created_at: '2026-11-01T10:00:00.123456+00:00',
    updated_at: '2026-11-10T21:30:00.654321+00:00',
    book: { id: 61, title: 'No Longer Human', pages: 176 },
  };

  test('progress and page totals come from the open read, then the entry edition, and an audiobook shows none', () => {
    const entry = normalizeHardcoverLibraryRow({
      ...row,
      edition: { pages: 200 },
      user_book_reads: [{ progress_pages: 142, edition: { pages: 380 } }],
    });

    expect(entry).toMatchObject({
      statusId: 2,
      addedAt: '2026-11-01T10:00:00.123Z',
      item: { currentProgress: 142, totalEpisodes: 380, lastUpdated: '2026-11-10T21:30:00.654Z' },
    });

    const audiobook = normalizeHardcoverLibraryRow({
      ...row,
      user_book_reads: [{ progress_seconds: 5400, edition: {} }],
    });

    expect(audiobook?.item.currentProgress).toBe(0);
    expect(audiobook?.item).not.toContainKey('totalEpisodes');

    const wanted = normalizeHardcoverLibraryRow({
      ...row,
      status_id: 1,
      updated_at: undefined,
      edition: { pages: 200 },
      user_book_reads: [],
    });

    expect(wanted).toMatchObject({
      statusId: 1,
      item: { currentProgress: 0, totalEpisodes: 200, lastUpdated: '2026-11-01T10:00:00.123Z' },
    });
  });
});

describe('normalizeHardcoverJournal', () => {
  const book = { id: 61, title: 'No Longer Human' };

  test('a journal entry keeps the reader day, falls back to the event instant, and bounds its progress', () => {
    const entry = normalizeHardcoverJournal({
      id: '501',
      event: 'status_read',
      action_at: '2026-03-09T00:00:00+00:00',
      journal_date: '2026-03-09',
      book,
    });

    expect(entry).toMatchObject({ id: 'hardcover-501', dateOnly: true, readingEvent: 'finished' });
    for (const zone of ['America/Argentina/Buenos_Aires', 'Asia/Tokyo']) {
      expect(localDayKey(entry!, zone)).toBe('2026-03-09');
    }

    const undated = normalizeHardcoverJournal({
      id: 502,
      event: 'status_currently_reading',
      action_at: '2026-03-09T00:00:00+00:00',
      book,
    });

    expect(undated).toMatchObject({
      watchedAt: '2026-03-09T00:00:00.000Z',
      readingEvent: 'started',
    });
    expect(undated).not.toContainKey('dateOnly');

    const first = normalizeHardcoverJournal({
      id: 503,
      event: 'progress_updated',
      action_at: '2026-11-19T20:09:37+00:00',
      book,
      metadata: { progress: 12.4, progress_pages: 26 },
    });

    expect(first).toMatchObject({
      readingEvent: 'progressed',
      pages: { from: 1, to: 26 },
      percent: { from: 0, to: 12 },
    });

    const unfinished = normalizeHardcoverJournal({
      id: 504,
      event: 'progress_updated',
      action_at: '2026-11-19T20:09:37+00:00',
      book,
      metadata: { progress: 99.7, progress_was: 0.3 },
    });

    expect(unfinished).toMatchObject({ percent: { from: 1, to: 99 } });
  });
});
