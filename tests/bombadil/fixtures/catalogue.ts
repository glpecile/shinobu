import type { Fixture } from './types.ts';

const DAY_MS = 86_400_000;
const ADJECTIVES = ['Silent', 'Winter', 'Iron', 'Paper', 'Last', 'Hidden', 'Golden', 'Broken'];
const NOUNS = ['Garden', 'River', 'Crown', 'Echo', 'Glass', 'Ember', 'Tide', 'Hollow'];
const SHORT = ['the', 'fox', 'and', 'owl', 'of', 'old', 'bay', 'sea', 'ash', 'fog', 'day', 'ink'];
const FIRST = ['Mira', 'Jonas', 'Aiko', 'Tomas', 'Lena', 'Ravi', 'Noor', 'Elias'];
const LAST = ['Okafor', 'Lindqvist', 'Tanaka', 'Moreau', 'Silva', 'Novak', 'Haddad', 'Brandt'];
const MIDDLE = ['de la', 'van', 'Marie', 'Lee', 'ibn', 'Rose'];
const SENTENCE = [...ADJECTIVES, ...NOUNS, ...SHORT].map((word) => word.toLowerCase());
const JOBS = [
  ['Directing', 'Director'],
  ['Writing', 'Screenplay'],
  ['Production', 'Producer'],
  ['Editing', 'Editor'],
  ['Sound', 'Composer'],
  ['Camera', 'Camera Lead'],
  ['Art', 'Art Direction'],
  ['Production', 'Executive Producer'],
] as const;

const pad = (value: number) => String(value).padStart(2, '0');
const range = <T>(length: number, make: (index: number) => T) =>
  Array.from({ length }, (_, i) => make(i));
const cap = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

function day(n: number): string {
  return `${2005 + (n % 18)}-${pad(1 + ((n * 5) % 12))}-${pad(1 + ((n * 7) % 28))}`;
}

function titleOf(n: number, long = false): string {
  if (long) {
    let title = '';
    for (let i = 0; title.length < 78; i++)
      title += `${title ? ' ' : ''}${cap(SHORT[(n + i * 5) % SHORT.length])}`;
    return title;
  }
  const noun = n % 2 === 0 ? 'Harbor' : NOUNS[(n * 3) % NOUNS.length];
  return `${ADJECTIVES[n % ADJECTIVES.length]} ${noun}`;
}

function nameOf(n: number): string {
  const middle = n % 3 === 0 ? [MIDDLE[n % MIDDLE.length]] : [];
  const parts = [FIRST[n % FIRST.length], ...middle, LAST[(n * 3) % LAST.length]];
  return n % 4 === 0 ? [...parts, 'Jr'].join(' ') : parts.join(' ');
}

function overviewOf(n: number): string {
  const words = range(60, (i) => SENTENCE[(n + i * 7) % SENTENCE.length]);
  return `${cap(words.join(' '))}.`;
}

const genreNames = (n: number) =>
  range(3, (i) => ['Drama', 'Comedy', 'Mystery', 'Action', 'Fantasy'][(n + i) % 5]);

function tmdbEntry(id: number, kind: 'movie' | 'tv', long = false, mediaType?: string) {
  const title = titleOf(id, long);
  return {
    id,
    ...(mediaType ? { media_type: mediaType } : {}),
    ...(kind === 'movie'
      ? { title, original_title: title, release_date: day(id) }
      : { name: title, original_name: title, first_air_date: day(id) }),
    overview: overviewOf(id),
    poster_path: null,
    backdrop_path: null,
    vote_average: 5 + (id % 5) + 0.5,
    vote_count: 100 + id,
  };
}

const tmdbPerson = (id: number, k: number) => ({
  id: id * 100 + k,
  name: nameOf(id + k),
  profile_path: null,
  order: k,
});
const character = (n: number) => `${FIRST[n % FIRST.length]} ${cap(NOUNS[n % NOUNS.length])}`;
const companies = (id: number) =>
  range(3, (k) => ({ id: id * 10 + k, name: `${titleOf(id + k)} Studio`, logo_path: null }));

function credits(id: number, kind: 'movie' | 'tv') {
  const cast = range(12, (k) =>
    kind === 'movie'
      ? { ...tmdbPerson(id, k), character: character(id + k) }
      : { ...tmdbPerson(id, k), roles: [{ character: character(id + k) }] },
  );
  const crew = JOBS.map(([department, job], k) =>
    kind === 'movie'
      ? { ...tmdbPerson(id, 50 + k), department, job }
      : { ...tmdbPerson(id, 50 + k), department, jobs: [{ job }] },
  );
  return { cast, crew };
}

