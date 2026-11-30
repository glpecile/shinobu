import { expect, test } from 'bun:test';

import { lint } from '../test/lint.ts';

test('classes the theme cannot generate are rejected, in props and cn() only', () => {
  const diagnostics = lint('known-classes', {
    'classes.tsx': `
      const ok = <View className={cn('bg-surface ios:rounded-lg group', open && 'text-row-title')} />;
      const typo = <View contentContainerClassName={open ? 'bg-surfce' : 'px-4'} />;
      const prose = <Text accessibilityLabel="bg-bogus">{'bg-bogus'}</Text>;
    `,
  });
  expect(diagnostics.map((diagnostic) => diagnostic.message.split(' ')[0])).toEqual(['bg-surfce']);
});
