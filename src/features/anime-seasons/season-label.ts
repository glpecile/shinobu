import { canonicalEpisodes, type Alignment } from '@/lib/providers/mapping/alignment';

export function canonicalSeasonTitle(alignment: Alignment | undefined): string | null {
  const episodes = [...canonicalEpisodes(alignment ?? []).values()];
  const seasons = new Set(episodes.map((episode) => episode.season));
  if (seasons.size !== 1) return null;
  const [season] = [...seasons];
  return `Season ${season}`;
}
