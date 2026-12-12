import { useState } from 'react';
import { Text, View } from 'react-native';

import { Button } from '@/components/button';
import { FieldLabel } from '@/components/field-label';
import { PresstableOpacity } from '@/components/presstable';
import { ProviderIcon } from '@/components/provider-icon';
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
import { useWindowDimensions } from '@/lib/window-dimensions';
import type { NormalizedMediaItem } from '@/types/media';
import { conflictingSources, sourceDay, sourceFor, type LogGap } from '@/state/queries/log-gaps';
import { gapSpan, missingLine } from './sync-copy';
import { labels } from './log-confirm-sheet';
import { useLogGapsQuery, useSyncLogs } from './use-log-gaps';

const targetsOf = (gaps: readonly LogGap[]) => [...new Set(gaps.flatMap((gap) => gap.missing))];

/** A line that names the trackers with a proven missing log. It opens the sync sheet. */
export function SyncLogs({ item }: { item: NormalizedMediaItem }) {
  const gaps = useLogGapsQuery(item).data?.gaps ?? [];
  const [opened, setOpened] = useState<{ session: number; open: boolean } | null>(null);
  const close = () => setOpened((current) => current && { ...current, open: false });
  const targets = targetsOf(gaps);
  const line = missingLine(gaps);
  const { fontScale } = useWindowDimensions();

  return (
    <>
      {targets.length > 0 && (
        <SectionEnter className="mt-1 self-start max-w-full">
          <PresstableOpacity
            accessibilityHint="Opens a sheet to copy the log"
            accessibilityLabel={`${line}. Sync`}
            accessibilityRole="button"
            className="flex-row items-start gap-1.5 py-0.5"
            hitSlop={{ top: 10, bottom: 12, right: 12 }}
            onPress={() => {
              haptics.selection();
              setOpened({ session: (opened?.session ?? 0) + 1, open: true });
            }}
          >
            <View className="flex-row items-center gap-1.5" style={{ height: 20 * fontScale }}>
              {targets.map((id) => (
                <ProviderIcon id={id} key={id} size={13} />
              ))}
            </View>
            <Text className="shrink text-muted font-sans text-sm tabular-nums">
              {targets.length === 1
                ? `${line} · `
                : `${gaps[0].episode == null ? 'Missing log' : 'Missing episodes'} · `}
              <Text className="text-foreground font-sans-semibold">Sync</Text>
            </Text>
          </PresstableOpacity>
        </SectionEnter>
      )}
      <Sheet onClose={close} open={opened?.open ?? false}>
        {opened != null && (
          <SyncLogsForm gaps={gaps} item={item} key={opened.session} onClose={close} />
        )}
      </Sheet>
    </>
  );
}

function SyncLogsForm({
  item,
  gaps,
  onClose,
}: {
  item: NormalizedMediaItem;
  gaps: readonly LogGap[];
  onClose: () => void;
}) {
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
