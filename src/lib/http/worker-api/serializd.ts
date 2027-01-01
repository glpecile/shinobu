// These are Serializd's wire paths. Native calls them at the upstream origin
// and the Worker checks the same operations before relaying web requests.
type Path = `/${string}`;

type Method = 'GET' | 'POST';

export type SerializdRequest<M extends Method = Method> = {
  path: Path;
  method: M;
};

type Route = {
  method: SerializdRequest['method'];
  matches: (path: string) => boolean;
  query: readonly string[];
};

function read<Args extends unknown[]>(
  path: (...args: Args) => Path,
  pattern: string,
  query: readonly string[] = [],
) {
  const exact = new RegExp(`^${pattern}$`);
  return {
    method: 'GET',
    matches: (candidate: string) => exact.test(candidate),
    query,
    request: (...args: Args): SerializdRequest<'GET'> => ({ method: 'GET', path: path(...args) }),
  } as const;
}

function write(path: Path) {
  return {
    method: 'POST',
    matches: (candidate: string) => candidate === path,
    query: [],
    request: (): SerializdRequest<'POST'> => ({ method: 'POST', path }),
  } as const;
}

const USER = String.raw`(?:[A-Za-z0-9_.~-]|%(?!2[Ff]|5[Cc]|2[Ee])[0-9A-Fa-f]{2})+`;
const ID = '[1-9][0-9]{0,14}';
const showLists = [
  'watchedpage_v2',
  'watchlistpage_v2',
  'currently_watching_page',
  'paused_shows_page',
  'dropped_shows_page',
] as const;

export type SerializdShowList = (typeof showLists)[number];

export const serializdRoutes = {
  login: write('/login'),
  validateToken: write('/validateauthtoken'),
  addReview: write('/show/reviews/add'),
  updateReview: write('/show/reviews/update'),
  review: read((id: number) => `/review/${id}`, `/review/${ID}`),
  reviewTags: read((id: number) => `/review/${id}/tags`, `/review/${ID}/tags`),
  addEpisodeLog: write('/episode_log/add'),
  updateWatchlist: write('/watchlist_v2'),
  removeWatchlist: write('/watchlist/remove_v2'),
  addWatching: write('/currently_watching'),
  removeWatching: write('/currently_watching/remove'),
  addPaused: write('/paused_shows'),
  removePaused: write('/paused_shows/remove'),
  addDropped: write('/dropped_shows'),
  removeDropped: write('/dropped_shows/remove'),
  addListItem: write('/list/add_item'),
  editList: write('/list/edit'),
  createList: write('/list/create'),
  deleteList: write('/list/delete'),
  likeList: write('/list/likes/add'),
  unlikeList: write('/list/likes/remove'),
  list: read((id: string) => `/list/${id}`, `/list/${ID}`),
  // The likes and comments half of serializd.com's list page.
  listSocial: read(
    (id: string) => `/mobile/page/list_part_2/${id}`,
    `/mobile/page/list_part_2/${ID}`,
  ),
  upcomingEpisodes: read(() => '/search/upcoming_episodes_v3', '/search/upcoming_episodes_v3'),
  show: read((id: number) => `/show/${id}`, `/show/${ID}`),
  // The details half of serializd.com's show page, and the only read with the show's average.
  showPage: read(
    (id: number) => `/mobile/page/show_v2_part_1/${id}`,
    `/mobile/page/show_v2_part_1/${ID}`,
  ),
  // Season zero is specials.
  season: read(
    (id: number, season: number) => `/show/${id}/season/${season}`,
    `/show/${ID}/season/(?:0|${ID})`,
  ),
  diary: read(
    (username: string, page: number) => `/user/${encodeURIComponent(username)}/diary?page=${page}`,
    `/user/${USER}/diary`,
    ['page'],
  ),
  userTags: read(
    (username: string) => `/user/${encodeURIComponent(username)}/tags`,
    `/user/${USER}/tags`,
  ),
  userLists: read(
    (username: string, kind: 'created' | 'liked', page: number) => {
      const list =
        kind === 'liked' ? 'liked_lists?sort_by=liked_on_desc' : 'lists?sort_by=date_created_desc';
      return `/user/${encodeURIComponent(username)}/${list}&page=${page}`;
    },
    `/user/${USER}/(?:lists|liked_lists)`,
    ['sort_by', 'page'],
  ),
  userShows: read(
    (username: string, list: SerializdShowList, page: number) =>
      `/user/${encodeURIComponent(username)}/${list}/${page}?sort_by=date_added_desc`,
    `/user/${USER}/(?:${showLists.join('|')})/${ID}`,
    ['sort_by'],
  ),
};

const routes = Object.values(serializdRoutes);

export function matchSerializdRoute(path: string): Route | undefined {
  return routes.find((route) => route.matches(path));
}
