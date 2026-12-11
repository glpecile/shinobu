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

const nisemonogatariPart1 = {
  title: 'NISEMONOGATARI, Part 1: Fake Tale (Light Novel)',
  authors: ['NISIOISIN', 'VOFAN'],
  series: { name: 'Monogatari (Light Novel)', position: 5 },
};

const candidate = (overrides: Partial<BridgeCandidate>): BridgeCandidate => ({
  id: 1,
  format: 'MANGA',
  volumes: null,
  titles: ['One Piece'],
  staff: ['Eiichiro Oda'],
  ...overrides,
});

const queries = (title: string, series?: string) =>
  bridgeQueries({
    title,
    authors: [],
    ...(series != null ? { series: { name: series } } : {}),
  });

describe('pickBridgeMatch', () => {
  test('matches the one entry whose title and staff agree, and reads its volume number', () => {
    expect(pickBridgeMatch(nisemonogatariPart1, [nisemonogatari])).toEqual({
      anilistId: 143703,
      volume: 1,
    });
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
    expect(
      pickBridgeMatch(
        {
          title: 'Mushoku Tensei: Jobless Reincarnation (Light Novel), Vol. 4',
          authors: ['Rifujin na Magonote'],
        },
        [mushokuManga, mushokuNovel],
      ),
    ).toEqual({ anilistId: 85470, volume: 4 });
    expect(
      pickBridgeMatch(
        {
          title: 'Mushoku Tensei: Jobless Reincarnation (Manga), Vol. 4',
          authors: ['Rifujin na Magonote'],
        },
        [mushokuNovel, mushokuManga],
      ),
    ).toEqual({ anilistId: 85564, volume: 4 });
    const jojo = {
      id: 3006,
      format: 'MANGA',
      volumes: 16,
      titles: ['JoJo’s Bizarre Adventure Part 3: Stardust Crusaders'],
      staff: ['Hirohiko Araki'],
    };
    expect(
      pickBridgeMatch(
        {
          title: 'JoJo’s Bizarre Adventure Part 3: Stardust Crusaders, Vol. 1',
          authors: ['Hirohiko Araki'],
        },
        [jojo],
      ),
    ).toEqual({ anilistId: 3006, volume: 1 });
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

  test('a missing staff or title match, a tie, or an unknown series name is no match', () => {
    expect(
      pickBridgeMatch({ title: 'One Piece, Vol. 1', authors: ['Someone Else'] }, [onePiece]),
    ).toBeNull();
    expect(
      pickBridgeMatch({ title: 'One Piece Party, Vol. 1', authors: ['Eiichiro Oda'] }, [onePiece]),
    ).toBeNull();
    expect(
      pickBridgeMatch(
        {
          title: 'Mushoku Tensei: Jobless Reincarnation, Vol. 4',
          authors: ['Rifujin na Magonote'],
        },
        [mushokuManga, mushokuNovel],
      ),
    ).toBeNull();
    expect(
      pickBridgeMatch(
        { title: 'Romance Dawn, Vol. 1', authors: ['Eiichiro Oda'], series: { name: 'Wanted' } },
        [candidate({})],
      ),
    ).toBeNull();
  });

  test('a volume number it cannot trust becomes null instead of a wrong volume', () => {
    const unnumbered = { anilistId: 86367, volume: null };
    expect(
      pickBridgeMatch(
        {
          title: 'Sword Art Online Progressive, Vol. 1',
          authors: ['Reki Kawahara'],
          series: { name: 'Sword Art Online' },
        },
        [swordArtOnline],
      ),
    ).toEqual(unnumbered);
    expect(
      pickBridgeMatch(
        {
          title: 'Sword Art Online Progressive, Vol. 1',
          authors: ['Reki Kawahara'],
          series: { name: 'Sword Art Online (Light Novel)' },
        },
        [swordArtOnline],
      ),
    ).toEqual(unnumbered);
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
    for (const part of [0, 3]) {
      expect(
        pickBridgeMatch(
          { title: `NISEMONOGATARI, Part ${part} (Light Novel)`, authors: ['NISIOISIN'] },
          [nisemonogatari],
        ),
      ).toEqual({ anilistId: 143703, volume: null });
    }
    const tagged = { title: 'One Piece (Manga)', authors: ['Eiichiro Oda'] };
    expect(pickBridgeMatch(tagged, [candidate({ volumes: 1 })])).toEqual({
      anilistId: 1,
      volume: 1,
    });
    expect(pickBridgeMatch(tagged, [candidate({ volumes: 3 })])).toEqual({
      anilistId: 1,
      volume: null,
    });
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

describe('bridgeQueries', () => {
  test('searches the names a volume marker or format tag sets apart, plus a new series name', () => {
    expect(bridgeQueries(nisemonogatariPart1)).toEqual(['NISEMONOGATARI', 'Monogatari']);
    expect(queries('One Piece, Vol. 1: Romance Dawn')).toEqual(['One Piece']);
    expect(queries('Battle Royale (Novel)')).toEqual(['Battle Royale']);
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
    expect(queries('Title : Sub, Vol. 1')).toEqual(['Title : Sub', 'Title']);
    expect(queries(': Fake Tale, Part 2')).toEqual([': Fake Tale']);
    expect(queries('NISEMONOGATARI, Part 1', 'Monogatari ')).toEqual([
      'NISEMONOGATARI',
      'Monogatari',
    ]);
    expect(queries('One Piece, Vol. 1', 'ONE PIECE')).toEqual(['One Piece']);
    expect(queries('One Piece, Vol. 1', '(Manga)')).toEqual(['One Piece']);
  });

  test('a title with no volume marker or format tag searches nothing', () => {
    expect(queries('Piranesi')).toEqual([]);
    expect(queries('JoJo’s Bizarre Adventure Part 3: Stardust Crusaders')).toEqual([]);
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
  test('a Hardcover volume carries its AniList entry, which drops out; anything else stays apart', () => {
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
    expect(showBridgedOnce([book], [entry])).toEqual([
      { ...book, bridgedAniList: { id: 143703, title: 'Nisemonogatari' } },
    ]);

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
      readingCredits: { people: ['Eiichiro Oda'] },
    });
    expect(
      showBridgedOnce([{ ...book, lastUpdated: '2025-01-02' }, entry], [entry])[0].lastUpdated,
    ).toBe('2026-01-01');
    expect(
      showBridgedOnce([{ ...book, lastUpdated: '2026-06-01' }, entry], [entry])[0].lastUpdated,
    ).toBe('2026-06-01');
  });
});

describe('bridgeBooks', () => {
  test('bridges credited books by volume, format tag or series name, and skips uncredited ones', () => {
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
    const volume = book('One Piece, Vol. 1');
    const tagged = book('One Piece (Manga)');
    const progressive = book('Romance Dawn, Vol. 1', {
      readingCredits: { people: ['Eiichiro Oda'], series: 'One Piece' },
    });
    expect([...bridgeBooks([volume, tagged, progressive], [entry])]).toEqual([
      [volume.id, { id: 30013, title: 'One Piece' }],
      [tagged.id, { id: 30013, title: 'One Piece' }],
      [progressive.id, { id: 30013, title: 'One Piece' }],
    ]);

    const uncredited = card({ id: 'hardcover-1', title: 'One Piece, Vol. 1', type: 'BOOK' });
    const manga = { ...entry, id: 'anilist-1', title: 'One Piece, Vol. 1' };
    expect(bridgeBooks([uncredited, manga], [entry]).size).toBe(0);
    const entries = [
      { ...entry, type: 'BOOK' as const },
      { ...entry, externalIds: {} },
      { ...entry, readingCredits: undefined },
    ];
    expect(bridgeBooks([volume], entries).size).toBe(0);
  });
});
