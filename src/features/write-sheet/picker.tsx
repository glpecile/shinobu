import { useState } from 'react';

import { Button } from '@/components/button';
import { haptics } from '@/lib/haptics';
import type { ProviderId } from '@/lib/providers/types';
import type { NormalizedMediaItem } from '@/types/media';

import { isCleanWriteReport, type WriteReportLike } from './is-clean-report';
import { retryTargets, thrownStep, type ReportStep } from './report-step';
import { WriteSheet } from './write-sheet';

export function useSelectedTargets(
  targets: readonly ProviderId[],
  preselected: readonly ProviderId[] = targets,
) {
  const [toggles, setToggles] = useState<Partial<Record<ProviderId, boolean>>>({});
  const selected = targets.filter((id) => toggles[id] ?? preselected.includes(id));
  const setAll = (value: boolean) =>
    setToggles(Object.fromEntries(targets.map((id) => [id, value])));

  return {
    selected,
    toggle: (id: ProviderId) => setToggles({ ...toggles, [id]: !selected.includes(id) }),
    selectAll: () => setAll(true),
    selectNone: () => setAll(false),
  };
}

export function useReportStep<R extends WriteReportLike>(onClean: (report: R) => void) {
  const [step, setStep] = useState<ReportStep<R>>({ kind: 'form' });
  return {
    state: step,
    reported: step.kind !== 'form',
    retry: retryTargets(step),
    callbacks: {
      onSuccess: (next: R) => {
        if (isCleanWriteReport(next)) {
          onClean(next);
          return;
        }
        if (next.failed.length > 0) haptics.error();
        setStep({ kind: 'report', report: next });
      },
      onError: (_error: unknown, variables: { providers?: readonly ProviderId[] }) => {
        haptics.error();
        setStep((current) => thrownStep(current, variables.providers ?? []));
      },
    },
  };
}

export function PickerReport({
  item,
  step,
  succeededLine,
  failedHeadline,
  errorLine,
  verb,
  pending,
  pendingLabel,
  onRetry,
  onDone,
}: {
  item: NormalizedMediaItem;
  step: ReturnType<typeof useReportStep>;
  succeededLine: (succeeded: readonly ProviderId[]) => string;
  failedHeadline: (failed: readonly ProviderId[]) => string;
  errorLine: string;
  verb: string;
  pending: boolean;
  pendingLabel: string;
  onRetry: () => void;
  onDone: () => void;
}) {
  const report = step.state.kind === 'form' ? null : step.state.report;
  return (
    <>
      <WriteSheet.Header done onClose={onDone}>
        <WriteSheet.Title>{item.title}</WriteSheet.Title>
      </WriteSheet.Header>
      <WriteSheet.Report
        failedHeadline={failedHeadline}
        item={item}
        result={report ?? undefined}
        succeededLine={succeededLine}
        verb={verb}
      />
      {step.state.kind === 'thrown' && <WriteSheet.Error>{errorLine}</WriteSheet.Error>}
      <WriteSheet.Actions>
        {step.retry.length > 0 && (
          <Button
            icon={<Button.Icon name="refresh" />}
            label="Try again"
            loading={pending}
            loadingLabel={pendingLabel}
            onPress={onRetry}
          />
        )}
        <Button
          icon={<Button.Icon name="checkmark" />}
          label="Done"
          onPress={onDone}
          variant="quiet"
        />
      </WriteSheet.Actions>
    </>
  );
}
