import { defineRule, type ESTree } from '@oxlint/plugins';

function isPath(node: ESTree.Expression | ESTree.PrivateIdentifier): boolean {
  if (node.type === 'Identifier' || node.type === 'ThisExpression') return true;
  if (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
    return isPath(node.object);
  }
  return false;
}

function isEnumMember(node: ESTree.Expression | ESTree.PrivateIdentifier): boolean {
  return (
    node.type === 'MemberExpression' &&
    !node.computed &&
    node.object.type === 'Identifier' &&
    /^[A-Z]/.test(node.object.name) &&
    node.property.type === 'Identifier'
  );
}

function discriminant(test: ESTree.Expression, source: (node: ESTree.Node) => string): string | null {
  if (test.type === 'LogicalExpression' && test.operator === '||') {
    const left = discriminant(test.left, source);
    return left != null && left === discriminant(test.right, source) ? left : null;
  }
  if (test.type !== 'BinaryExpression' || test.operator !== '===') return null;
  const subject =
    test.right.type === 'Literal' && test.left.type !== 'Literal'
      ? test.left
      : test.left.type === 'Literal' && test.right.type !== 'Literal'
        ? test.right
        : isEnumMember(test.right) && !isEnumMember(test.left)
          ? test.left
          : isEnumMember(test.left) && !isEnumMember(test.right)
            ? test.right
            : null;
  return subject != null && isPath(subject) ? source(subject) : null;
}

export default defineRule({
  meta: {
    type: 'suggestion',
    docs: { description: 'Dispatch three or more cases of one value with a switch.' },
    schema: [],
  },
  create(context) {
    const source = (node: ESTree.Node) => context.sourceCode.getText(node);
    return {
      IfStatement(node) {
        const value = discriminant(node.test, source);
        if (value == null) return;
        const parent = node.parent;
        if (
          parent.type === 'IfStatement' &&
          parent.alternate === node &&
          discriminant(parent.test, source) === value
        ) {
          return;
        }
        let cases = 1;
        let next = node.alternate;
        while (next?.type === 'IfStatement') {
          if (discriminant(next.test, source) !== value) break;
          cases += 1;
          next = next.alternate;
        }
        if (cases < 3) return;
        context.report({
          node,
          message: `Use a switch on \`${value}\` for these ${cases} cases, so the alternatives stay together and switch-exhaustiveness-check names every union member.`,
        });
      },
    };
  },
});
