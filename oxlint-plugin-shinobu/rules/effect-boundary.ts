import { defineRule } from '@oxlint/plugins';

const ALLOWED_DIRECTORIES = [
  '/src/lib/core/',
  '/src/lib/providers/',
  '/src/lib/http/',
  '/src/state/queries/',
];

const ALLOWED_FILES = ['/src/state/env.ts', '/src/features/diary/use-edit-log.ts'];

export default defineRule({
  meta: {
    type: 'problem',
    docs: {
      description:
        'Effect stays in lib/core, lib/providers, lib/http, state/queries, state/env, the diary edit hook and tests. effect/Schema is allowed everywhere.',
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    if (
      /\.test\.tsx?$/.test(filename) ||
      ALLOWED_DIRECTORIES.some((directory) => filename.includes(directory)) ||
      ALLOWED_FILES.some((file) => filename.endsWith(file))
    ) {
      return {};
    }
    return {
      ImportDeclaration(node) {
        if (!/^effect(\/|$)/.test(node.source.value) || node.source.value === 'effect/Schema') return;
        context.report({
          node,
          message:
            'Effect stays behind the query layer: call a promise function from `state/queries/*` instead.',
        });
      },
    };
  },
});
