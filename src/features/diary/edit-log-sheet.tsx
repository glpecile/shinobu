import { useRef, useState } from 'react';
import { Text, View, type TextInputInstance } from 'react-native';

import { Button } from '@/components/button';
import { FieldLabel } from '@/components/field-label';
import { LikeButton } from '@/components/like-button';
import { SectionEnter } from '@/components/section-enter';
import { TextField } from '@/components/text-field';
import { labels } from '@/features/log-media/log-confirm-sheet';
import { parseTags } from '@/features/log-media/parse-tags';
import { TagPicker } from '@/features/log-media/tag-picker';
import { WatchedAtField } from '@/features/log-media/watched-at-field';
import { isReadIntent } from '@/features/watchlist-media/copy';
import { ProviderToggleList } from '@/features/write-sheet/provider-picker';
import { isCleanWriteReport } from '@/features/write-sheet/is-clean-report';
import { WriteSheet } from '@/features/write-sheet/write-sheet';
import { cn } from '@/lib/cn';
import { haptics } from '@/lib/haptics';
import { letterboxdScriptHint } from '@/lib/install-letterboxd-script';
import { useIsOnline } from '@/lib/online/use-is-online';
import {
  useLetterboxdUserscript,
  useLetterboxdUserscriptUntrusted,
} from '@/lib/providers/letterboxd/userscript-bridge';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { localDay } from '@/lib/time/relative-day';
import { toast } from '@/lib/toast';
import { useSerializdReviewTagsQuery } from '@/state/queries/serializd';
import type { MergedDiaryEntry } from '@/types/media';

import {
  editFields,
  editTargets,
  hasChange,
  isDeviceOnly,
  likedOn,
  logDate,
  logOf,
  nativeLogId,
  providerEdit,
  tagChanges,
  tagsField,
  type LogEditVariables,
} from './edit-log';
import { formatEpisodeDetail } from '@/lib/core/diary/merge';
import { useEditLog } from './use-edit-log';

/** The providers that can edit the row's log here; on web, Letterboxd needs the userscript. */
export function useEditTargets(entry: MergedDiaryEntry | null): ProviderId[] {
  const userscriptEdits = useLetterboxdUserscript('edit');
  if (entry == null) return [];
  const scriptMissing = process.env.EXPO_OS === 'web' && !userscriptEdits;
  return editTargets(entry).filter(
    (provider) => !(provider === Provider.Letterboxd && scriptMissing),
  );
}

