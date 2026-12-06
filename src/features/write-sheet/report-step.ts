import type { ProviderId } from '@/lib/providers/types';

import type { WriteReportLike } from './is-clean-report';

export type ReportStep<R extends WriteReportLike> =
  | { kind: 'form' }
  | { kind: 'report'; report: R }
  | { kind: 'thrown'; providers: readonly ProviderId[]; report: R | null };

export function thrownStep<R extends WriteReportLike>(
  step: ReportStep<R>,
  providers: readonly ProviderId[],
): ReportStep<R> {
  return {
    kind: 'thrown',
    providers,
    report: step.kind === 'form' ? null : step.report,
  };
}

export function retryTargets(step: ReportStep<WriteReportLike>): readonly ProviderId[] {
  if (step.kind === 'report') return step.report.failed;
  if (step.kind === 'thrown') return step.providers;
  return [];
}
