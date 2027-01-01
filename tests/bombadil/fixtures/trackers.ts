import type { Fixture, FixtureRequest } from './types.ts';

const IMAGE = '/favicon.ico';
const WORDS = [
  'red',
  'moon',
  'star',
  'lake',
  'fox',
  'iron',
  'glass',
  'wind',
  'ash',
  'gold',
  'tide',
  'bear',
  'salt',
  'ember',
  'vale',
  'crow',
];
const DAY = 864e5;

const cap = (word: string) => word[0].toUpperCase() + word.slice(1);
const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const secondsAgo = (days: number) => Math.floor((Date.now() - days * DAY) / 1000);
const day = (days: number) => ago(days).slice(0, 10);

function title(i: number): string {
  if (i === 1)
    return range(15)
      .map((k) => cap(WORDS[(i + k * 3) % 16]))
      .join(' ');
  return [i, i * 5 + 3, i * 7 + 1].map((k) => cap(WORDS[((k % 16) + 16) % 16])).join(' ');
}

const kebab = (text: string) => text.toLowerCase().replaceAll(' ', '-');
const read = (request: FixtureRequest) => {
  try {
    return JSON.parse(request.body) as { query?: string; variables?: Record<string, any> };
  } catch {
    return {};
  }
};

const simklShow = (id: number, i: number) => ({
  title: title(i),
  poster: '',
  year: 2000 + (i % 24),
  ids: { simkl: id, tmdb: id + 50000 },
});

function simklLibrary() {
  const shows = [
    ...range(8).map((i) => ({
      status: 'watching',
      show: simklShow(100 + i, i),
      watched_episodes_count: 3,
      total_episodes_count: 10,
      last_watched_at: ago(i),
      added_to_watchlist_at: ago(40),
      next_to_watch: 'S01E04',
      next_to_watch_info: {
        title: i === 1 ? title(1) : 'Chapter Four',
        season: 1,
        episode: 4,
        date: ago(i + 2),
      },
      seasons: [
        { number: 1, episodes: [1, 2, 3].map((n) => ({ number: n, watched_at: ago(i + 1) })) },
      ],
    })),
    ...range(15).map((i) => ({
      status: 'plantowatch',
      show: simklShow(200 + i, i),
      added_to_watchlist_at: ago(i),
    })),
  ];
  const movies = [
    ...range(40).map((i) => ({
      status: 'completed',
      last_watched_at: ago(i / 2),
      movie: simklShow(1000 + i, i),
    })),
    ...range(20).map((i) => ({
      status: 'plantowatch',
      added_to_watchlist_at: ago(i),
      movie: simklShow(1100 + i, i),
    })),
  ];
  const anime = range(5).map((i) => ({
    status: 'plantowatch',
    anime_type: 'tv',
    show: simklShow(2000 + i, i),
    added_to_watchlist_at: ago(i),
  }));
  return { shows, movies, anime };
}

const simkl: Fixture = ({ url }) => {
  const { pathname } = url;
  if (pathname.startsWith('/sync/all-items')) {
    const segments = pathname.split('/').slice(3);
    const status = segments.find((s) =>
      ['watching', 'plantowatch', 'completed', 'hold', 'dropped'].includes(s),
    );
    const library = simklLibrary();
    if (status == null) return library;
    return Object.fromEntries(
      Object.entries(library).map(([bucket, rows]) => [
        bucket,
        rows.filter((row) => row.status === status),
      ]),
    );
  }
  if (pathname === '/sync/activities') return { all: ago(0) };
  if (pathname === '/users/settings') return { user: { name: 'fixture' }, account: { id: 1 } };
  return undefined;
};

const anilistMedia = (id: number, i: number, type: 'ANIME' | 'MANGA') => ({
  id,
  idMal: id + 90000,
  type,
  format: type === 'ANIME' ? 'TV' : 'MANGA',
  title: { english: title(i), romaji: title(i + 2), native: title(i + 4) },
  coverImage: { extraLarge: IMAGE, large: IMAGE },
  seasonYear: 2010 + i,
  startDate: { year: 2010 + i },
  duration: 24,
  averageScore: 70 + (i % 20),
  episodes: type === 'ANIME' ? 12 : null,
  chapters: type === 'MANGA' ? 80 : null,
  volumes: type === 'MANGA' ? 9 : null,
  synonyms: [],
  nextAiringEpisode: type === 'ANIME' ? { episode: 5, airingAt: secondsAgo(-2) } : null,
  airingSchedule: { nodes: [] },
  relations: { edges: [] },
  staff: { nodes: [{ name: { full: 'Sam Hart', native: null, alternative: [] } }] },
});