const episodes = (id: number, season: number, count = 8) =>
  range(count, (i) => ({
    episode_number: i + 1,
    name: titleOf(id + season * 10 + i, i === 1),
    overview: overviewOf(id + i),
    air_date: day(id + season * 10 + i),
    runtime: 45,
  }));

function tmdbMovie(id: number) {
  return {
    ...tmdbEntry(id, 'movie', id % 5 === 1),
    imdb_id: `tt${1_000_000 + id}`,
    runtime: 100 + (id % 50),
    genres: genreNames(id).map((name, k) => ({ id: k, name })),
    production_companies: companies(id),
    credits: credits(id, 'movie'),
    release_dates: {
      results: [
        {
          iso_3166_1: 'US',
          release_dates: [{ type: 3, release_date: `${day(id)}T00:00:00.000Z` }],
        },
      ],
    },
  };
}

function tmdbShow(id: number) {
  const seasons = range(4, (number) => ({ season_number: number, episode_count: 8 }));
  return {
    ...tmdbEntry(id, 'tv', id % 5 === 1),
    status: 'Ended',
    origin_country: ['US'],
    episode_run_time: [45],
    number_of_episodes: 32,
    genres: genreNames(id).map((name, k) => ({ id: k, name })),
    production_companies: companies(id),
    created_by: [tmdbPerson(id, 90)],
    external_ids: { imdb_id: `tt${2_000_000 + id}` },
    aggregate_credits: credits(id, 'tv'),
    seasons,
    ...Object.fromEntries(
      seasons.map(({ season_number }) => [
        `season/${season_number}`,
        { episodes: episodes(id, season_number) },
      ]),
    ),
  };
}

function tmdbEpisode(id: number, season: number, number: number) {
  const { cast, crew } = credits(id, 'movie');
  return {
    ...episodes(id, season, number).at(-1),
    still_path: null,
    vote_average: 7.5,
    vote_count: 40,
    credits: { cast: cast.slice(0, 6), guest_stars: cast.slice(6), crew },
  };
}

function tmdbFilmography(id: number) {
  const cast = range(25, (i) => {
    const kind = i % 2 === 0 ? 'movie' : 'tv';
    return {
      ...tmdbEntry(id * 1000 + i, kind, i === 1, kind),
      character: character(id + i),
      credit_id: `credit-${id}-${i}`,
      ...(kind === 'tv' ? { episode_count: 3 + i } : {}),
    };
  });
  const crew = range(5, (i) => ({
    ...tmdbEntry(id * 1000 + 500 + i, 'movie', false, 'movie'),
    department: 'Directing',
    job: 'Director',
    credit_id: `crew-${id}-${i}`,
  }));
  return { cast, crew };
}

const discover = (kind: 'movie' | 'tv', company: number) => ({
  results: range(20, (i) =>
    tmdbEntry(company * 1000 + (kind === 'movie' ? 0 : 500) + i, kind, i === 1),
  ),
});

function tmdbSearch(kind: string) {
  const results = range(12, (i) => {
    const media = kind === 'multi' ? (i % 2 === 0 ? 'movie' : 'tv') : kind;
    return tmdbEntry(
      700 + i,
      media === 'tv' ? 'tv' : 'movie',
      i === 1,
      kind === 'multi' ? media : undefined,
    );
  });
  if (kind === 'person')
    return { results: range(8, (i) => ({ id: 800 + i, name: nameOf(i + 2), profile_path: null })) };
  if (kind === 'company')
    return {
      results: range(8, (i) => ({ id: 900 + i, name: `${titleOf(i)} Studio`, logo_path: null })),
    };
  return { results };
}

