import { describe, expect, test } from 'bun:test';

import type { NormalizedMediaItem } from '@/types/media';

import {
  bridgeBooks,
  bridgeQueries,
  pickBridgeMatch,
  showBridgedOnce,
  type BridgeCandidate,
} from './reading-bridge';

// Shapes from AniList and Hardcover, probed 2026-11-18.
const nisemonogatari: BridgeCandidate = {
  id: 143703,
  format: 'NOVEL',
  volumes: 2,
  titles: ['Nisemonogatari', 'Nisemonogatari: Fake Tale', '偽物語'],
  staff: ['NISIOISIN', 'Ishin Nishio', 'Nisio Isin', 'VOFAN'],
};
const onePiece: BridgeCandidate = {
  id: 30013,
  format: 'MANGA',
  volumes: null,
  titles: ['ONE PIECE', 'One Piece'],
  staff: ['Eiichirou Oda'],
};
const mushokuNovel: BridgeCandidate = {
  id: 85470,
  format: 'NOVEL',
  volumes: 26,
  titles: ['Mushoku Tensei: Isekai Ittara Honki Dasu', 'Mushoku Tensei: Jobless Reincarnation'],
  staff: ['Rifujin na Magonote', 'Sirotaka', 'Shirotaka (シロタカ)'],
};
const mushokuManga: BridgeCandidate = {
  ...mushokuNovel,
  id: 85564,
  format: 'MANGA',
  volumes: null,
};
const swordArtOnline: BridgeCandidate = {
  id: 86367,
  format: 'NOVEL',
  volumes: 27,
  titles: ['Sword Art Online'],
  staff: ['Reki Kawahara'],
};

describe('pickBridgeMatch', () => {
  test('a light novel volume matches its AniList novel by title and author', () => {
    const book = {
      title: 'NISEMONOGATARI, Part 1: Fake Tale (Light Novel)',
      authors: ['NISIOISIN', 'VOFAN'],
      series: { name: 'Monogatari (Light Novel)', position: 5 },
    };
    expect(bridgeQueries(book)).toEqual(['NISEMONOGATARI', 'Monogatari']);
    expect(pickBridgeMatch(book, [nisemonogatari])).toEqual({ anilistId: 143703, volume: 1 });
  });

  test('names fold long vowels and the marker can follow the subtitle', () => {
    expect(
      pickBridgeMatch(
        { title: 'One Piece, Vol. 3: Don’t Get Fooled Again', authors: ['Eiichiro Oda'] },
        [onePiece],
      ),
    ).toEqual({ anilistId: 30013, volume: 3 });
    expect(
      pickBridgeMatch({ title: 'NISEMONOGATARI: Fake Tale, Part 2', authors: ['NISIOISIN'] }, [
        nisemonogatari,
      ]),
    ).toEqual({ anilistId: 143703, volume: 2 });
  });

  test('a title without a staff match is no match', () => {
    expect(
      pickBridgeMatch({ title: 'One Piece, Vol. 1', authors: ['Someone Else'] }, [onePiece]),
    ).toBeNull();
  });

  test('a staff match without an equal title is no match', () => {
    expect(
      pickBridgeMatch({ title: 'One Piece Party, Vol. 1', authors: ['Eiichiro Oda'] }, [onePiece]),
    ).toBeNull();
  });

  test('the format tag picks the novel over the manga of the same name', () => {
    const book = {
      title: 'Mushoku Tensei: Jobless Reincarnation (Light Novel), Vol. 4',
      authors: ['Rifujin na Magonote'],
    };
    expect(pickBridgeMatch(book, [mushokuManga, mushokuNovel])).toEqual({
      anilistId: 85470,
      volume: 4,
    });
  });

  test('two entries that both match are no match', () => {
    const book = {
      title: 'Mushoku Tensei: Jobless Reincarnation, Vol. 4',
      authors: ['Rifujin na Magonote'],
    };
    expect(pickBridgeMatch(book, [mushokuManga, mushokuNovel])).toBeNull();
  });

  test('a match by series name alone has no volume number', () => {
    const book = {
      title: 'Sword Art Online Progressive, Vol. 1',
      authors: ['Reki Kawahara'],
      series: { name: 'Sword Art Online' },
    };
    expect(pickBridgeMatch(book, [swordArtOnline])).toEqual({ anilistId: 86367, volume: null });
  });

  test('a special edition matches by title with no volume number', () => {
    const fullmetal = {
      id: 25,
      format: 'MANGA',
      volumes: 27,
      titles: ['Fullmetal Alchemist'],
      staff: ['Hiromu Arakawa'],
    };
    expect(
      pickBridgeMatch(
        { title: 'Fullmetal Alchemist: Fullmetal Edition, Vol. 1', authors: ['Hiromu Arakawa'] },
        [fullmetal],
      ),
    ).toEqual({ anilistId: 25, volume: null });
  });

  test('a volume marker wins over a part marker', () => {
    const jojo = {
      id: 3006,
      format: 'MANGA',
      volumes: 16,
      titles: ['JoJo’s Bizarre Adventure Part 3: Stardust Crusaders'],
      staff: ['Hirohiko Araki'],
    };
    const book = {
      title: 'JoJo’s Bizarre Adventure Part 3: Stardust Crusaders, Vol. 1',
      authors: ['Hirohiko Araki'],
    };
    expect(pickBridgeMatch(book, [jojo])).toEqual({ anilistId: 3006, volume: 1 });
    // Without a volume marker, the arc number is no volume.
    expect(
      bridgeQueries({
        title: 'JoJo’s Bizarre Adventure Part 3: Stardust Crusaders',
        authors: ['Hirohiko Araki'],
      }),
    ).toEqual([]);
  });

  test('a volume 0 or past the entry’s known count has no volume number', () => {
    for (const part of [0, 3]) {
      expect(
        pickBridgeMatch(
          { title: `NISEMONOGATARI, Part ${part} (Light Novel)`, authors: ['NISIOISIN'] },
          [nisemonogatari],
        ),
      ).toEqual({ anilistId: 143703, volume: null });
    }
  });

  test('a book with no volume marker or format tag searches nothing', () => {
    expect(bridgeQueries({ title: 'Piranesi', authors: ['Susanna Clarke'] })).toEqual([]);
  });
});