const STATUSES = ['CURRENT', 'PLANNING', 'COMPLETED'];
const anilistEntries = (type: 'ANIME' | 'MANGA', statuses: string[]) => {
  const base = type === 'ANIME' ? 100 : 500;
  const entries = range(18).map((i) => ({
    id: base + i,
    status: STATUSES[i % 3],
    progress: i % 3 === 0 ? 4 : 0,
    repeat: 0,
    updatedAt: secondsAgo(i),
    media: anilistMedia(base + i, i, type),
  }));
  return entries.filter((entry) => statuses.includes(entry.status));
};
const collection = (type: 'ANIME' | 'MANGA', statuses = STATUSES) => ({
  lists: [{ entries: anilistEntries(type, statuses) }],
});

const anilist: Fixture = (request) => {
  const query = read(request).query ?? '';
  if (/\bViewer\s*\{/.test(query)) {
    return { data: { Viewer: { id: 1, name: 'fixture', avatar: { medium: IMAGE } } } };
  }
  if (/anime:\s*MediaListCollection/.test(query)) {
    return { data: { anime: collection('ANIME'), manga: collection('MANGA') } };
  }
  const list =
    /MediaListCollection\([^)]*type:\s*(ANIME|MANGA)(?:,\s*status_in:\s*\[([^\]]*)\])?/.exec(query);
  if (list != null) {
    const statuses = list[2]?.split(',').map((s) => s.trim()) ?? STATUSES;
    return { data: { MediaListCollection: collection(list[1] as 'ANIME' | 'MANGA', statuses) } };
  }
  if (/\bactivities\(/.test(query)) {
    const activities = range(10).map((i) => ({
      id: 800 + i,
      status: 'watched episode',
      progress: String(i + 1),
      createdAt: secondsAgo(i),
      media: anilistMedia(100 + i, i, 'ANIME'),
    }));
    return { data: { Page: { pageInfo: { hasNextPage: false }, activities } } };
  }
  return undefined;
};

const lbPoster = (k: number, text = title(k)) =>
  `<div data-component-class="LazyPoster" data-item-name="${text} (${2000 + k})" ` +
  `data-item-slug="${kebab(text)}-${k}"></div>`;

const lbSummary = (i: number) =>
  `<article class="list-summary">${range(5)
    .map((k) => lbPoster(i * 5 + k))
    .join('')}` +
  `<h2 class="name"><a href="/fixture/list/list-${i}/">${title(i)}</a></h2>` +
  `<span class="value">${1200 + i}&nbsp;films</span></article>`;

const lbItem = (k: number) =>
  `<item><guid>diary-${k}</guid><link>https://letterboxd.com/fixture/film/${kebab(title(k))}-${k}/</link>` +
  `<letterboxd:filmTitle>${title(k)}</letterboxd:filmTitle><letterboxd:filmYear>${2000 + k}</letterboxd:filmYear>` +
  `<letterboxd:watchedDate>${day(k)}</letterboxd:watchedDate><letterboxd:rewatch>No</letterboxd:rewatch>` +
  `<letterboxd:memberLike>${k % 2 ? 'Yes' : 'No'}</letterboxd:memberLike>` +
  `<description><![CDATA[<p><img src="${IMAGE}"/></p>]]></description></item>`;

const letterboxd: Fixture = ({ url }) => {
  const path = url.pathname.replace(/^\/api\/letterboxd/, '');
  if (/\/lists\//.test(path)) {
    return `<div class="list-summary-list">${range(8).map(lbSummary).join('')}</div>`;
  }
  if (/\/list\/[^/]+\//.test(path)) {
    const films = range(40)
      .map((k) => lbPoster(k))
      .join('');
    return `<h1 class="title-1 prettify">${title(1)}</h1><ul class="poster-list -grid">${films}</ul>`;
  }
  if (/\/watchlist\//.test(path))
    return `<ul>${range(20)
      .map((k) => lbPoster(k + 50))
      .join('')}</ul>`;
  if (/\/rss\//.test(path))
    return `<rss><channel>${range(10).map(lbItem).join('')}</channel></rss>`;
  return undefined;
};

const sItem = (k: number) => ({
  showId: 3000 + k,
  showName: title(k),
  bannerImage: null,
  seasonId: 6000 + k,
  season: { seasonNumber: 1, name: 'Season 1', posterPath: null },
  episode: null,
});

const sList = (id: number, items: number, preview = items) => ({
  listId: id,
  listName: title(id - 700),
  owner: { username: 'fixture' },
  numberOfItems: items,
  listItems: range(preview).map(sItem),
});

const serializd: Fixture = ({ url }) => {
  const path = url.pathname.replace(/^\/api\/serializd/, '');
  if (path === '/validateauthtoken') return { isValid: true, username: 'fixture' };
  if (/^\/user\/[^/]+\/(?:lists|liked_lists)$/.test(path)) {
    return { lists: range(5).map((i) => sList(700 + i, 20, 5)), totalPages: 1 };
  }
  const list = /^\/list\/(\d+)$/.exec(path);
  if (list != null) return sList(Number(list[1]), 20);
  if (/^\/mobile\/page\/list_part_2\/\d+$/.test(path)) return { doesUserHaveLike: false };
  if (/^\/user\/[^/]+\/diary$/.test(path)) {
    const reviews = range(12).map((i) => ({
      reviewId: i + 1,
      showId: 3000 + i,
      seasonId: 6000 + i,
      seasonName: 'Season 1',
      episodeNumber: i + 1,
      dateAdded: ago(i),
      backdate: ago(i),
      like: i % 2 === 0,
      showName: title(i),
      posterPath: null,
    }));
    return { reviews, totalPages: 1 };
  }
  if (/^\/mobile\/page\/show_v2_part_1\/\d+$/.test(path)) {
    return { averageRating: 8.4, ratings: [{ rating: 8, ratingCount: 12345 }] };
  }
  if (/^\/user\/[^/]+\/tags$/.test(path)) return { tags: [{ name: 'couch', count: 4 }] };
  if (path === '/search/upcoming_episodes_v3') {
    const items = range(3).map((i) => ({
      showId: 3000 + i,
      showName: title(i),
      seasonNumber: 2,
      episodeNumber: i + 1,
      episodeName: i === 1 ? title(1) : 'The Long Night',
      airDate: day(-(i + 1)),
      bannerImage: null,
      stillPath: null,
      runtime: 48,
      isPremiere: i === 0,
      isFinale: i === 2,
    }));
    return { items };
  }
  if (/^\/user\/[^/]+\/watchlistpage_v2\/\d+$/.test(path)) {
    const items = range(4).map((i) => ({
      showId: 3000 + i,
      showName: title(i),
      seasonIds: [6000 + i],
      dateAdded: ago(i),
      bannerImage: null,
      numSeasons: 1,
    }));
    return { items, totalPages: 1 };
  }
  if (/^\/user\/[^/]+\/[a-z_]+_page(?:_v2)?\/\d+$/.test(path)) return { items: [], totalPages: 0 };
  return undefined;
};

const hcBook = (id: number, i: number) => ({
  id,
  title: title(i),
  description: 'A sweeping novel about plain people. '.repeat(10),
  pages: 320,
  release_year: 2000 + (i % 24),
  rating: 4.2,
  ratings_count: 12345,
  image: { url: IMAGE },
  contributions: [
    { contribution: null, author: { id: 77, name: 'Sam Hart', image: { url: IMAGE } } },
  ],
  featured_book_series: { position: 1, series: { name: title(1) } },
});
const hcBooks = (n: number, from = 0) => range(n).map((i) => hcBook(1000 + from + i, from + i));

const hcList = (i: number) => ({
  id: 500 + i,
  name: title(i),
  slug: `list-${i}`,
  description: 'Books worth reading twice. '.repeat(6),
  books_count: 38,
  likes_count: 12,
  ranked: true,
  privacy_setting_id: 1,
  user_id: 9,
  user: { username: 'fixture' },
  previews: hcBooks(5, i).map((book) => ({ book })),
});

const data = (value: unknown) => ({ data: value });

const hardcover: Fixture = (request) => {
  const { query = '', variables = {} } = read(request);
  const has = (name: string) => query.includes(`query ${name}`);
  if (has('Viewer')) return data({ me: [{ id: 9, username: 'fixture', image: { url: IMAGE } }] });
  if (has('MyLists')) return data({ me: [{ lists: range(7).map(hcList) }] });
  if (has('LikedLists')) {
    return data({ me: [{ followed_lists: [2, 3, 1].map((i) => ({ list: hcList(i) })) }] });
  }
  if (has('Library')) {
    const user_books = hcBooks(12).map((book, i) => ({
      status_id: i < 4 ? 2 : 1,
      created_at: ago(i),
      updated_at: ago(i),
      edition: { pages: 320 },
      book,
      user_book_reads:
        i < 4 ? [{ progress_pages: 120 + i, progress_seconds: null, edition: { pages: 320 } }] : [],
    }));
    return data({ me: [{ user_books }] });
  }
  if (has('ReadingJournal')) {
    const events = ['status_currently_reading', 'progress_updated', 'status_read'];
    const rows =
      variables.offset > 0
        ? []
        : hcBooks(6).map((book, i) => ({
            id: i + 1,
            event: events[i % 3],
            action_at: ago(i),
            journal_date: day(i),
            metadata: {
              progress: 40,
              progress_was: 20,
              progress_pages: 120,
              progress_pages_was: 60,
            },
            book,
          }));
    return data({ reading_journals: rows });
  }
  if (has('SearchBooks')) {
    const hits = hcBooks(15).map((book) => ({ document: { ...book, author_names: ['Sam Hart'] } }));
    return data({ search: { error: null, results: { hits } } });
  }
  if (has('BookLists')) return data({ list_books: range(4).map((i) => ({ list: hcList(i) })) });
  if (has('BookEntry')) {
    const reads = [{ id: 5, finished_at: null, progress_pages: 120, edition: { pages: 320 } }];
    const entry = {
      id: 1,
      status_id: 2,
      edition: { pages: 320 },
      book: { pages: 320 },
      user_book_reads: reads,
    };
    return data({ me: [{ user_books: [entry] }] });
  }
  if (has('BookBySlug')) return data({ books: [{ id: 1001 }] });
  if (has('Books')) {
    const ids: number[] = variables.ids ?? [];
    return data({ books: ids.map((id) => hcBook(id, id % 16)) });
  }
  if (has('Book(')) {
    const id = Number(variables.id ?? 1001);
    const characters = ['Ana Reed', 'Ula Fox', 'Remy of the Salt Lake'].map((name, i) => ({
      only_mentioned: i === 2,
      character: { id: i + 1, name },
    }));
    return data({
      books_by_pk: {
        ...hcBook(id, 1),
        book_characters: characters,
        cached_similar_book_ids: hcBooks(8, 5).map((book) => book.id),
      },
    });
  }
  if (has('List(')) {
    const id = Number(variables.id ?? 501);
    const entries =
      variables.offset > 0
        ? []
        : hcBooks(38).map((book, i) => ({
            id: i + 1,
            position: i + 1,
            book: { ...book, user_books: [{ status_id: (i % 3) + 1 }] },
          }));
    return data({ lists: [{ ...hcList(id - 500), list_books: entries }] });
  }
  if (has('Author')) {
    const author = {
      id: variables.author?.id?._eq ?? 77,
      name: 'Sam Hart',
      slug: 'sam-hart',
      bio: 'A writer from a small town by the sea. '.repeat(20),
      born_date: '1927-03-06',
      death_date: null,
      location: 'Port Vale',
      image: { url: IMAGE },
    };
    const books = hcBooks(20).map((book) => ({ ...book, contributions: [{ contribution: null }] }));
    return data({ authors: [author], books });
  }
  return undefined;
};

export const trackers: Fixture = (request) => {
  const { hostname, pathname } = request.url;
  if (hostname === 'api.simkl.com') return simkl(request);
  if (hostname === 'graphql.anilist.co') return anilist(request);
  if (hostname === 'api.hardcover.app') return hardcover(request);
  if (hostname === 'letterboxd.com' || pathname.startsWith('/api/letterboxd/')) {
    return letterboxd(request);
  }
  if (pathname.startsWith('/api/serializd/')) return serializd(request);
  return undefined;
};
