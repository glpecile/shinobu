import { describe, expect, test } from 'bun:test';

import type { WriteReportLike } from './is-clean-report';
import { retryTargets, thrownStep, type ReportStep } from './report-step';

describe('report step retry targets', () => {
  test('a retry that throws after a partial report resends only the failed providers', () => {
    const partial: WriteReportLike = {
      succeeded: ['trakt'],
      failed: ['anilist'],
      outcomes: [],
    };
    const reported: ReportStep<WriteReportLike> = {
      kind: 'report',
      report: partial,
    };

    const thrown = thrownStep(reported, retryTargets(reported));

    expect(retryTargets(thrown)).toEqual(['anilist']);
    expect(thrown).toMatchObject({ kind: 'thrown', report: partial });
    expect(thrownStep(thrown, retryTargets(thrown))).toEqual(thrown);
  });

  test('a first write that throws retries what it targeted', () => {
    expect(retryTargets(thrownStep({ kind: 'form' }, ['trakt', 'anilist']))).toEqual([
      'trakt',
      'anilist',
    ]);
  });
});
