import { describe, expect, test } from 'bun:test';

import type { WriteReportLike } from './is-clean-report';
import { retryTargets, thrownStep, type ReportStep } from './report-step';

describe('report step retry targets', () => {
  test('a throw retries what was targeted, or only the failures after a partial report', () => {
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
    expect(retryTargets(thrownStep({ kind: 'form' }, ['trakt', 'anilist']))).toEqual([
      'trakt',
      'anilist',
    ]);
  });
});