// Plan 0117 B6: the lists the app already loads, matched with no request.
function card(
  overrides: Partial<NormalizedMediaItem> & Pick<NormalizedMediaItem, 'id' | 'title' | 'type'>,
): NormalizedMediaItem {
  return {
    coverImage: '',
    currentProgress: 0,
    progressUnit: 'chapter',
    lastUpdated: '',
    externalIds: {},
    ...overrides,
  };
}

describe('showBridgedOnce', () => {
  test('the Hardcover volume carries its AniList entry for grouping, which drops out; an entry with no volume stays', () => {
    const entry = card({
      id: 'anilist-143703',
      title: 'Nisemonogatari',
      type: 'MANGA',
      externalIds: { anilist: 143703 },
      readingCredits: { people: ['NISIOISIN'], format: 'NOVEL', volumes: 2 },
    });
    const other = card({
      id: 'anilist-30013',
      title: 'One Piece',
      type: 'MANGA',
      externalIds: { anilist: 30013 },
      readingCredits: { people: ['Eiichirou Oda'], format: 'MANGA' },
    });
    const book = card({
      id: 'hardcover-61',
      title: 'NISEMONOGATARI, Part 1: Fake Tale (Light Novel)',
      type: 'BOOK',
      progressUnit: 'page',
      externalIds: { hardcover: 61 },
      readingCredits: { people: ['NISIOISIN', 'VOFAN'] },
    });
    expect(showBridgedOnce([entry, book, other], [entry, other])).toEqual([
      { ...book, bridgedAniList: { id: 143703, title: 'Nisemonogatari' } },
      other,
    ]);
  });

  test('a book whose title reads as no volume stays apart, as B5 would', () => {
    const manga = card({
      id: 'anilist-1',
      title: 'Battle Royale',
      type: 'MANGA',
      externalIds: { anilist: 1 },
      readingCredits: { people: ['Koushun Takami'], format: 'MANGA' },
    });
    const novel = card({
      id: 'hardcover-9',
      title: 'Battle Royale',
      type: 'BOOK',
      externalIds: { hardcover: 9 },
      readingCredits: { people: ['Koushun Takami'] },
    });
    expect(showBridgedOnce([manga, novel], [manga])).toEqual([manga, novel]);
  });

  test('the card keeps the newer update of the volume and its entry', () => {
    const entry = card({
      id: 'anilist-143703',
      title: 'Nisemonogatari',
      type: 'MANGA',
      externalIds: { anilist: 143703 },
      lastUpdated: '2026-11-18',
      readingCredits: { people: ['NISIOISIN'], format: 'NOVEL', volumes: 2 },
    });
    const book = card({
      id: 'hardcover-61',
      title: 'NISEMONOGATARI, Part 1 (Light Novel)',
      type: 'BOOK',
      lastUpdated: '2025-01-02',
      externalIds: { hardcover: 61 },
      readingCredits: { people: ['NISIOISIN'] },
    });
    expect(showBridgedOnce([book, entry], [entry])[0].lastUpdated).toBe('2026-11-18');
  });
});

