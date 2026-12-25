import { expect, test } from 'bun:test';

import { lint } from '../test/lint.ts';

test('Effect imports are rejected outside the core, provider, HTTP and query layers and the tests', () => {
  expect(
    lint('effect-boundary', {
      'src/components/a.tsx': `import * as Effect from 'effect/Effect';`,
      'src/components/e.tsx': `import * as Schema from 'effect/Schema';`,
      'src/state/queries/b.ts': `import * as Effect from 'effect/Effect';`,
      'src/features/d.test.ts': `import * as Effect from 'effect/Effect';`,
      'src/lib/core/c.ts': `import * as Effect from 'effect/Effect';`,
    }).map((diagnostic) => diagnostic.filename),
  ).toEqual([expect.stringMatching(/src\/components\/a\.tsx$/)]);
});
