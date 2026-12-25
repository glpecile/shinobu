import { expect, test } from 'bun:test';
import * as Schema from 'effect/Schema';

import { schemaResolver } from './schema-resolver';

const resolver = schemaResolver(
  Schema.Struct({
    id: Schema.Trim.check(
      Schema.isNonEmpty({ message: 'Enter an id.' }),
      Schema.isPattern(/^[0-9]+$/, { message: 'Only digits.' }),
    ),
    secret: Schema.String.check(Schema.isNonEmpty({ message: 'Enter a secret.' })),
  }),
);
const resolve = (values: { id: string; secret: string }) =>
  resolver(values, undefined, { fields: {}, shouldUseNativeValidation: false });

test('returns decoded values, or the first message of every invalid field', async () => {
  expect(await resolve({ id: ' 42 ', secret: ' s ' })).toEqual({
    values: { id: '42', secret: ' s ' },
    errors: {},
  });
  expect(await resolve({ id: ' ', secret: '' })).toEqual({
    values: {},
    errors: {
      id: { type: 'validate', message: 'Enter an id.' },
      secret: { type: 'validate', message: 'Enter a secret.' },
    },
  });
  expect((await resolve({ id: 'abc', secret: 's' })).errors).toEqual({
    id: { type: 'validate', message: 'Only digits.' },
  });
});