describe('bridgeQueries title shapes', () => {
  const queries = (title: string, series?: string) =>
    bridgeQueries({
      title,
      authors: [],
      ...(series != null ? { series: { name: series } } : {}),
    });

  test('a volume marker or a format tag alone reads as a volume', () => {
    expect(queries('One Piece, Vol. 1: Romance Dawn')).toEqual(['One Piece']);
    expect(queries('Battle Royale (Novel)')).toEqual(['Battle Royale']);
  });

  test('reads every spelling of the volume and part markers', () => {
    for (const title of [
      'Berserk Vol 3',
      'Berserk Volume 3',
      'Berserk,Vol. 3',
      'Berserk, Vol.3',
      'Berserk, Vol. 12',
      'Berserk,Part 3',
      'Berserk, Part3',
      'Berserk, Part 12',
      'Berserk(Manga) Vol. 3',
      'Berserk  , Vol. 3',
      'Berserk   Vol. 3',
    ]) {
      expect(queries(title)).toEqual(['Berserk']);
    }
  });

  test('trims a name before its subtitle and drops an empty one', () => {
    expect(queries('Title : Sub, Vol. 1')).toEqual(['Title : Sub', 'Title']);
    expect(queries(': Fake Tale, Part 2')).toEqual([': Fake Tale']);
  });

  test('adds a trimmed series name unless it is blank or repeats a name', () => {
    expect(queries('NISEMONOGATARI, Part 1', 'Monogatari ')).toEqual([
      'NISEMONOGATARI',
      'Monogatari',
    ]);
    expect(queries('One Piece, Vol. 1', 'ONE PIECE')).toEqual(['One Piece']);
    expect(queries('One Piece, Vol. 1', '(Manga)')).toEqual(['One Piece']);
  });
});

describe('pickBridgeMatch folding and gates', () => {
  const candidate = (overrides: Partial<BridgeCandidate>): BridgeCandidate => ({
    id: 1,
    format: 'MANGA',
    volumes: null,
    titles: ['One Piece'],
    staff: ['Eiichiro Oda'],
    ...overrides,
  });

  test('a manga tag skips the novel of the same name', () => {
    const book = {
      title: 'Mushoku Tensei: Jobless Reincarnation (Manga), Vol. 4',
      authors: ['Rifujin na Magonote'],
    };
    expect(pickBridgeMatch(book, [mushokuNovel, mushokuManga])).toEqual({
      anilistId: 85564,
      volume: 4,
    });
  });

  test('names fold accents, doubled vowels, punctuation and word order', () => {
    const pairs: [string, string, string][] = [
      ['One Piece', 'Eiichirō Oda', 'Eiichirou Oda'],
      ['One Piece', 'Yuusei Oda', 'Yusei Oda'],
      ['One Piece', 'Ryoota Oda', 'Ryota Oda'],
      ['One Piece', 'NISIOISIN', 'Nisio Isin'],
      ['One Piece', 'Nishio Ishin', 'Ishin Nishio'],
      ['Chainsaw-Man', 'Eiichiro Oda', 'Eiichiro Oda'],
    ];
    for (const [title, author, staff] of pairs) {
      expect(
        pickBridgeMatch({ title: `${title}, Vol. 2`, authors: [author] }, [
          candidate({ titles: ['One Piece', 'Chainsawman'], staff: [staff] }),
        ]),
      ).toEqual({ anilistId: 1, volume: 2 });
    }
  });

  test('a series name that names no candidate is no match', () => {
    expect(
      pickBridgeMatch(
        { title: 'Romance Dawn, Vol. 1', authors: ['Eiichiro Oda'], series: { name: 'Wanted' } },
        [candidate({})],
      ),
    ).toBeNull();
  });

  test('a series name matches through its format tag', () => {
    expect(
      pickBridgeMatch(
        {
          title: 'Sword Art Online Progressive, Vol. 1',
          authors: ['Reki Kawahara'],
          series: { name: 'Sword Art Online (Light Novel)' },
        },
        [swordArtOnline],
      ),
    ).toEqual({ anilistId: 86367, volume: null });
  });

  test('an unnumbered volume is volume 1 only of a single-volume entry', () => {
    const book = { title: 'One Piece (Manga)', authors: ['Eiichiro Oda'] };
    expect(pickBridgeMatch(book, [candidate({ volumes: 1 })])).toEqual({
      anilistId: 1,
      volume: 1,
    });
    expect(pickBridgeMatch(book, [candidate({ volumes: 3 })])).toEqual({
      anilistId: 1,
      volume: null,
    });
  });

  test('an omnibus numbers its own volumes, and "in" between words is no omnibus', () => {
    for (const title of [
      'One Piece: 3-in-1, Vol. 1',
      'One Piece: 3 in 1, Vol. 1',
      'One Piece: 12-in-12, Vol. 1',
    ]) {
      expect(pickBridgeMatch({ title, authors: ['Eiichiro Oda'] }, [candidate({})])).toEqual({
        anilistId: 1,
        volume: null,
      });
    }
    expect(
      pickBridgeMatch({ title: 'One Piece: Lost in 2, Vol. 1', authors: ['Eiichiro Oda'] }, [
        candidate({}),
      ])?.volume,
    ).toBe(1);
  });
});

