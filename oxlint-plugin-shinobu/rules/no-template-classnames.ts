import { defineRule } from '@oxlint/plugins';

import { nodeName } from '../utils.ts';

export default defineRule({
  meta: {
    type: 'problem',
    docs: {
      description: 'Compose class names with cn() so conflicting utilities resolve consistently.',
    },
    schema: [],
  },
  create(context) {
    return {
      JSXAttribute(node) {
        if (!/className$/i.test(nodeName(node.name) ?? '')) return;
        if (node.value?.type !== 'JSXExpressionContainer') return;
        const { expression } = node.value;
        // Tailwind only generates classes it can read as whole strings, so a built
        // class like 'p-' + size never exists at runtime.
        if (
          expression.type === 'TemplateLiteral' ||
          (expression.type === 'BinaryExpression' && expression.operator === '+')
        ) {
          context.report({
            node: node.value,
            message:
              'Compose class names with cn() from @/lib/cn from whole class strings, not a template literal or +.',
          });
        }
      },
    };
  },
});
