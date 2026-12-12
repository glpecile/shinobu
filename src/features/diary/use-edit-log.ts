import { useMutation, useQueryClient } from '@tanstack/react-query';
import * as Effect from 'effect/Effect';

import { runProviderWrites, type ProviderWriteReport } from '@/lib/core/log/fan-out';
import { queueSimklDateEdit } from '@/lib/core/log/adapters';
import { invalidateAfterLog } from '@/features/log-media/use-log-media';
import { appDeps } from '@/state/env';
import { setAniListCompletedAt } from '@/lib/providers/anilist/writes';
import { editHardcoverJournalDate } from '@/lib/providers/hardcover/writes';
import { editLetterboxdLog } from '@/lib/providers/letterboxd/writes';
import { editSerializdLog } from '@/lib/providers/serializd/writes';
import { editTraktPlay } from '@/lib/providers/trakt/writes';
import { ProviderDecodeError } from '@/lib/providers/errors';
import {
  Provider,
  type ProviderId,
  type ProviderWriteResult,
  type WriteAdapter,
} from '@/lib/providers/types';
import { setDiaryDate } from '@/state/prefs/diary-dates';
import { anilistDeps } from '@/state/queries/anilist';
import { hardcoverDeps } from '@/state/queries/hardcover';
import { DIARY_QUERY_ROOT } from '@/state/queries/diary-pages';
import { letterboxdDeps, letterboxdQueryKeys } from '@/state/queries/letterboxd';
import { serializdDeps } from '@/state/queries/serializd';
import { simklQueryKeys } from '@/state/queries/simkl';
import { traktDeps } from '@/state/queries/trakt';

import {
  isDeviceOnly,
  nativeLogId,
  noonInstant,
  providerEdit,
  remoteProviders,
  simklEpisode,
  type LogEditVariables,
  type ProviderLogEdit,
} from './edit-log';

const OK: ProviderWriteResult = { status: 'ok' };

function missingId(provider: ProviderId): never {
  throw new ProviderDecodeError({ provider, detail: 'This log has no id to edit' });
}

const EDITORS: Partial<
  Record<ProviderId, (edit: ProviderLogEdit) => Promise<ProviderWriteResult>>
> = {
  [Provider.Trakt]: async ({ log, watchedAt }) => {
    if (watchedAt == null) return OK;
    const historyId = nativeLogId(log) ?? missingId(Provider.Trakt);
    const number = log.episodes?.[0];
    return Effect.runPromise(
      editTraktPlay(traktDeps(), {
        historyId,
        item: log.item,
        watchedAt,
        ...(log.season != null && number != null
          ? { episode: { season: log.season, number } }
          : {}),
      }),
    );
  },
  [Provider.Simkl]: async ({ log, watchedAt }) => {
    if (watchedAt == null) return OK;
    const episode = simklEpisode(log);
    return queueSimklDateEdit(appDeps, {
      item: log.item,
      watchedAt,
      ...(episode != null ? { episode } : {}),
    });
  },
  [Provider.AniList]: async ({ log, watchedAt, day }) => {
    if (watchedAt == null) return OK;
    if (!isDeviceOnly(log)) {
      const mediaId = log.item.externalIds.anilist ?? missingId(Provider.AniList);
      await Effect.runPromise(setAniListCompletedAt(anilistDeps(), mediaId, day));
    }
    setDiaryDate(log.id, watchedAt);
    return OK;
  },
  [Provider.Hardcover]: async ({ log, watchedAt, day }) => {
    if (watchedAt == null) return OK;
    const journalId = nativeLogId(log) ?? missingId(Provider.Hardcover);
    return Effect.runPromise(
      editHardcoverJournalDate(hardcoverDeps(), journalId, noonInstant(day, new Date())),
    );
  },
  [Provider.Serializd]: async (edit) => {
    const reviewId = nativeLogId(edit.log) ?? missingId(Provider.Serializd);
    return Effect.runPromise(editSerializdLog(serializdDeps(), { ...edit, reviewId }));
  },
  [Provider.Letterboxd]: async (edit) => {
    const viewingId = nativeLogId(edit.log) ?? missingId(Provider.Letterboxd);
    await Effect.runPromise(editLetterboxdLog(letterboxdDeps(), { ...edit, viewingId }));
    return OK;
  },
};

function editAdapters(): Partial<Record<ProviderId, WriteAdapter<LogEditVariables>>> {
  return Object.fromEntries(
    Object.entries(EDITORS).map(([provider, editor]) => [
      provider,
      (variables: LogEditVariables) => {
        const edit = providerEdit(variables, provider as ProviderId);
        if (edit == null) return Promise.resolve(OK);
        return editor(edit);
      },
    ]),
  );
}

/** Edits never wait in the offline queue. */
export function useEditLog() {
  const queryClient = useQueryClient();
  return useMutation<
    ProviderWriteReport,
    Error,
    LogEditVariables & { providers: readonly ProviderId[] }
  >({
    networkMode: 'always',
    mutationFn: ({ providers, ...variables }) =>
      runProviderWrites(editAdapters(), providers, variables),
    onSettled: (report, _error, variables) => {
      const remote = remoteProviders(variables.entry, variables.providers);
      if (remote.length === 0) return;
      const written = report?.succeeded.filter((provider) => remote.includes(provider)) ?? [];
      if (written.length > 0) void invalidateAfterLog(queryClient, variables.entry.item, written);
      const inputs = [
        ...(remote.includes(Provider.Simkl) ? [simklQueryKeys.allItemsRoot()] : []),
        ...(remote.includes(Provider.Letterboxd) ? [letterboxdQueryKeys.diaryRoot()] : []),
      ];
      void Promise.all(
        [...inputs, DIARY_QUERY_ROOT].map((queryKey) =>
          queryClient.cancelQueries({ queryKey }, { silent: true }),
        ),
      )
        .then(() =>
          Promise.all(
            inputs.map((queryKey) =>
              queryClient.invalidateQueries({ queryKey, refetchType: 'none' }),
            ),
          ),
        )
        .then(() => queryClient.invalidateQueries({ queryKey: DIARY_QUERY_ROOT }));
    },
  });
}
