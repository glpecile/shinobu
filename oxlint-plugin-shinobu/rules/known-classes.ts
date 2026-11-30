import { fileURLToPath } from 'node:url';
import { MessageChannel, type MessagePort, receiveMessageOnPort, Worker } from 'node:worker_threads';

import { defineRule, type ESTree } from '@oxlint/plugins';

import { nodeName } from '../utils.ts';

const THEME = fileURLToPath(new URL('../../src/global.css', import.meta.url));
// Marker classes that select in variants (`group-hover:`) and generate no CSS themselves.
const MARKER = /^(?:group|peer)(?:\/[\w-]+)?$/;
const PASS_THROUGH = new Set([
  'JSXExpressionContainer',
  'ConditionalExpression',
  'LogicalExpression',
  'ArrayExpression',
]);

let bridge: { worker: Worker; port: MessagePort; signal: Int32Array } | undefined;
const known = new Map<string, boolean>();

/**
 * Asks Tailwind, loaded from `src/global.css` with Uniwind's variants, which classes it
 * generates. Lint rules are synchronous and Tailwind's loader is not, so a worker holds
 * the design system and this call blocks on it.
 */
function generates(classes: string[]): Map<string, boolean> {
  const ask = classes.filter((name) => !known.has(name));
  if (ask.length > 0) {
    bridge ??= start();
    Atomics.store(bridge.signal, 0, 0);
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a worker thread, not a window
    bridge.worker.postMessage(ask);
    if (Atomics.wait(bridge.signal, 0, 0, 60_000) === 'timed-out') {
      throw new Error(`known-classes: Tailwind did not load ${THEME} in 60 s.`);
    }
    const reply = receiveMessageOnPort(bridge.port)?.message as
      | { known: boolean[] }
      | { error: string }
      | undefined;
    if (reply == null || 'error' in reply) {
      throw new Error(`known-classes: Tailwind could not load ${THEME}: ${reply?.error}`);
    }
    ask.forEach((name, index) => known.set(name, reply.known[index] ?? false));
  }
  return known;
}

function start() {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  const { port1, port2 } = new MessageChannel();
  const worker = new Worker(new URL('../tailwind-worker.ts', import.meta.url), {
    workerData: { signal, port: port2, theme: THEME },
    transferList: [port2],
  });
  worker.unref();
  return { worker, port: port1, signal };
}

/** Whether a string literal is a class list: inside a `*className` prop or a `cn()` call. */
function isClassString(node: ESTree.Node): boolean {
  let child: ESTree.Node = node;
  let parent = node.parent;
  while (parent != null) {
    if (parent.type === 'JSXAttribute') return /className$/i.test(nodeName(parent.name) ?? '');
    if (parent.type === 'CallExpression') {
      return nodeName(parent.callee) === 'cn' && parent.arguments.includes(child as never);
    }
    if (!PASS_THROUGH.has(parent.type)) return false;
    if (parent.type === 'ConditionalExpression' && parent.test === child) return false;
    child = parent;
    parent = parent.parent;
  }
  return false;
}

export default defineRule({
  meta: {
    type: 'problem',
    docs: { description: 'Reject classes the theme cannot generate, such as a mistyped token.' },
    schema: [],
  },
  create(context) {
    return {
      Literal(node) {
        if (typeof node.value !== 'string' || !isClassString(node)) return;
        const classes = node.value.split(/\s+/).filter((name) => name !== '' && !MARKER.test(name));
        const generated = generates(classes);
        for (const name of classes) {
          if (generated.get(name) === false) {
            context.report({
              node,
              message: `${name} is not a class the theme generates, so it renders nothing. Check the token in src/global.css.`,
            });
          }
        }
      },
    };
  },
});
