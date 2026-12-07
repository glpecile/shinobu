import { searchFuzzy } from '@/lib/providers/fuzzy-search';
import type { TmdbDeps } from './deps';
import { searchMovie, searchTitles } from './reads';

export const searchTitlesFuzzy = (deps: TmdbDeps, params: { query: string }) =>
  searchFuzzy(
    params.query,
    (query) => searchTitles(deps, { query }),
    // ponytail: movies only, shows share titles far less; add /search/tv if one goes missing.
    (query, year) => searchMovie(deps, { query, year }),
  );
