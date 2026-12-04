const boards = ['a', 'tv', 'co'] as const;
const subreddits = ['anime', 'movies', 'television'] as const;

export type DiscussionBoard = (typeof boards)[number];
export type DiscussionSubreddit = (typeof subreddits)[number];

const fourchanPrefix = '/api/fourchan/';
const redditPrefix = '/api/reddit/';
const catalogPath = (board: DiscussionBoard) => `${fourchanPrefix}${board}/catalog.json`;
const searchPath = (subreddit: DiscussionSubreddit) => `${redditPrefix}${subreddit}/search.rss`;
const catalogPaths = new Map(boards.map((board) => [catalogPath(board), board]));
const searchPaths = new Map(subreddits.map((subreddit) => [searchPath(subreddit), subreddit]));

export const fourchanCatalog = {
  prefix: fourchanPrefix,
  method: 'GET',
  path: catalogPath,
  input(url: URL) {
    return url.search === '' ? catalogPaths.get(url.pathname) : undefined;
  },
} as const;

export const redditSearch = {
  prefix: redditPrefix,
  method: 'GET',
  path: (subreddit: DiscussionSubreddit, term: string) =>
    `${searchPath(subreddit)}?q=${encodeURIComponent(term)}`,
  isFeed: (feed: string) => feed.includes('<feed'),
  input(url: URL) {
    const subreddit = searchPaths.get(url.pathname);
    const term = url.searchParams.get('q');
    if (
      subreddit == null ||
      url.searchParams.size !== 1 ||
      term == null ||
      term.trim() === '' ||
      term.length > 200
    ) {
      return undefined;
    }
    return { subreddit, term };
  },
} as const;
