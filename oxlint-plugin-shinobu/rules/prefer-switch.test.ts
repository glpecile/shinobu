import { expect, test } from 'bun:test';

import { lint } from '../test/lint.ts';

test('an if chain of three cases on one value is a switch', () => {
  expect(
    lint('prefer-switch', {
      'chain.ts': `
        declare const p: string;
        if (p === 'a') f(); else if (p === 'b' || p === 'c') g(); else if (Provider.X === p) h();
        if (item.type === 'A') f(); else if (item.type === 'B') g(); else if (item.type === 'C') h();
        if (item.provider === Provider.A) f(); else if (Provider.B === item.provider) g(); else if (item.provider === Provider.C) h();
        if (Platform.OS === 'ios') f(); else if (Platform.OS === 'android') g(); else if (Platform.OS === 'web') h();
        if (!item) f(); else if (item.type === 'A') g(); else if (item.type === 'B') h(); else if (item.type === 'C') k();
        if (p === 'a') f(); else if (p === 'b') g(); else if (p === 'c') h(); else if (q === 'd') k();
        if (p === 'a') f(); else if (p === 'b') g(); else h();
        if (p === 'a') f(); else if (q === 'b') g(); else if (p === 'c') h();
        if (a.id === target) f(); else if (b.id === target) g(); else if (c.id === target) h();
        if (arr[0] === target) f(); else if (arr[1] === target) g(); else if (arr[2] === target) h();
        if (next() === 'a') f(); else if (next() === 'b') g(); else if (next() === 'c') h();
      `,
    }),
  ).toHaveLength(6);
});
