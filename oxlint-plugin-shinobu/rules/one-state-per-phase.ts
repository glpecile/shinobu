import { defineRule, type ESTree, type Scope } from '@oxlint/plugins';

import { nodeName } from '../utils.ts';

interface Setter {
  name: string;
  declarator: ESTree.Node;
  blocks: Set<ESTree.Node>;
  escaped: boolean;
}

function isUseState(node: ESTree.Expression | null | undefined): boolean {
  if (node?.type !== 'CallExpression') return false;
  const callee = node.callee;
  if (callee.type === 'Identifier') return callee.name === 'useState';
  return callee.type === 'MemberExpression' && nodeName(callee.property) === 'useState';
}

function enclosingBlock(node: ESTree.Node): ESTree.Node {
  let current: ESTree.Node = node;
  while (current.parent != null) {
    const parent: ESTree.Node = current.parent;
    if (parent.type === 'BlockStatement' || parent.type === 'SwitchCase') return parent;
    if (
      (parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') &&
      parent.test !== current
    ) {
      return current;
    }
    if (parent.type === 'ArrowFunctionExpression' && parent.body === current) return parent;
    current = parent;
  }
  return current;
}

export default defineRule({
  meta: {
    type: 'suggestion',
    docs: {
      description:
        'Merge a useState into the state it always changes with, so impossible combinations cannot exist.',
    },
    schema: [],
  },
  create(context) {
    const setters = new Map<Scope, Setter[]>();
    return {
      VariableDeclarator(node) {
        if (node.id.type !== 'ArrayPattern' || !isUseState(node.init)) return;
        const name = nodeName(node.id.elements[1]);
        const variable = context.sourceCode
          .getDeclaredVariables(node)
          .find((declared) => declared.name === name);
        if (variable == null) return;
        const setter: Setter = {
          name: variable.name,
          declarator: node,
          blocks: new Set(),
          escaped: false,
        };
        for (const { identifier } of variable.references.filter((ref) => ref.isRead())) {
          const parent = identifier.parent;
          if (parent?.type === 'CallExpression' && parent.callee === identifier) {
            setter.blocks.add(enclosingBlock(parent));
          } else {
            setter.escaped = true;
          }
        }
        setters.set(variable.scope, [...(setters.get(variable.scope) ?? []), setter]);
      },
      'Program:exit'() {
        for (const list of setters.values()) {
          for (const setter of list) {
            if (setter.blocks.size === 0 || setter.escaped) continue;
            const partner = list.find(
              (other) => other !== setter && setter.blocks.isSubsetOf(other.blocks),
            );
            if (partner == null) continue;
            context.report({
              node: setter.declarator,
              message: `\`${setter.name}\` is only ever called next to \`${partner.name}\`. Hold both in one useState (a discriminated union or { item, open } object) or a useReducer, so the two values cannot disagree.`,
            });
          }
        }
      },
    };
  },
});