describe('bridgeBooks', () => {
  const entry = card({
    id: 'anilist-30013',
    title: 'One Piece',
    type: 'MANGA',
    externalIds: { anilist: 30013 },
    readingCredits: { people: ['Eiichiro Oda'], format: 'MANGA' },
  });
  const book = (title: string, extra: Partial<NormalizedMediaItem> = {}) =>
    card({
      id: `hardcover-${title}`,
      title,
      type: 'BOOK',
      readingCredits: { people: ['Eiichiro Oda'] },
      ...extra,
    });

  test('bridges a book marked by a volume or by a format tag alone', () => {
    const volume = book('One Piece, Vol. 1');
    const tagged = book('One Piece (Manga)');
    expect([...bridgeBooks([volume, tagged], [entry])]).toEqual([
      [volume.id, { id: 30013, title: 'One Piece' }],
      [tagged.id, { id: 30013, title: 'One Piece' }],
    ]);
  });

  test('bridges through the book series name', () => {
    const progressive = book('Romance Dawn, Vol. 1', {
      readingCredits: { people: ['Eiichiro Oda'], series: 'One Piece' },
    });
    expect(bridgeBooks([progressive], [entry]).get(progressive.id)?.id).toBe(30013);
  });

  test('skips items that are not credited books and entries that are not credited manga', () => {
    const uncredited = card({ id: 'hardcover-1', title: 'One Piece, Vol. 1', type: 'BOOK' });
    const manga = { ...entry, id: 'anilist-1', title: 'One Piece, Vol. 1' };
    const entries = [
      { ...entry, type: 'BOOK' as const },
      { ...entry, externalIds: {} },
      { ...entry, readingCredits: undefined },
    ];
    expect(bridgeBooks([uncredited, manga], [entry]).size).toBe(0);
    expect(bridgeBooks([book('One Piece, Vol. 1')], entries).size).toBe(0);
  });
});

describe('showBridgedOnce update order', () => {
  const entry = card({
    id: 'anilist-30013',
    title: 'One Piece',
    type: 'MANGA',
    externalIds: { anilist: 30013 },
    lastUpdated: '2026-01-01',
    readingCredits: { people: ['Eiichiro Oda'], format: 'MANGA' },
  });
  const book = card({
    id: 'hardcover-1',
    title: 'One Piece, Vol. 1',
    type: 'BOOK',
    lastUpdated: '2026-06-01',
    readingCredits: { people: ['Eiichiro Oda'] },
  });

  test('a newer volume keeps its own update', () => {
    expect(showBridgedOnce([book, entry], [entry])[0].lastUpdated).toBe('2026-06-01');
  });

  test('a volume whose entry is not on screen keeps its own update', () => {
    expect(showBridgedOnce([book], [entry])).toEqual([
      { ...book, bridgedAniList: { id: 30013, title: 'One Piece' } },
    ]);
  });
});
