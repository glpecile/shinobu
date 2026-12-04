import { expect, test } from 'bun:test';

import { lint } from '../test/lint.ts';

test('an if chain of three cases on one value is a switch', () => {
  expect(
    lint('prefer-switch', {
      'chain.ts': `
        declare const p: string;
        if (p === 'a') f(); else if (p === 'b' || p === 'c') g(); else if (Provider.X === p) h();
        if (item.type === 'A') f(); else if (item.type === 'B') g(); else if (item.type === 'C') h();
        if (p === 'a') f(); else if (p === 'b') g(); else h();
        if (p === 'a') f(); else if (q === 'b') g(); else if (p === 'c') h();
      `,
    }),
  ).toHaveLength(2);
});
