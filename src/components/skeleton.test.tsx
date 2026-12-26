import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, spyOn, test } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { render } = await import('@testing-library/react');

const { Easing } =
  require('react-native-reanimated/src/Easing') as typeof import('react-native-reanimated');

let reduced = false;
mock.module('react-native-reanimated', () => ({ Easing, useReducedMotion: () => reduced }));
mock.module('@/lib/motion', () => ({ DURATION: { pulse: 1400 } }));
let painted: { opacity: number; animationDelay?: string };
mock.module('@/components/animated-view', () => ({
  AnimatedView: ({ style }: { style: typeof painted }) => {
    painted = style;
    return null;
  },
}));

const { Skeleton, staggerDelay } = await import('./skeleton');

function mount(time: number, delay = 0, animated = true) {
  const now = spyOn(performance, 'now').mockReturnValue(time);
  let view: ReturnType<typeof render> | undefined;
  try {
    view = render(<Skeleton animated={animated} delay={delay} />);
    return painted;
  } finally {
    view?.unmount();
    now.mockRestore();
  }
}

test('a replacement skeleton paints at the running pulse phase before native animation starts', () => {
  expect(mount(2100).opacity).toBeCloseTo(1);
  expect(mount(175).opacity).toBeCloseTo(0.565);
  expect(mount(350).opacity).toBeCloseTo(0.75);
  expect(mount(1050).opacity).toBeCloseTo(0.75);
  expect(mount(780, staggerDelay(1)).animationDelay).toBe('-700ms');
  expect(mount(780, staggerDelay(1)).opacity).toBeCloseTo(1);
});

test('staggered skeletons stay phase-continuous across the cycle wrap boundary and out-of-range delays', () => {
  const beforeWrap = mount(1399, staggerDelay(4));
  const atWrap = mount(1400, staggerDelay(4));
  expect(beforeWrap.animationDelay).toBe('-1079ms');
  expect(atWrap.animationDelay).toBe('-1080ms');
  expect(Math.abs(beforeWrap.opacity - atWrap.opacity)).toBeLessThan(0.005);
  expect(atWrap.opacity).toBeCloseTo(0.713);

  const negativeDelay = mount(1350, -80);
  expect(negativeDelay.animationDelay).toBe('-30ms');
  expect(negativeDelay.opacity).toBeGreaterThanOrEqual(0.5);
  expect(negativeDelay.opacity).toBeLessThanOrEqual(1);
});

test('server prerender stays deterministic across clock times and reduced-motion states so web hydration matches', () => {
  const now = spyOn(performance, 'now');
  try {
    now.mockReturnValue(2100);
    renderToStaticMarkup(<Skeleton />);
    const atPeak = painted;
    now.mockReturnValue(0);
    renderToStaticMarkup(<Skeleton />);
    const atTrough = painted;
    reduced = true;
    renderToStaticMarkup(<Skeleton />);
    const atReduced = painted;
    expect(atPeak).toEqual({ opacity: 0.75 });
    expect(atTrough).toEqual({ opacity: 0.75 });
    expect(atReduced).toEqual({ opacity: 0.75 });
  } finally {
    reduced = false;
    now.mockRestore();
  }
});

test('inactive and reduced motion skeletons stay static', () => {
  expect(mount(700, 0, false)).toEqual({ opacity: 0.75 });
  reduced = true;
  try {
    expect(mount(700)).toEqual({ opacity: 0.75 });
  } finally {
    reduced = false;
  }
});
