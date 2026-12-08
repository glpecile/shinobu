import { defineRule } from '@oxlint/plugins';

import { nodeName } from '../utils.ts';

const isZero = (node: { type: string; value?: unknown } | undefined) =>
  node?.type === 'Literal' && node.value === 0;

export default defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Forbid real waits and unseeded randomness in tests.' },
    schema: [],
  },
  create(context) {
    if (!/\.test\.tsx?$/.test(context.filename)) return {};
    return {
      CallExpression(node) {
        const { callee, arguments: args } = node;
        const member =
          callee.type === 'MemberExpression' && !callee.computed
            ? { object: nodeName(callee.object), property: nodeName(callee.property) }
            : null;
        const isSetTimeout =
          (callee.type === 'Identifier' && callee.name === 'setTimeout') ||
          (member != null &&
            (member.object === 'globalThis' || member.object === 'window') &&
            member.property === 'setTimeout');
        if (isSetTimeout) {
          if (args.length > 1 && !isZero(args[1])) {
            context.report({
              node,
              message:
                'Do not wait a real time in a test. Yield with Bun.sleep(0), resolve a promise by hand, or use fake timers.',
            });
          }
        } else if (member?.object === 'Bun' && member.property === 'sleep' && !isZero(args[0])) {
          context.report({
            node,
            message:
              'Do not sleep a real time in a test. Yield with Bun.sleep(0), resolve a promise by hand, or use fake timers.',
          });
        } else if (member?.object === 'Math' && member.property === 'random') {
          context.report({
            node,
            message: 'Do not use Math.random() in a test. Use a fixed seed or a fixed value.',
          });
        }
      },
    };
  },
});
