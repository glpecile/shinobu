import { expect, test } from 'bun:test';

import { lint } from '../test/lint.ts';

test('lint rejects a className prop for a part, except the content of a scroll view', () => {
  const diagnostics = lint('no-part-classnames', {
    'parts.tsx': `
      declare const Avatar: any;
      declare const Card: any;
      declare const List: any;
      declare const Rail: any;
      declare const GestureScrollView: any;
      declare const Section: any;
      declare const Spinner: any;
      export const allowed = <>
        <Card className="mt-4" />
        <Rail><Rail.Content className="px-4" /></Rail>
        <List contentContainerClassName="pb-8" />
        <GestureScrollView contentContainerClassName="pb-8" />
        <Section.Scroll contentContainerClassName="pb-8" />
        <Spinner tintColorClassName="accent-accent" />
        <Spinner colorClassName="accent-accent" />
      </>;
      export const rejected = <>
        <Avatar textClassName="text-sm" />
        <Card cardClassName={'rounded-b-none'} />
        <Rail contentContainerClassName="px-4" />
        <Card.Body contentContainerClassName="px-4" />
        <Section.Scroll headerClassName="px-4" />
      </>;
    `,
  });
  expect(diagnostics.map(({ message }) => message.split(' ')[0])).toEqual([
    'textClassName',
    'cardClassName',
    'contentContainerClassName',
    'contentContainerClassName',
    'headerClassName',
  ]);
});
