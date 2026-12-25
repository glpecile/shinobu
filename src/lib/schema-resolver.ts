import * as Schema from 'effect/Schema';
import type { FieldErrors, FieldValues, Resolver } from 'react-hook-form';

/** A react-hook-form resolver for an Effect schema. Each field shows its first issue. */
export function schemaResolver<Input extends FieldValues, Output>(
  schema: Schema.Codec<Output, Input>,
): Resolver<Input, unknown, Output> {
  const standard = Schema.toStandardSchemaV1(schema)['~standard'];
  return async (input) => {
    const result = await standard.validate(input);
    if (result.issues == null) return { values: result.value, errors: {} };
    const errors: Record<string, { type: string; message: string }> = {};
    for (const { path, message } of result.issues) {
      const field = String(path?.[0] ?? 'root');
      errors[field] ??= { type: 'validate', message };
    }
    return { values: {}, errors: errors as FieldErrors<Input> };
  };
}
