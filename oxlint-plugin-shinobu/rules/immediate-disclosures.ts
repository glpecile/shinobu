import { defineRule, type ESTree } from '@oxlint/plugins';

import { nodeName } from '../utils.ts';

const STATES = ['expanded', 'checked'];

function hasDisclosureState(node: ESTree.Node | null | undefined): boolean {
  return (
    node?.type === 'ObjectExpression' &&
    node.properties.some(
      (property) =>
        property.type === 'Property' &&
        (STATES.includes(nodeName(property.key) ?? '') ||
          (nodeName(property.key) === 'accessibilityState' && hasDisclosureState(property.value))),
    )
  );
}

export default defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Require immediate presses on disclosure and checked controls.' },
    schema: [],
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (
          !['PresstableOpacity', 'PresstableScale', 'PressableCard', 'ActionableRow'].includes(
            nodeName(node.name) ?? '',
          )
        )
          return;
        const attributes = node.attributes.filter((attribute) => attribute.type === 'JSXAttribute');
        const expanded = attributes.some(
          (attribute) =>
            ['aria-expanded', 'aria-checked'].includes(nodeName(attribute.name) ?? '') ||
            (['accessibilityState', 'accessibility'].includes(nodeName(attribute.name) ?? '') &&
              attribute.value?.type === 'JSXExpressionContainer' &&
              hasDisclosureState(attribute.value.expression)),
        );
        if (
          expanded &&
          !attributes.some((attribute) => {
            const value =
              attribute.value?.type === 'JSXExpressionContainer'
                ? attribute.value.expression
                : attribute.value;
            return (
              attribute.name.name === 'pressBehavior' &&
              value?.type === 'Literal' &&
              value.value === 'immediate'
            );
          })
        ) {
          context.report({
            node,
            message:
              'Disclosures and toggles must accept every press. Set pressBehavior="immediate" on the pressable.',
          });
        }
      },
    };
  },
});
