import { defineRule, type ESTree } from '@oxlint/plugins';

import { nodeName } from '../utils.ts';

type Fn = ESTree.Function | ESTree.ArrowFunctionExpression;

interface Slot {
  setter: string;
  declarator: ESTree.Node;
}

function isUseState(node: ESTree.Expression | null | undefined): boolean {
  if (node?.type !== 'CallExpression') return false;
  const callee = node.callee;
  if (callee.type === 'Identifier') return callee.name === 'useState';
  return callee.type === 'MemberExpression' && nodeName(callee.property) === 'useState';
}

function enclosingFunction(node: ESTree.Node): Fn | null {
  for (let current = node.parent; current != null; current = current.parent) {
    if (
      current.type === 'FunctionDeclaration' ||
      current.type === 'FunctionExpression' ||
      current.type === 'ArrowFunctionExpression'
    ) {
      return current;
    }
  }
  return null;
}

function enclosingBlock(node: ESTree.Node): ESTree.Node {
  let current: ESTree.Node = node;
  while (current.parent != null) {
    const parent: ESTree.Node = current.parent;
    if (parent.type === 'BlockStatement' || parent.type === 'SwitchCase') return parent;
    if (parent.type === 'IfStatement' && parent.test !== current) return current;
    if (parent.type === 'ArrowFunctionExpression' && parent.body === current) return parent;
    current = parent;
  }
  return current;
}

function walk(node: unknown, visit: (node: ESTree.Node) => void): void {
  if (node == null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  const value = node as Record<string, unknown>;
  if (typeof value.type !== 'string') return;
  visit(value as unknown as ESTree.Node);
  for (const key in value) {
    if (key !== 'parent') walk(value[key], visit);
  }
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
    const slots = new Map<Fn, Slot[]>();
    return {
      VariableDeclarator(node) {
        if (node.id.type !== 'ArrayPattern' || !isUseState(node.init)) return;
        const setter = node.id.elements[1];
        if (setter?.type !== 'Identifier') return;
        const fn = enclosingFunction(node);
        if (fn == null) return;
        slots.set(fn, [...(slots.get(fn) ?? []), { setter: setter.name, declarator: node }]);
      },
      'Program:exit'() {
        for (const [fn, list] of slots) {
          if (list.length < 2) continue;
          const names = new Set(list.map((slot) => slot.setter));
          const blocks = new Map<string, Set<ESTree.Node>>();
          const escaped = new Set<string>();
          walk(fn.body, (node) => {
            if (node.type !== 'Identifier' || !names.has(node.name)) return;
            const parent = node.parent;
            if (parent?.type === 'CallExpression' && parent.callee === node) {
              const set = blocks.get(node.name) ?? new Set();
              set.add(enclosingBlock(parent));
              blocks.set(node.name, set);
            } else if (!(parent?.type === 'ArrayPattern')) {
              escaped.add(node.name);
            }
          });
          for (const slot of list) {
            const own = blocks.get(slot.setter);
            if (own == null || escaped.has(slot.setter)) continue;
            const partner = list.find(
              (other) =>
                other !== slot &&
                [...own].every((block) => blocks.get(other.setter)?.has(block) === true),
            );
            if (partner == null) continue;
            context.report({
              node: slot.declarator,
              message: `\`${slot.setter}\` is only ever called next to \`${partner.setter}\`. Hold both in one useState (a discriminated union or { item, open } object) or a useReducer, so the two values cannot disagree.`,
            });
          }
        }
      },
    };
  },
});
