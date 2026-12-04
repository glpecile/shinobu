import { defineRule } from '@oxlint/plugins';

type Node = { type: string; [key: string]: unknown };

// The source text of the side of `x === 'a'` that is not a literal, or null when
// the test is not one equality against a literal.
function discriminant(test: Node, source: (node: Node) => string): string | null {
  if (test.type === 'LogicalExpression' && test.operator === '||') {
    const left = discriminant(test.left as Node, source);
    return left != null && left === discriminant(test.right as Node, source) ? left : null;
  }
  if (test.type !== 'BinaryExpression' || test.operator !== '===')
    return null;
  // A case is a literal or an enum-like member such as `Provider.Trakt`.
  const isCase = (node: Node) =>
    node.type === 'Literal' ||
    (node.type === 'MemberExpression' && (node.object as Node).type === 'Identifier');
  const [left, right] = [test.left as Node, test.right as Node];
  if (right.type === 'Literal') return source(left);
  if (left.type === 'Literal') return source(right);
  if (isCase(right)) return source(left);
  if (isCase(left)) return source(right);
  return null;
}

export default defineRule({
  meta: {
    type: 'suggestion',
    docs: { description: 'Dispatch three or more cases of one value with a switch.' },
    schema: [],
  },
  create(context) {
    const source = (node: Node) => context.sourceCode.getText(node as never);
    return {
      IfStatement(node) {
        const parent = (node as unknown as { parent?: Node }).parent;
        if (parent?.type === 'IfStatement' && parent.alternate === node) return;
        const value = discriminant(node.test as unknown as Node, source);
        if (value == null) return;
        let cases = 1;
        let next = node.alternate as unknown as Node | null;
        while (next?.type === 'IfStatement') {
          if (discriminant(next.test as Node, source) !== value) return;
          cases += 1;
          next = next.alternate as Node | null;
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
