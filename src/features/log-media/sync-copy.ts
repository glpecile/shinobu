import { episodeCode } from '@/features/episode-details/episode-label';
import { PROVIDERS } from '@/lib/providers/registry';
import type { LogGap } from '@/state/queries/log-gaps';

export const targetsOf = (gaps: readonly LogGap[]) => [
  ...new Set(gaps.flatMap((gap) => gap.missing)),
];

/** `S2E4`, `S2E4–E6`, or `12 episodes`. Null on a film. */
export function gapSpan(gaps: readonly LogGap[]): string | null {
  const episodes = gaps.flatMap(({ episode }) => episode ?? []);
  const [first] = episodes;
  if (first == null) return null;
  if (episodes.length === 1) return episodeCode(first.season, first.number);
  const run = episodes.every(
    ({ season, number }, index) => season === first.season && number === first.number + index,
  );
  return run
    ? `${episodeCode(first.season, first.number)}–E${first.number + episodes.length - 1}`
    : `${episodes.length} episodes`;
}

/** `Not on Simkl`, or `S2E4–E6 not on Simkl, Trakt`. */
export function missingLine(gaps: readonly LogGap[]): string {
  const providers = targetsOf(gaps);
  const on = `on ${providers.map((id) => PROVIDERS[id].label).join(' or ')}`;
  const span = gapSpan(gaps);
  if (span == null) return `Not ${on}`;
  const same = gaps.every((gap) => gap.missing.length === providers.length);
  return same ? `${span} not ${on}` : `Episodes missing ${on.replace(' or ', ' and ')}`;
}
