import { useState } from 'react';
import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldLabel } from '@/components/field-label';
import { SectionEnter } from '@/components/section-enter';
import { SegmentedControl } from '@/components/segmented-control';
import { Sheet } from '@/components/sheet';
import { failedOnSentence } from '@/features/watchlist-media/copy';
import type { WriteReportLike } from '@/features/write-sheet/is-clean-report';
import { PickerReport, useReportStep, useSelectedTargets } from '@/features/write-sheet/picker';
import { ProviderToggleList } from '@/features/write-sheet/provider-picker';
import { WriteSheet } from '@/features/write-sheet/write-sheet';
import { cn } from '@/lib/cn';
import { haptics } from '@/lib/haptics';
import { useIsOnline } from '@/lib/online/use-is-online';
import { PROVIDERS } from '@/lib/providers/registry';
import { Provider, type ProviderId } from '@/lib/providers/types';
import { formatCalendarDate } from '@/lib/time/calendar-date';
import { toast } from '@/lib/toast';
import type { NormalizedMediaItem } from '@/types/media';
import { conflictingSources, sourceDay, sourceFor, type LogGap } from '@/state/queries/log-gaps';
import { labels } from '@/features/log-media/log-confirm-sheet';
import { gapSpan, targetsOf } from '@/features/log-media/sync-copy';
import { useSyncLogs } from '@/features/log-media/use-log-gaps';

interface SyncLogsSheetProps {
  item: NormalizedMediaItem;
  gaps: readonly LogGap[];
  open: boolean;
  onClose: () => void;
}

export function SyncLogsSheet({ open, ...form }: SyncLogsSheetProps) {
  return (
    <Sheet onClose={form.onClose} open={open}>
      <SyncLogsForm {...form} />
    </Sheet>
  );
}

function SyncLogsForm({ item, gaps, onClose }: Omit<SyncLogsSheetProps, 'open'>) {
  const online = useIsOnline();
  const targets = targetsOf(gaps);
  const choices = conflictingSources(gaps);
  const [preferred, setSource] = useState<ProviderId>();
  const source = preferred != null && choices.includes(preferred) ? preferred : choices[0];
  const { selected, toggle, selectAll, selectNone } = useSelectedTargets(targets);
  const sync = useSyncLogs(item);
  const pending = sync.isPending;
  const step = useReportStep<WriteReportLike>((report) => {
    toast.success('Logs synced', labels(report.succeeded));
    onClose();
  });

  function write(providers: readonly ProviderId[]) {
    if (pending || providers.length === 0) return;
    haptics.confirm();
    sync.mutate({ providers, source }, step.callbacks);
  }

  if (step.reported) {
    return (
      <WriteSheet.Step key="report">
        <PickerReport
          errorLine={`Could not sync “${item.title}”.`}
          failedHeadline={failedOnSentence}
          item={item}
          onDone={onClose}
          onRetry={() => write(step.retry)}
          pending={pending}
          pendingLabel="Syncing…"
          step={step}
          succeededLine={(succeeded) => `Synced to ${labels(succeeded)}.`}
          verb="Log on"
        />
      </WriteSheet.Step>
    );
  }

  if (gaps.length === 0) {
    return (
      <WriteSheet.Step key="empty">
        <WriteSheet.Header onClose={onClose}>
          <WriteSheet.Title>Sync log</WriteSheet.Title>
        </WriteSheet.Header>
        <WriteSheet.Description>No missing logs found.</WriteSheet.Description>
        <WriteSheet.Actions>
          <Button icon={<Button.Icon name="checkmark" />} label="Done" onPress={onClose} />
        </WriteSheet.Actions>
      </WriteSheet.Step>
    );
  }

  const [gap] = gaps;
  const copied = sourceFor(gap, source);
  const day = formatCalendarDate(sourceDay(copied));
  const span = gapSpan(gaps);
  const title = span == null ? `“${item.title}”` : `${span} of “${item.title}”`;

  return (
    <WriteSheet.Step key="form">
      <WriteSheet.Header onClose={onClose}>
        <WriteSheet.Title>Sync log</WriteSheet.Title>
      </WriteSheet.Header>
      <WriteSheet.Description>
        {gaps.length > 1
          ? `Copies ${title}. Each episode keeps its watch date.`
          : `Copies ${title} from ${PROVIDERS[copied.provider].label}, watched ${day}.`}
      </WriteSheet.Description>

      <View
        className={cn(pending && 'opacity-50')}
        style={{ pointerEvents: pending ? 'none' : 'auto' }}
      >
        {choices.length > 1 && source != null && (
          <>
            <FieldLabel className="mt-5 mb-2">Dates differ. Copy from</FieldLabel>
            <SegmentedControl
              accessibilityLabel="Copy the date from"
              onChange={setSource}
              options={choices.map((id) => ({ value: id, label: PROVIDERS[id].label }))}
              value={source}
            />
          </>
        )}
        <FieldLabel className="mt-5 mb-2">Write to</FieldLabel>
        <ProviderToggleList
          details={Object.fromEntries(
            targets.map((id) => {
              const missing = gapSpan(gaps.filter((each) => each.missing.includes(id)));
              const note = id === Provider.AniList ? ' · keeps no episode dates' : '';
              return [id, missing == null ? undefined : `${missing}${note}`];
            }),
          )}
          onSelectAll={selectAll}
          onSelectNone={selectNone}
          onToggle={toggle}
          selectedProviders={selected}
          targets={targets}
        />
      </View>
      {!online && (
        <SectionEnter className="mt-2">
          <Text className="text-muted font-sans text-xs">
            Sync needs a connection. Try again when you are online.
          </Text>
        </SectionEnter>
      )}
      <WriteSheet.Actions>
        <Button
          disabled={selected.length === 0 || !online}
          icon={<Button.Icon name="eye-outline" />}
          label="Sync"
          loading={pending}
          loadingLabel="Syncing…"
          onPress={() => write(selected)}
          variant="log"
        />
      </WriteSheet.Actions>
    </WriteSheet.Step>
  );
}
