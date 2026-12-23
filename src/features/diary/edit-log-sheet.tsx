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
import { useReportStep } from '@/features/write-sheet/picker';
import { WriteSheet } from '@/features/write-sheet/write-sheet';
import type { ProviderWriteReport } from '@/lib/core/log/fan-out';
import { SHINOBU_WEB_DOMAIN } from '@/lib/config';
import { cn } from '@/lib/cn';
import { haptics } from '@/lib/haptics';
import { installLetterboxdScript, letterboxdScriptHint } from '@/lib/install-letterboxd-script';
import { openExternalUrl } from '@/lib/open-external-url';
import { useIsOnline } from '@/lib/online/use-is-online';
import { providerHomeUrl, providerItemUrl } from '@/lib/providers/external-urls';
import {
  useLetterboxdUserscript,
  useLetterboxdUserscriptUntrusted,
} from '@/lib/providers/letterboxd/userscript-bridge';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { routes } from '@/lib/routes';
import { safariDetailsUrl } from '@/lib/safari-handoff';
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

function useEditTargets(entry: MergedDiaryEntry): ProviderId[] {
  const userscriptEdits = useLetterboxdUserscript('edit');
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
  const step = useReportStep<ProviderWriteReport>((report) => {
    toast.success('Log updated', `Saved to ${labels(report.succeeded)}.`);
    if (shown.current) onDone();
  });
  const report = step.state.kind === 'form' ? null : step.state.report;
  const standaloneSafari = safariDetailsUrl(entry.item) != null;
  const letterboxdHint = standaloneSafari
    ? 'Open Shinobu in Safari to edit Letterboxd logs.'
    : letterboxdScriptHint(untrusted, 'edit Letterboxd logs');
  const letterboxdUrl =
    providerItemUrl(Provider.Letterboxd, entry.item) ?? providerHomeUrl(Provider.Letterboxd);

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
    setExcluded((current) =>
      current.includes(provider) ? current.filter((id) => id !== provider) : [...current, provider],
    );
  }

  function editTags(text: string) {
    setTagEdit((current) => ({ shown: current?.shown ?? parseTags(shownTags), text }));
  }

  function submit(providers: readonly ProviderId[]) {
    if (pending || providers.length === 0) return;
    haptics.confirm();
    editLog.mutateAsync({ ...variables, providers }).then(
      (next) => {
        if (isCleanWriteReport(next) || shown.current) {
          step.callbacks.onSuccess(next);
        } else {
          toast.error(
            `Not saved on ${labels([...next.failed, ...next.skipped])}`,
            next.succeeded.length > 0 ? `Saved to ${labels(next.succeeded)}.` : undefined,
          );
        }
      },
      (error: unknown) => {
        if (shown.current) step.callbacks.onError(error, { providers });
        else
          toast.error('Could not save the log', error instanceof Error ? error.message : undefined);
      },
    );
  }

  function save() {
    if (!changed) return;
    submit(changedProviders);
  }

  return (
    <>
      <View ref={open ? trackShown : null} />
      <WriteSheet.Step key={step.reported ? 'report' : 'form'}>
        <WriteSheet.Header done={step.reported} onClose={step.reported ? onDone : onBack}>
          <WriteSheet.Title>Edit log</WriteSheet.Title>
        </WriteSheet.Header>
        {step.reported ? (
          <>
            <WriteSheet.Report
              item={entry.item}
              result={report ?? undefined}
              succeededLine={(succeeded) => `Saved to ${labels(succeeded)}.`}
              verb="Edit on"
            />
            {step.state.kind === 'thrown' && (
              <WriteSheet.Error>Could not save the log.</WriteSheet.Error>
            )}
            {!online && step.retry.length > 0 && (
              <SectionEnter className="mt-2">
                <Text className="text-muted font-sans text-xs">
                  Edits need a connection. Try again when you are online.
                </Text>
              </SectionEnter>
            )}
            {step.retry.length > 0 && (
              <WriteSheet.Actions>
                <Button
                  disabled={!online || (editLog.isSuccess && isCleanWriteReport(editLog.data))}
                  icon={<Button.Icon name="refresh" />}
                  label="Try again"
                  loading={pending}
                  loadingLabel="Saving…"
                  onPress={() => submit(step.retry)}
                />
              </WriteSheet.Actions>
            )}
          </>
        ) : targets.length === 0 ? (
          <>
            <WriteSheet.Description>{letterboxdHint}</WriteSheet.Description>
            <WriteSheet.Actions>
              {standaloneSafari ? (
                <Button
                  icon={<Button.Icon name="open-outline" />}
                  label="Open in Safari"
                  onPress={() => void openExternalUrl(`x-safari-${SHINOBU_WEB_DOMAIN}${routes.diary}`)}
                />
              ) : (
                !untrusted && (
                  <Button
                    icon={<Button.Icon name="open-outline" />}
                    label="Install Letterboxd script"
                    onPress={installLetterboxdScript}
                  />
                )
              )}
              <Button
                icon={<Button.Icon name="open-outline" />}
                label="Open on Letterboxd"
                onPress={() => void openExternalUrl(letterboxdUrl)}
                variant="quiet"
              />
            </WriteSheet.Actions>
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
                  <Text className="text-muted font-sans text-xs mt-2">{letterboxdHint}</Text>
                )}
              {selected.length === 0 && (
                <SectionEnter className="mt-2">
                  <Text className="text-accent-on-tonal font-sans text-sm">
                    Select at least one provider to save.
                  </Text>
                </SectionEnter>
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
