import { useSyncExternalStore } from 'react';
import { createMMKV, type MMKV } from 'react-native-mmkv';

import { PROVIDERS } from '@/lib/providers/registry';
import { logReadProvesAbsence } from '@/lib/providers/routing';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { providerSessionEpoch } from '@/state/session/tokens';
import {
  earliestSend,
  type FirstSend,
  type LogMediaVariables,
  type ProviderWriteOutcome,
} from '@/lib/core/log/fan-out';

/** An uncertain leg can replay only after a fresh read proves the write missed. */
export type PendingLeg =
  | { state: 'unsent' | 'uncertain'; epoch: number }
  | { state: 'failed'; message: string; sent: boolean };

type WaitingLeg = Extract<PendingLeg, { epoch: number }>;

export interface PendingLog {
  id: string;
  /** Epoch ms when queued or last retried. */
  queuedAt: number;
  /** Absent before the first send, and on a record saved before this field. */
  firstSend?: FirstSend;
  variables: Omit<LogMediaVariables, 'providers' | 'retryOf' | 'rewatch' | 'replay'> & {
    watchedAt: string;
  };
  legs: Partial<Record<ProviderId, PendingLeg>>;
}

export const MAX_PENDING_LOGS = 50;
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;

const KEY = 'records';
const EMPTY: readonly PendingLog[] = [];
const listeners = new Set<() => void>();
let storage: MMKV | null = null;
let snapshot: readonly PendingLog[] | null = null;

/** Never on the server: MMKV is `localStorage` on web. */
function store(): MMKV | null {
  if (typeof window === 'undefined') return null;
  if (storage == null) {
    storage = createMMKV({ id: 'pending-logs' });
    if (process.env.EXPO_OS === 'web') {
      window.addEventListener('storage', (event) => {
        if (event.key == null || event.key.startsWith('pending-logs')) save(read());
      });
    }
  }
  return storage;
}

function read(): PendingLog[] {
  try {
    const parsed: unknown = JSON.parse(store()?.getString(KEY) ?? '[]');
    return Array.isArray(parsed)
      ? (parsed.filter(
          (record) =>
            typeof record?.legs === 'object' &&
            record.legs != null &&
            Object.values(record.legs).every((leg) => typeof leg === 'object' && leg != null),
        ) as PendingLog[])
      : [];
  } catch {
    return [];
  }
}

function save(records: PendingLog[]): void {
  const kept = records.filter((record) => Object.keys(record.legs).length > 0);
  const raw = JSON.stringify(kept);
  if (raw !== (store()?.getString(KEY) ?? '[]')) {
    if (kept.length === 0) store()?.remove(KEY);
    else store()?.set(KEY, raw);
  }
  if (snapshot == null || JSON.stringify(snapshot) !== raw) {
    snapshot = kept;
    for (const listener of listeners) listener();
  }
}

export function pendingLogs(): readonly PendingLog[] {
  snapshot ??= read();
  return snapshot;
}

export function subscribePendingLogs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePendingLogs(): readonly PendingLog[] {
  return useSyncExternalStore(subscribePendingLogs, pendingLogs, () => EMPTY);
}

function update(id: string, change: (record: PendingLog) => PendingLog): void {
  save(read().map((record) => (record.id === id ? change(record) : record)));
}

function legEntries(record: PendingLog): [ProviderId, PendingLeg][] {
  return Object.entries(record.legs) as [ProviderId, PendingLeg][];
}

const episodesOf = (v: LogMediaVariables) =>
  JSON.stringify([
    v.episode,
    v.episodes,
    v.entryEpisodes,
    v.entryEpisodeSource ?? Provider.AniList,
  ]);

const mayHaveLanded = (leg: PendingLeg) =>
  leg.state === 'uncertain' || (leg.state === 'failed' && leg.sent);

function sameWatch(a: PendingLog['variables'], b: LogMediaVariables): boolean {
  return a.item.id === b.item.id && episodesOf(a) === episodesOf(b);
}

/**
 * Returns the removed providers whose writes may have landed, and when those were first sent.
 * Never rewatch those.
 */
export function takePendingLegs(
  variables: LogMediaVariables,
  providers: readonly ProviderId[],
): { maybeLanded: ProviderId[]; firstSend?: FirstSend } {
  const records = read();
  const { changed, ...taken } = takeFrom(records, variables, providers);
  if (changed) save(records);
  return taken;
}

