import { defineRule } from '@oxlint/plugins';

import { nodeName } from '../utils.ts';

const PART_CLASSNAME = /.(?<![Cc]olor)ClassName$/;
const SCROLLER = /(?:ScrollView|Scroll|List)$/;

export default defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Style a part of a component on that part, not through its parent.' },
    schema: [],
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        const tag = nodeName(
          node.name.type === 'JSXMemberExpression' ? node.name.property : node.name,
        );
        for (const attribute of node.attributes) {
          if (attribute.type !== 'JSXAttribute') continue;
          const prop = nodeName(attribute.name) ?? '';
          if (!PART_CLASSNAME.test(prop)) continue;
          if (prop === 'contentContainerClassName' && SCROLLER.test(tag ?? '')) continue;
          context.report({
            node: attribute,
            message: `${prop} styles a part through its parent. Make the part a subcomponent that takes className, such as Rail.Content. If the style follows another choice, use a variant, such as PersonAvatar's size.`,
          });
        }
      },
    };
  },
});