export function EditLogSheet({
  entry,
  onBack,
  onDone,
  open,
}: {
  entry: MergedDiaryEntry;
  onBack: () => void;
  onDone: () => void;
  open: boolean;
}) {
  const tagsInput = useRef<TextInputInstance>(null);
  const shown = useRef(false);
  function trackShown(node: unknown) {
    shown.current = node != null;
  }
  const untrusted = useLetterboxdUserscriptUntrusted();
  const online = useIsOnline();
  const targets = useEditTargets(entry);
  const [excluded, setExcluded] = useState<ProviderId[]>([]);
  const selected = targets.filter((provider) => !excluded.includes(provider));
  const [openedAt] = useState(() => new Date());
  const [date, setDate] = useState(() => logDate(entry));
  const [liked, setLiked] = useState<boolean | null>(null);
  const [tagEdit, setTagEdit] = useState<{ shown: string[]; text: string } | null>(null);
  const serializdLog = logOf(entry, Provider.Serializd);
  const currentTags = useSerializdReviewTagsQuery(
    serializdLog != null && targets.includes(Provider.Serializd) ? nativeLogId(serializdLog) : null,
  );
  const editLog = useEditLog();
  const pending = editLog.isPending;
  const fields = editFields(selected);
  const tagProviders = selected.filter((provider) => editFields([provider]).has('tags'));
  const likeProviders = selected.filter((provider) => editFields([provider]).has('like'));
  const shownTags = tagsField(
    selected.includes(Provider.Serializd) ? (currentTags.data ?? []) : [],
  );
  const tagsText = tagEdit?.text ?? shownTags;
  const tagsLoading =
    selected.includes(Provider.Serializd) && currentTags.isPending && tagEdit == null;
  const tagsKnown = selected.includes(Provider.Serializd) && currentTags.isSuccess;
  const anilistLog = logOf(entry, Provider.AniList);
  const detail = formatEpisodeDetail({ ...entry, type: entry.item.type });
  const result = editLog.data;
  const reported = editLog.isError || (result != null && !isCleanWriteReport(result));

  const changes =
    fields.has('tags') && tagEdit != null
      ? tagChanges(tagEdit.shown, parseTags(tagEdit.text))
      : undefined;
  const variables: LogEditVariables = {
    entry,
    day: localDay(date > openedAt ? openedAt : date),
    now: openedAt,
    ...(fields.has('like') && liked != null ? { liked } : {}),
    ...(changes != null ? { tags: changes } : {}),
  };
  const changedProviders = selected.filter((provider) => {
    const edit = providerEdit(variables, provider);
    return edit != null && hasChange(edit);
  });
  const changed = changedProviders.length > 0;

  function toggle(provider: ProviderId) {
    if (provider === Provider.Serializd) setTagEdit(null);
    setExcluded((current) =>
      current.includes(provider) ? current.filter((id) => id !== provider) : [...current, provider],
    );
  }

  function editTags(text: string) {
    setTagEdit((current) => ({ shown: current?.shown ?? parseTags(shownTags), text }));
  }

  function save() {
    if (pending || !changed) return;
    haptics.confirm();
    editLog.mutateAsync({ ...variables, providers: changedProviders }).then(
      (report) => {
        if (isCleanWriteReport(report)) {
          toast.success('Log updated', `Saved to ${labels(report.succeeded)}.`);
          if (shown.current) onDone();
        } else if (shown.current) {
          haptics.error();
        } else {
          toast.error(
            `Not saved on ${labels([...report.failed, ...report.skipped])}`,
            report.succeeded.length > 0 ? `Saved to ${labels(report.succeeded)}.` : undefined,
          );
        }
      },
      (error: unknown) => {
        if (shown.current) haptics.error();
        else
          toast.error('Could not save the log', error instanceof Error ? error.message : undefined);
      },
    );
  }

  function retry() {
    if (result != null && result.failed.length > 0) {
      setExcluded(targets.filter((provider) => !result.failed.includes(provider)));
    }
    editLog.reset();
  }

  return (
    <>
      <View ref={open ? trackShown : null} />
      <WriteSheet.Step key={reported ? 'report' : 'form'}>
        <WriteSheet.Header done={reported} onClose={reported ? onDone : onBack}>
          <WriteSheet.Title>Edit log</WriteSheet.Title>
        </WriteSheet.Header>
        {reported ? (
          <>
            <WriteSheet.Report
              item={entry.item}
              result={result}
              succeededLine={(succeeded) => `Saved to ${labels(succeeded)}.`}
              verb="Edit on"
            />
            {editLog.isError && <WriteSheet.Error>Could not save. Try again.</WriteSheet.Error>}
            {(editLog.isError || (result?.failed.length ?? 0) > 0) && (
              <WriteSheet.Actions>
                <Button icon={<Button.Icon name="refresh" />} label="Try again" onPress={retry} />
              </WriteSheet.Actions>
            )}
          </>
        ) : (
          <>
            <WriteSheet.Description>
              {detail === '' ? entry.item.title : `${entry.item.title} · ${detail}`}
            </WriteSheet.Description>
            <View
              className={cn(pending && 'opacity-50')}
              style={{ pointerEvents: pending ? 'none' : 'auto' }}
            >
              <FieldLabel className="mt-5 mb-2">Write to</FieldLabel>
              <ProviderToggleList
                details={
                  anilistLog != null && isDeviceOnly(anilistLog)
                    ? { [Provider.AniList]: 'Date changes only in Shinobu' }
                    : undefined
                }
                onSelectAll={() => setExcluded([])}
                onSelectNone={() => setExcluded(targets)}
                onToggle={toggle}
                selectedProviders={selected}
                targets={targets}
              />
              {logOf(entry, Provider.Letterboxd) != null &&
                !targets.includes(Provider.Letterboxd) && (
                  <Text className="text-muted font-sans text-xs mt-2">
                    {letterboxdScriptHint(untrusted, 'edit Letterboxd logs')}
                  </Text>
                )}
              {fields.has('date') && (
                <WatchedAtField
                  label={isReadIntent(entry.item) ? 'Read on' : 'Watched on'}
                  onChange={(next) => setDate(next ?? openedAt)}
                  value={date}
                >
                  {fields.has('like') && (
                    <LikeButton
                      disabled={pending}
                      label={`Like on ${labels(likeProviders)}`}
                      liked={liked ?? likedOn(entry, likeProviders)}
                      onChange={setLiked}
                    />
                  )}
                </WatchedAtField>
              )}
              {fields.has('tags') && (
                <View
                  className={cn('mt-4', tagsLoading && 'opacity-50')}
                  style={{ pointerEvents: tagsLoading ? 'none' : 'auto' }}
                >
                  <FieldLabel className="mb-2" onPress={() => tagsInput.current?.focus()}>
                    Tags{' '}
                    <Text className="text-muted font-sans text-xs">({labels(tagProviders)})</Text>
                  </FieldLabel>
                  <TextField
                    ref={tagsInput}
                    accessibilityLabel={`Tags (${labels(tagProviders)})`}
                    editable={!pending && !tagsLoading}
                    onChangeText={editTags}
                    placeholder={
                      tagsLoading
                        ? 'Loading tags…'
                        : tagsKnown
                          ? 'tags, comma separated'
                          : 'tags to add, comma separated'
                    }
                    returnKeyType="done"
                    value={tagsText}
                  />
                  <TagPicker onChange={editTags} value={tagsText} />
                </View>
              )}
            </View>
            {!online && (
              <SectionEnter className="mt-2">
                <Text className="text-muted font-sans text-xs">
                  Edits need a connection. Try again when you are online.
                </Text>
              </SectionEnter>
            )}
            <WriteSheet.Actions>
              <Button
                disabled={!changed || !online || editLog.isSuccess}
                icon={<Button.Icon name="checkmark" />}
                label="Save"
                loading={pending}
                loadingLabel="Saving…"
                onPress={save}
              />
            </WriteSheet.Actions>
          </>
        )}
      </WriteSheet.Step>
    </>
  );
}