function takeFrom(
  records: PendingLog[],
  variables: LogMediaVariables,
  providers: readonly ProviderId[],
): { maybeLanded: ProviderId[]; firstSend?: FirstSend; changed: boolean } {
  const maybeLanded: ProviderId[] = [];
  let firstSend: FirstSend | undefined;
  let unknownSend = false;
  let changed = false;
  for (const record of records) {
    if (!sameWatch(record.variables, variables)) continue;
    for (const [provider, leg] of legEntries(record)) {
      if (!providers.includes(provider)) continue;
      if (mayHaveLanded(leg)) {
        maybeLanded.push(provider);
        firstSend = earliestSend(firstSend, record.firstSend);
        unknownSend ||= record.firstSend == null;
      }
      delete record.legs[provider];
      changed = true;
    }
  }
  return { maybeLanded, firstSend: unknownSend ? undefined : firstSend, changed };
}

export function queuePendingLog(
  variables: LogMediaVariables,
  providers: readonly ProviderId[],
  state: WaitingLeg['state'],
  now = Date.now(),
  firstSend?: FirstSend,
): boolean {
  const all = read();
  const taken = takeFrom(all, variables, providers);
  const { retryOf } = variables;
  const retried = providers.filter((provider) => retryOf?.unanswered?.includes(provider) === true);
  const maybeLanded = [...taken.maybeLanded, ...retried];
  const sendUnknown =
    (taken.maybeLanded.length > 0 && taken.firstSend == null) ||
    (retried.length > 0 && retryOf?.firstSend == null);
  const records = all.filter((record) => Object.keys(record.legs).length > 0);
  if (records.length >= MAX_PENDING_LOGS) return false;
  const {
    providers: _providers,
    retryOf: _retryOf,
    rewatch: _rewatch,
    replay: _replay,
    ...intent
  } = variables;
  records.push({
    id: `${now}-${Math.random().toString(36).slice(2)}`,
    queuedAt: now,
    firstSend: sendUnknown
      ? undefined
      : earliestSend(firstSend, earliestSend(taken.firstSend, retryOf?.firstSend)),
    // Capture the original watch time. An unset timestamp would become the replay time.
    variables: {
      ...intent,
      ...(intent.item.type === 'ANIME' && intent.entryEpisodes?.length
        ? { entryEpisodeSource: intent.entryEpisodeSource ?? Provider.AniList }
        : {}),
      watchedAt: variables.watchedAt ?? new Date(now).toISOString(),
    },
    legs: Object.fromEntries(
      providers.map((provider): [ProviderId, PendingLeg] => [
        provider,
        {
          state: maybeLanded.includes(provider) ? 'uncertain' : state,
          epoch: providerSessionEpoch(provider) ?? 0,
        },
      ]),
    ),
  });
  save(records);
  return true;
}

export function checkLegs(
  record: PendingLog,
  now: number,
  epochOf: (provider: ProviderId) => number | null,
  usable: readonly ProviderId[],
): PendingLog {
  const legs = Object.fromEntries(
    legEntries(record).map(([provider, leg]): [ProviderId, PendingLeg] => {
      if (leg.state === 'failed') return [provider, leg];
      const { label } = PROVIDERS[provider];
      const message =
        now - record.queuedAt > MAX_AGE_MS
          ? leg.state === 'uncertain'
            ? 'It waited more than 7 days for a connection. It may have been sent.'
            : 'It waited more than 7 days for a connection, so it was not sent.'
          : epochOf(provider) !== leg.epoch
            ? `${label} was disconnected or connected again after this log was saved.`
            : !usable.includes(provider)
              ? `${label} must be connected again before it can log.`
              : null;
      return [
        provider,
        message == null ? leg : { state: 'failed', message, sent: leg.state === 'uncertain' },
      ];
    }),
  );
  return { ...record, legs };
}

export function sendablePendingLog(
  id: string,
  usable: readonly ProviderId[],
): { record: PendingLog; unsent: ProviderId[]; uncertain: ProviderId[] } | null {
  update(id, (record) => checkLegs(record, Date.now(), providerSessionEpoch, usable));
  const record = pendingLogs().find((candidate) => candidate.id === id);
  if (record == null) return null;
  const waiting = (state: WaitingLeg['state']) =>
    legEntries(record).flatMap(([provider, leg]) => (leg.state === state ? [provider] : []));
  const unsent = waiting('unsent');
  const uncertain = waiting('uncertain');
  return unsent.length + uncertain.length === 0 ? null : { record, unsent, uncertain };
}

