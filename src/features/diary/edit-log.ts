import { Provider, type ProviderId } from '@/lib/providers/types';
import { parseLocalInstant } from '@/lib/time/has-aired';
import type { MergedDiaryEntry, NormalizedDiaryEntry } from '@/types/media';

export type EditField = 'date' | 'like' | 'tags';

const EDITABLE: Partial<Record<ProviderId, readonly EditField[]>> = {
  [Provider.Letterboxd]: ['date', 'like', 'tags'],
  [Provider.Serializd]: ['date', 'like', 'tags'],
  [Provider.Simkl]: ['date'],
  [Provider.Trakt]: ['date'],
  [Provider.AniList]: ['date'],
  [Provider.Hardcover]: ['date'],
};

/** Tags to add to and remove from each provider's own current tags. */
export interface TagChanges {
  add: string[];
  remove: string[];
}

/** The changes from the tags the sheet showed to the tags it holds now, or undefined for none. */
export function tagChanges(shown: readonly string[], next: readonly string[]): TagChanges | undefined {
  const add = next.filter((tag) => !shown.includes(tag));
  const remove = shown.filter((tag) => !next.includes(tag));
  return add.length > 0 || remove.length > 0 ? { add, remove } : undefined;
}

/** The tags field text, with every tag committed for the tag picker. */
export function tagsField(tags: readonly string[]): string {
  return tags.map((tag) => `${tag}, `).join('');
}

/** What the sheet sends. `liked` and `tags` are absent when the user left them as they were. */
export interface LogEditVariables {
  entry: MergedDiaryEntry;
  /** The local calendar day `YYYY-MM-DD` the log moves to. */
  day: string;
  /** When the sheet opened: a moved time later than this becomes this, on every retry. */
  now: Date;
  liked?: boolean;
  tags?: TagChanges;
}

/** Each adapter gets its own provider's log. */
export interface ProviderLogEdit {
  log: NormalizedDiaryEntry;
  /** The log's new instant, or null when its day does not change. */
  watchedAt: string | null;
  day: string;
  liked?: boolean;
  tags?: TagChanges;
}

export function logOf(
  entry: MergedDiaryEntry,
  provider: ProviderId,
): NormalizedDiaryEntry | undefined {
  return entry.logs.find((log) => log.provider === provider);
}

function canEdit(log: NormalizedDiaryEntry): boolean {
  if (log.provider === Provider.Serializd) return /^serializd-\d+$/.test(log.id);
  return EDITABLE[log.provider] != null;
}

/** The providers that hold this log and can edit it. */
export function editTargets(entry: MergedDiaryEntry): ProviderId[] {
  return entry.providers.filter((provider) => {
    const log = logOf(entry, provider);
    return log != null && canEdit(log);
  });
}

export function editFields(selected: readonly ProviderId[]): Set<EditField> {
  return new Set(selected.flatMap((provider) => EDITABLE[provider] ?? []));
}

/** An AniList episode, chapter or rewatch log: Shinobu keeps its date on the device. */
export function isDeviceOnly(log: NormalizedDiaryEntry): boolean {
  return log.provider === Provider.AniList && (log.item.isFilm !== true || log.rewatch === true);
}

/** Whether one of `selected` has this log liked. */
export function likedOn(entry: MergedDiaryEntry, selected: readonly ProviderId[]): boolean {
  return selected.some((provider) => logOf(entry, provider)?.liked === true);
}

/** The providers whose edit changes provider data, not only a date on this device. */
export function remoteProviders(
  entry: MergedDiaryEntry,
  providers: readonly ProviderId[],
): ProviderId[] {
  const anilistLog = logOf(entry, Provider.AniList);
  return providers.filter(
    (provider) =>
      !(provider === Provider.AniList && anilistLog != null && isDeviceOnly(anilistLog)),
  );
}

export function localDay(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function logDate(log: Pick<NormalizedDiaryEntry, 'watchedAt'>): Date {
  return parseLocalInstant(log.watchedAt) ?? new Date();
}

/** The log moved to `day` at its own local time of day. A time later than `now` becomes `now`. */
export function movedInstant(
  log: Pick<NormalizedDiaryEntry, 'watchedAt'>,
  day: string,
  now: Date,
): string | null {
  const from = logDate(log);
  if (localDay(from) === day) return null;
  const [year, month, date] = day.split('-').map(Number);
  const at = new Date(from);
  at.setFullYear(year, month - 1, date);
  at.setMilliseconds(0);
  return (at > now ? now : at).toISOString();
}

/** Local noon on `day`, or `now` when noon is still to come. */
export function noonInstant(day: string, now: Date): string {
  const [year, month, date] = day.split('-').map(Number);
  const noon = new Date(year, month - 1, date, 12);
  return (noon > now ? now : noon).toISOString();
}

export function providerEdit(
  variables: LogEditVariables,
  provider: ProviderId,
): ProviderLogEdit | null {
  const log = logOf(variables.entry, provider);
  if (log == null) return null;
  const fields = EDITABLE[provider] ?? [];
  const liked =
    fields.includes('like') && variables.liked != null && variables.liked !== (log.liked === true)
      ? variables.liked
      : undefined;
  return {
    log,
    watchedAt: movedInstant(log, variables.day, variables.now),
    day: variables.day,
    ...(liked != null ? { liked } : {}),
    ...(fields.includes('tags') && variables.tags != null ? { tags: variables.tags } : {}),
  };
}

export function hasChange(edit: ProviderLogEdit): boolean {
  return edit.watchedAt != null || edit.liked != null || edit.tags != null;
}

/** `{season, number}` of a Simkl episode log, from its id `…-s{season}e{number}`. */
export function simklEpisode(log: NormalizedDiaryEntry): { season: number; number: number } | null {
  const match = /-s(\d+)e(\d+)$/.exec(log.id);
  return match == null ? null : { season: Number(match[1]), number: Number(match[2]) };
}

/** The number after the provider prefix: Trakt's history id, Serializd's review id, Hardcover's journal id. */
export function nativeLogId(log: NormalizedDiaryEntry): number | null {
  const match = /-(\d+)$/.exec(log.id);
  return match == null ? null : Number(match[1]);
}