function tmdb(path: string, params: URLSearchParams): unknown {
  const [kind, rawId, sub, season, , episode] = path.replace(/^\/3\//, '').split('/');
  const id = Number(rawId) || 1;
  switch (kind) {
    case 'movie':
      return tmdbMovie(id);
    case 'tv':
      return sub === 'season' ? tmdbEpisode(id, Number(season), Number(episode)) : tmdbShow(id);
    case 'person':
      return sub === 'combined_credits'
        ? tmdbFilmography(id)
        : {
            id,
            name: nameOf(id),
            biography: overviewOf(id),
            birthday: '1980-04-12',
            place_of_birth: 'Harbor City',
            known_for_department: 'Acting',
            profile_path: null,
          };
    case 'company':
      return { id, name: `${titleOf(id)} Studio`, logo_path: null, headquarters: 'Harbor City' };
    case 'discover':
      return discover(rawId === 'tv' ? 'tv' : 'movie', Number(params.get('with_companies')) || 1);
    case 'search':
      return tmdbSearch(rawId);
    case 'find':
      return { tv_results: [{ id: 1396 }], person_results: [{ id: 17419 }], movie_results: [] };
    case 'credit':
      return { media: { episodes: episodes(id, 1).map((e) => ({ ...e, season_number: 1 })) } };
    case 'authentication':
      return { success: true };
    default:
      return undefined;
  }
}

const anilistPerson = (id: number) => ({
  id,
  name: { full: nameOf(id), native: nameOf(id) },
  image: { large: null, medium: null },
});

function anilistMedia(id: number, long = false) {
  const title = titleOf(id, long);
  return {
    id,
    idMal: id + 1000,
    type: 'ANIME',
    format: id % 6 === 5 ? 'MOVIE' : 'TV',
    title: { english: title, romaji: title, native: title },
    synonyms: [titleOf(id + 1)],
    description: overviewOf(id).replace('. ', '.<br>'),
    coverImage: { extraLarge: null, large: null },
    bannerImage: null,
    seasonYear: 2020 + (id % 6),
    startDate: { year: 2020 + (id % 6), month: 1 + (id % 12), day: 1 + (id % 28) },
    endDate: { year: 2020 + (id % 6), month: 1 + (id % 12), day: 1 + (id % 28) },
    duration: 24,
    averageScore: 60 + (id % 35),
    episodes: 12,
    chapters: null,
    volumes: null,
    genres: genreNames(id),
    status: 'FINISHED',
  };
}

function anilistFull(id: number) {
  const airing = range(12, (i) => ({
    node: { episode: i + 1, airingAt: 1_700_000_000 + i * 7 * 86_400 },
  }));
  return {
    ...anilistMedia(id),
    tags: range(5, (i) => ({ name: cap(NOUNS[(id + i) % NOUNS.length]), isMediaSpoiler: false })),
    relations: {
      edges: range(5, (i) => ({
        relationType: ['SEQUEL', 'PREQUEL', 'SIDE_STORY', 'OTHER', 'SPIN_OFF'][i],
        node: anilistMedia(id + 10 + i, i === 1),
      })),
    },
    recommendations: {
      nodes: range(8, (i) => ({ mediaRecommendation: anilistMedia(id + 30 + i, i === 1) })),
    },
    characters: {
      edges: range(15, (i) => ({
        role: i < 4 ? 'MAIN' : 'SUPPORTING',
        node: { id: id * 100 + i, name: { full: nameOf(id + i + 5) }, image: { large: null } },
        voiceActors: [anilistPerson(id * 100 + 50 + i)],
      })),
    },
    staff: {
      edges: JOBS.map(([, job], i) => ({ role: job, node: anilistPerson(id * 100 + 80 + i) })),
      nodes: range(4, (i) => anilistPerson(id * 100 + 80 + i)),
    },
    studios: { nodes: range(3, (i) => ({ id: id * 10 + i, name: `${titleOf(id + i)} Studio` })) },
    airingSchedule: { pageInfo: { hasNextPage: false }, edges: airing },
    streamingEpisodes: range(12, (i) => ({
      title: `Episode ${i + 1} - ${titleOf(id + i, i === 1)}`,
      thumbnail: '',
    })),
  };
}

function anilistStaff(id: number) {
  const media = (i: number) => anilistMedia(id * 100 + i, i === 1);
  return {
    ...anilistPerson(id),
    description: overviewOf(id),
    dateOfBirth: { year: 1985, month: 3, day: 9 },
    dateOfDeath: null,
    homeTown: 'Harbor City',
    primaryOccupations: ['Voice Actor'],
    characterMedia: {
      edges: range(20, (i) => ({
        characters: [{ name: { full: character(id + i) } }],
        node: media(i),
      })),
    },
    staffMedia: {
      edges: range(10, (i) => ({ staffRole: JOBS[i % JOBS.length][1], node: media(30 + i) })),
    },
  };
}

function anilist(body: string): unknown {
  let request: { query?: string; variables?: Record<string, unknown> };
  try {
    request = JSON.parse(body);
  } catch {
    return undefined;
  }
  const query = request.query ?? '';
  if (/MediaListCollection|activities|Viewer\b/.test(query)) return undefined;
  const id = Number(request.variables?.id ?? request.variables?.mediaId) || 1;
  return {
    data: {
      Page: {
        pageInfo: { hasNextPage: true },
        media: range(30, (i) => ({
          ...anilistMedia(200 + i, i === 1),
          nextAiringEpisode: { episode: 4, airingAt: 1_700_000_000 + i * 3600 },
        })),
        staff: range(8, (i) => anilistPerson(300 + i)),
        studios: range(8, (i) => ({ id: 400 + i, name: `${titleOf(i)} Studio` })),
      },
      Media: anilistFull(id),
      Staff: anilistStaff(id),
    },
  };
}

const simklIds = (id: number) => ({
  simkl: id,
  simkl_id: id,
  slug: `title-${id}`,
  tmdb: 1000 + id,
  imdb: `tt${3_000_000 + id}`,
  mal: 2000 + id,
  anilist: 3000 + id,
});

function simklTrending(kind: string) {
  return range(20, (i) => ({
    title: titleOf(500 + i, i === 1),
    poster: null,
    fanart: null,
    overview: overviewOf(i),
    release_date: `${pad(1 + (i % 12))}/${pad(1 + (i % 28))}/20${10 + (i % 15)}`,
    genres: genreNames(i),
    total_episodes: kind === 'movies' ? null : 12,
    anime_type: kind === 'anime' ? 'tv' : null,
    ratings: { simkl: { rating: 6 + (i % 4), votes: 500 + i } },
    ids: simklIds(500 + i),
  }));
}

function simklCalendar(kind: string) {
  const entries = range(8, (i) => ({
    simkl_id: 600 + i,
    date: new Date(Date.now() + (i % 7) * DAY_MS + 3_600_000).toISOString(),
    finale_type: null,
    ...(kind === 'movie_release'
      ? {}
      : {
          episode: { season: kind === 'anime' ? undefined : 1, episode: 1 + i, title: titleOf(i) },
        }),
  }));
  const metadata = Object.fromEntries(
    entries.map(({ simkl_id }, i) => [
      String(simkl_id),
      {
        title: titleOf(600 + i, i === 1),
        poster: null,
        fanart: null,
        ids: simklIds(simkl_id),
        anime_type: kind === 'anime' ? 'tv' : null,
        total_episodes: 12,
      },
    ]),
  );
  return { calendar: entries, metadata };
}

function simklApi(url: URL): unknown {
  const [kind, rawId] = url.pathname.split('/').filter(Boolean);
  const id = Number(rawId) || 1;
  switch (kind) {
    case 'search': {
      const type = url.searchParams.get('type');
      const anime = url.searchParams.has('mal') || url.searchParams.has('anilist');
      const simkl = Number(url.searchParams.get('simkl')) || 1;
      return [
        {
          type: anime ? 'anime' : type === 'movie' ? 'movie' : 'tv',
          title: titleOf(simkl),
          year: 2020,
          total_episodes: 12,
          ids: { simkl, slug: `title-${simkl}` },
        },
      ];
    }
    case 'movies':
    case 'tv':
    case 'anime':
      return { title: titleOf(id), year: 2020, overview: overviewOf(id), ids: simklIds(id) };
    case 'ratings':
      return {
        simkl: { rating: 7.8, votes: 1200 },
        IMDB: { rating: 7.6, votes: 90_000 },
        MAL: { rating: 8.1, votes: 40_000, rank: 120 },
      };
    default:
      return undefined;
  }
}

function aniZip() {
  const table = Object.fromEntries(
    range(12, (i) => [
      String(i + 1),
      { seasonNumber: 1, episodeNumber: i + 1, absoluteEpisodeNumber: i + 1, airDate: day(i) },
    ]),
  );
  return {
    mappings: {
      anilist_id: 1,
      thetvdb_id: 1396,
      themoviedb_id: '1396',
      imdb_id: 'tt0903747',
      mal_id: 1001,
      type: 'TV',
    },
    episodes: table,
  };
}

export const catalogue: Fixture = ({ url, method, body }) => {
  const { hostname, pathname } = url;
  if (hostname === 'api.themoviedb.org' && pathname.startsWith('/3'))
    return tmdb(pathname, url.searchParams);
  if (hostname === 'graphql.anilist.co') return anilist(body);
  if (hostname === 'data.simkl.in') {
    if (pathname.startsWith('/discover/trending/')) return simklTrending(pathname.split('/')[3]);
    if (pathname.startsWith('/calendar/v2/'))
      return simklCalendar(pathname.split('/').pop()?.replace('.json', '') ?? 'tv');
    return undefined;
  }
  if (hostname === 'api.simkl.com' && method === 'GET') return simklApi(url);
  if (hostname === 'api.ani.zip') return aniZip();
  if (hostname.endsWith('wikidata.org')) return { results: { bindings: [] } };
  if (pathname.startsWith('/api/reddit/'))
    return '<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"></feed>';
  if (pathname.startsWith('/api/fourchan/')) return [];
  return undefined;
};