/**
 * Persist uncertainty before sending so a crash forces a check on the next replay. Returns the
 * legs to send: one that was discarded, taken or stopped since the plan is absent.
 */
export function beginReplay(
  id: string,
  providers: readonly ProviderId[],
  now = Date.now(),
): Partial<Record<ProviderId, WaitingLeg>> {
  const prior: Partial<Record<ProviderId, WaitingLeg>> = {};
  update(id, (record) => {
    const legs = { ...record.legs };
    for (const provider of providers) {
      const leg = legs[provider];
      if (leg == null || leg.state === 'failed') continue;
      prior[provider] = leg;
      legs[provider] = { ...leg, state: 'uncertain' };
    }
    if (Object.keys(prior).length === 0) return { ...record, legs };
    // A leg that may have landed with no first send was sent at a time nobody recorded.
    const firstSend =
      record.firstSend == null && Object.values(record.legs).some(mayHaveLanded)
        ? undefined
        : earliestSend(record.firstSend, {
            at: now,
            backdate: Date.parse(record.variables.watchedAt),
          });
    return { ...record, legs, firstSend };
  });
  return prior;
}

export function settleLeg(
  provider: ProviderId,
  prior: WaitingLeg,
  outcome: ProviderWriteOutcome | undefined,
): PendingLeg | undefined {
  if (outcome == null) {
    return {
      state: 'failed',
      message: `${PROVIDERS[provider].label} has no match for this log.`,
      sent: prior.state === 'uncertain',
    };
  }
  switch (outcome.status) {
    case 'ok':
      return undefined;
    case 'queued':
      return prior;
    case 'skipped':
      return outcome.reason == null
        ? undefined
        : { state: 'failed', message: outcome.reason, sent: prior.state === 'uncertain' };
    case 'error':
      if (outcome.transient === 'rate-limit') return prior;
      if (outcome.transient === 'network' && logReadProvesAbsence(provider))
        return { ...prior, state: 'uncertain' };
      return {
        state: 'failed',
        message: outcome.message,
        sent: outcome.transient === 'network' || prior.state === 'uncertain',
      };
  }
}

export function settleReplay(
  id: string,
  prior: Partial<Record<ProviderId, WaitingLeg>>,
  outcomes: readonly ProviderWriteOutcome[],
): void {
  const records = read();
  update(id, (record) => {
    const legs = { ...record.legs };
    const savedLater = (provider: ProviderId, last: number) =>
      records.some(
        ({ id: other, variables, legs: waiting }) =>
          other !== id &&
          variables.item.id === record.variables.item.id &&
          variables.entryEpisodes?.includes(last) === true &&
          waiting[provider] != null,
      );
    for (const [provider, leg] of Object.entries(prior) as [ProviderId, WaitingLeg][]) {
      if (legs[provider] == null) continue;
      const outcome = outcomes.find((candidate) => candidate.provider === provider);
      const covered =
        outcome?.status === 'skipped' &&
        outcome.unfinished != null &&
        savedLater(provider, Math.max(...outcome.unfinished.anilist));
      const next = covered ? undefined : settleLeg(provider, leg, outcome);
      if (next == null) delete legs[provider];
      else legs[provider] = next;
    }
    return { ...record, legs };
  });
}

export function retryPendingLog(id: string): void {
  update(id, (record) => ({
    ...record,
    queuedAt: Date.now(),
    legs: Object.fromEntries(
      legEntries(record).map(([provider, leg]): [ProviderId, PendingLeg] => [
        provider,
        leg.state === 'failed'
          ? { state: leg.sent ? 'uncertain' : 'unsent', epoch: providerSessionEpoch(provider) ?? 0 }
          : leg,
      ]),
    ),
  }));
}

export function discardPendingLog(id: string): void {
  save(read().filter((record) => record.id !== id));
}

export function pendingOutcomes(record: PendingLog): ProviderWriteOutcome[] {
  return legEntries(record).map(([provider, leg]) =>
    leg.state === 'failed'
      ? { provider, status: 'error', message: leg.message }
      : { provider, status: 'queued' },
  );
}
