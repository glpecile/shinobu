import { expect, test } from 'bun:test';
import * as Schema from 'effect/Schema';

import {
  chaptersThrough,
  stepThroughChapter,
  throughChapterSchema,
  throughChapterText,
} from './through-chapter-schema';

test('a range runs from the next chapter, and a lower one is refused', () => {
  const { validate } = Schema.toStandardSchemaV1(throughChapterSchema(6))['~standard'];
  expect(validate({ through: '9' })).toEqual({ value: { through: '9' } });
  expect(chaptersThrough(6, 9)).toEqual([6, 7, 8, 9]);
  expect(validate({ through: '5' })).toEqual({
    issues: [{ path: ['through'], message: 'Enter chapter 6 or later.' }],
  });
});

test('typing and stepping stay within the total, and never below the next chapter', () => {
  expect(throughChapterText('70', 6, 59)).toBe('59');
  expect(throughChapterText('01,200', 6)).toBe('1200');
  expect(stepThroughChapter('12', 1, 6, 59)).toBe('13');
  expect(stepThroughChapter('59', 1, 6, 59)).toBe('59');
  expect(stepThroughChapter('', -1, 6)).toBe('6');
  expect(stepThroughChapter('10000', 1, 10000)).toBe('10000');
  expect(throughChapterText('10001', 10000)).toBe('10000');
});
