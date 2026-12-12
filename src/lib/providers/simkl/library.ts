import { firstRow, indexLibrary, rowsWith, type LibraryIndex } from '@/lib/media-progress';
import type { NormalizedMediaItem } from '@/types/media';

import { simklEpisodeState } from './episode-state';
import type { SimklLibrary, SimklLibraryEntry } from './normalize';

/**
 * The snapshot split into the buckets `findLibraryEntry` searches, each indexed
 * once. TMDB numbers movies and TV in **separate id spaces**, so a movie and a
 * show can legitimately share an id; the buckets keep them apart.
 */
interface SimklLibraryIndex {
  films: LibraryIndex<SimklLibraryEntry>;
  shows: LibraryIndex<SimklLibraryEntry>;
  animeShows: LibraryIndex<SimklLibraryEntry>;
}

const entryItem = (entry: SimklLibraryEntry) => entry.item;

// One index per snapshot: every single-item `select` on a details screen reads the same one.
// Never mutate a cached snapshot in place: the index would go stale. A refetch or
// `setQueryData` must give a new object.
const indexes = new WeakMap<SimklLibrary, SimklLibraryIndex>();

function indexSimklLibrary(library: SimklLibrary): SimklLibraryIndex {
  const known = indexes.get(library);
  if (known != null) return known;
  // Anime is in both lists: Simkl files anime films under its anime catalog,
  // not `movies[]` (the same asymmetry `routing.ts` encodes for writes).
  const animeShows = library.anime.filter((entry) => entry.item.isFilm !== true);
  const index = {
    films: indexLibrary(
      [...library.movies, ...library.anime.filter((entry) => entry.item.isFilm === true)],
      entryItem,
    ),
    shows: indexLibrary([...library.shows, ...animeShows], entryItem),
    animeShows: indexLibrary(animeShows, entryItem),
  };
  indexes.set(library, index);
  return index;
}

export function findLibraryEntry(
  library: SimklLibrary,
  item: NormalizedMediaItem,
): SimklLibraryEntry | null {
  return findIndexedEntry(indexSimklLibrary(library), item);
}

function findIndexedEntry(
  index: SimklLibraryIndex,
  item: NormalizedMediaItem,
): SimklLibraryEntry | null {
  const filmLike = item.type === 'MOVIE' || (item.type === 'ANIME' && item.isFilm === true);
  const bucket = filmLike ? index.films : index.shows;
  // Every season of an anime shares the show's TMDB id. Only a Simkl id
  // identifies the same cour; otherwise a sibling's progress leaks through.
  const byTmdb = !(item.type === 'ANIME' && !filmLike);
  return (
    // oxlint-disable-next-line shinobu/no-provider-literals -- externalIds keys, not provider ids.
    firstRow(bucket, item, ['simkl']) ??
    // oxlint-disable-next-line shinobu/no-provider-literals -- externalIds keys, not provider ids.
    (item.type === 'ANIME' ? firstRow(bucket, item, ['anilist', 'mal']) : undefined) ??
    (byTmdb ? firstRow(bucket, item, ['tmdb']) : undefined) ??
    null
  );
}

/** TV layouts span cours; ANIME items still resolve only their exact entry. */
export function libraryEpisodeEntries(library: SimklLibrary, item: NormalizedMediaItem) {
  const index = indexSimklLibrary(library);
  const exact = findIndexedEntry(index, item);
  const tmdbId = item.externalIds.tmdb;
  const anime =
    item.type === 'TV' && tmdbId != null
      ? [...rowsWith(index.animeShows, 'tmdb', tmdbId)].map((row) => index.animeShows.rows[row])
      : [];
  return [...(exact == null || anime.includes(exact) ? [] : [exact]), ...anime];
}

export function findLibraryEpisodeState(library: SimklLibrary, item: NormalizedMediaItem) {
  const entries = libraryEpisodeEntries(library, item);
  return entries.length === 0 ? null : simklEpisodeState(entries);
}

/** Count both cours on a TV page, without counting a parallel TV entry twice. */
export function findLibraryProgress(
  library: SimklLibrary,
  item: NormalizedMediaItem,
): number | null {
  const entries = libraryEpisodeEntries(library, item);
  if (entries.length === 0) return null;
  const animeProgress = entries
    .filter((entry) => entry.item.type === 'ANIME')
    .reduce((count, entry) => count + entry.item.currentProgress, 0);
  const tvProgress = entries
    .filter((entry) => entry.item.type !== 'ANIME')
    .reduce((count, entry) => Math.max(count, entry.item.currentProgress), 0);
  return Math.max(animeProgress, tvProgress);
}
