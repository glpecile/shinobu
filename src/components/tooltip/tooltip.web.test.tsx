import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, expect, mock, spyOn, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { innerWidth } = window;
afterEach(() => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: innerWidth });
});
mock.module('react-native', () => require('react-native-web'));
mock.module('@/lib/motion', () => ({
  CSS_EASE_OUT: 'cubic-bezier(0.23, 1, 0.32, 1)',
  DURATION: { enter: 160, exit: 120 },
}));
const { fireEvent, render } = await import('@testing-library/react');
const { Tooltip } = await import('./index.web');

test('web tooltip warms only on pointer leave, closes focused popovers on scroll, cleans up on unmount, and clamps wide labels', () => {
  const clock = fakeClock();
  const { timers } = clock;

  const view = render(
    <div>
      <Tooltip label="First tip">
        <button type="button">First</button>
      </Tooltip>
      <Tooltip label="Second tip">
        <button type="button">Second</button>
      </Tooltip>
    </div>,
  );
  try {
    const [firstBtn, secondBtn] = view.getAllByRole('button');
    const firstWrap = firstBtn.parentElement!;
    const secondWrap = secondBtn.parentElement!;
    const firstTip = document.getElementById(firstWrap.getAttribute('aria-describedby')!)!;
    const secondTip = document.getElementById(secondWrap.getAttribute('aria-describedby')!)!;
    const isFirstOpen = trackPopover(firstTip, 400, 28).isOpen;
    const isSecondOpen = trackPopover(secondTip, 100, 28).isOpen;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });

    // Cold hover waits for delay, then clamps left to >= GAP even for a wide popover.
    fireEvent.pointerEnter(firstWrap, { pointerType: 'mouse' });
    expect(isFirstOpen()).toBe(false);
    clock.flush();
    expect(isFirstOpen()).toBe(true);
    expect(firstTip.hasAttribute('data-instant')).toBe(false);
    expect(Number.parseFloat(firstTip.style.left)).toBeGreaterThanOrEqual(6);

    // Scroll hides without warming the second tooltip.
    fireEvent.scroll(window);
    expect(isFirstOpen()).toBe(false);
    clock.advance(50);
    fireEvent.pointerEnter(secondWrap, { pointerType: 'mouse' });
    expect(isSecondOpen()).toBe(false);
    expect(timers.size).toBe(1);

    // Unmounting clears the pending timer and scroll listener.
    clock.flush();
    expect(isSecondOpen()).toBe(true);
    // Pointer leave warms the next tooltip within 300ms (exit fades, next opens instant and snaps previous closed).
    fireEvent.pointerLeave(secondWrap);
    expect(isSecondOpen()).toBe(false);
    expect(secondTip.hasAttribute('data-instant')).toBe(false);
    clock.advance(100);
    fireEvent.pointerEnter(firstWrap, { pointerType: 'mouse' });
    expect(isFirstOpen()).toBe(true);
    expect(firstTip.hasAttribute('data-instant')).toBe(true);
    expect(secondTip.hasAttribute('data-instant')).toBe(true);

    // Escape closes instantly without warming (even on a cold-opened tooltip), and
    // the keyup never reaches the sheet's document listener.
    firstTip.removeAttribute('data-instant');
    const sheetEscape = mock();
    document.addEventListener('keyup', sheetEscape);
    fireEvent.keyUp(firstWrap, { key: 'Escape' });
    document.removeEventListener('keyup', sheetEscape);
    expect(sheetEscape).not.toHaveBeenCalled();
    expect(isFirstOpen()).toBe(false);
    expect(firstTip.hasAttribute('data-instant')).toBe(true);
    clock.advance(400);

    // Keyboard focus opens instantly and closes on scroll.
    const origBtnMatches = firstBtn.matches.bind(firstBtn);
    spyOn(firstBtn, 'matches').mockImplementation(((sel: string) =>
      sel === ':focus-visible' ? true : origBtnMatches(sel)) as HTMLElement['matches']);
    fireEvent.focus(firstBtn);
    expect(isFirstOpen()).toBe(true);
    expect(firstTip.hasAttribute('data-instant')).toBe(true);
    fireEvent.scroll(window);
    expect(isFirstOpen()).toBe(false);

    // Pending timer is cleared on unmount.
    fireEvent.pointerEnter(secondWrap, { pointerType: 'mouse' });
    expect(timers.size).toBe(1);
    view.unmount();
    expect(timers.size).toBe(0);
  } finally {
    view.unmount();
    clock.restore();
  }
});

let clockBase = 1_000_000_000;

function fakeClock() {
  clockBase += 1_000_000;
  let now = clockBase;
  let nextId = 1;
  const timers = new Map<number, () => void>();
  const spies = [
    spyOn(Date, 'now').mockImplementation(() => now),
    spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void) => {
      const id = nextId++;
      timers.set(id, fn);
      return id as unknown as ReturnType<typeof setTimeout>;
    }) as typeof setTimeout),
    spyOn(globalThis, 'clearTimeout').mockImplementation(((id: number) => {
      timers.delete(id);
    }) as typeof clearTimeout),
  ];
  return {
    timers,
    advance(ms: number) {
      now += ms;
    },
    flush() {
      for (const [id, fn] of timers) {
        timers.delete(id);
        fn();
      }
    },
    restore() {
      for (const spy of spies) spy.mockRestore();
    },
  };
}

function trackPopover(el: HTMLElement, width = 120, height = 28) {
  const log: string[] = [];
  let open = false;
  const tag = (name: string) => (el.hasAttribute('data-instant') ? `${name} instant` : name);
  el.showPopover = () => {
    open = true;
    log.push(tag('show'));
  };
  el.hidePopover = () => {
    open = false;
    log.push(tag('hide'));
  };
  const origMatches = el.matches.bind(el);
  spyOn(el, 'matches').mockImplementation(((selector: string) =>
    selector === ':popover-open' ? open : origMatches(selector)) as HTMLElement['matches']);
  Object.defineProperty(el, 'offsetWidth', { configurable: true, value: width });
  Object.defineProperty(el, 'offsetHeight', { configurable: true, value: height });
  return { log, isOpen: () => open };
}

function setRect(el: HTMLElement, rect: { top: number; left: number; width?: number }) {
  const width = rect.width ?? 40;
  el.getBoundingClientRect = () =>
    ({ ...rect, width, height: 20, bottom: rect.top + 20, right: rect.left + width }) as DOMRect;
}

function focusVisible(button: HTMLElement, visible = true) {
  const orig = button.matches.bind(button);
  spyOn(button, 'matches').mockImplementation(((sel: string) =>
    sel === ':focus-visible' ? visible : orig(sel)) as HTMLElement['matches']);
}

function renderTips(labels: string[]) {
  const view = render(
    <div>
      {labels.map((label, i) => (
        <Tooltip key={i} label={label}>
          <button type="button">{`Trigger ${i}`}</button>
          <span tabIndex={0}>{`Extra ${i}`}</span>
        </Tooltip>
      ))}
    </div>,
  );
  const tips = [...view.container.querySelectorAll('button')].map((button) => {
    const wrap = button.parentElement!;
    const bubble = document.getElementById(wrap.getAttribute('aria-describedby')!)!;
    setRect(wrap, { top: 100, left: 50 });
    return { button, wrap, bubble, extra: wrap.querySelector('span')!, ...trackPopover(bubble) };
  });
  return { view, tips };
}

test('web tooltip places itself, opens only on hover or visible focus, keeps one open at a time, and ignores touch and empty labels', async () => {
  {
    const clock = fakeClock();
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
    const { view, tips } = renderTips(['Tip']);
    try {
      const [{ button, wrap, bubble }] = tips;
      focusVisible(button);
      const place = (rect: { top: number; left: number }) => {
        setRect(wrap, rect);
        fireEvent.focus(button);
        const placed = {
          left: bubble.style.left,
          top: bubble.style.top,
          origin: bubble.style.transformOrigin,
          side: bubble.dataset.side,
        };
        fireEvent.blur(button);
        return placed;
      };

      expect(place({ top: 100, left: 50 })).toEqual({
        left: '10px',
        top: '66px',
        origin: '60px 100%',
        side: 'top',
      });
      expect(place({ top: 100, left: 280 })).toEqual({
        left: '194px',
        top: '66px',
        origin: '106px 100%',
        side: 'top',
      });
      expect(place({ top: 40, left: 50 })).toMatchObject({ top: '6px', side: 'top' });
      expect(place({ top: 20, left: 50 })).toEqual({
        left: '10px',
        top: '46px',
        origin: '60px 0%',
        side: 'bottom',
      });
    } finally {
      view.unmount();
      clock.restore();
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: innerWidth });
    }
  }

  {
    const clock = fakeClock();
    const { view, tips } = renderTips(['A', 'B', 'C', 'D']);
    try {
      const hover = (tip: (typeof tips)[number], top: number) => {
        setRect(tip.wrap, { top, left: 50 });
        fireEvent.pointerEnter(tip.wrap, { pointerType: 'mouse' });
        clock.flush();
        const log = [...tip.log];
        fireEvent.pointerDown(tip.wrap);
        return { log, side: tip.bubble.dataset.side };
      };

      expect(hover(tips[0], 41)).toEqual({ log: ['show', 'hide instant', 'show'], side: 'top' });
      expect(hover(tips[1], 42)).toEqual({ log: ['show'], side: 'top' });
      expect(hover(tips[2], 20)).toEqual({ log: ['show'], side: 'bottom' });

      setRect(tips[3].wrap, { top: 41, left: 50 });
      focusVisible(tips[3].button);
      fireEvent.focus(tips[3].button);
      expect(tips[3].log).toEqual(['show instant']);
      expect(tips[3].bubble.dataset.side).toBe('top');
    } finally {
      view.unmount();
      clock.restore();
    }
  }

  {
    const clock = fakeClock();
    const { view, tips } = renderTips(['']);
    try {
      focusVisible(tips[0].button);
      fireEvent.focus(tips[0].button);
      fireEvent.pointerEnter(tips[0].wrap, { pointerType: 'mouse' });
      clock.flush();
      expect(tips[0].log).toEqual([]);
    } finally {
      view.unmount();
      clock.restore();
    }
  }

  {
    const clock = fakeClock();
    const { view, tips } = renderTips(['A', 'B']);
    const [a, b] = tips;
    focusVisible(a.button);
    focusVisible(b.button);
    try {
      fireEvent.focus(a.button);
      fireEvent.focus(a.button);
      expect(a.log).toEqual(['show instant', 'show instant']);

      fireEvent.focus(b.button);
      expect(a.log).toEqual(['show instant', 'show instant', 'hide instant']);
      expect(b.isOpen()).toBe(true);

      fireEvent.pointerDown(b.wrap);
      fireEvent.focus(a.button);
      expect(b.log).toEqual(['show instant', 'hide instant']);

      const other = renderTips(['C']);
      other.view.unmount();
      fireEvent.focus(b.button);
      expect(a.isOpen()).toBe(false);

      const gone = renderTips(['D']);
      const [d] = gone.tips;
      focusVisible(d.button);
      fireEvent.focus(d.button);
      gone.view.unmount();
      fireEvent.focus(a.button);
      expect(d.log).toEqual(['show instant']);
    } finally {
      view.unmount();
      clock.restore();
    }
  }

  {
    const clock = fakeClock();
    const { view, tips } = renderTips(['A', 'B']);
    const [a, b] = tips;
    const open = (tip: typeof a) => {
      fireEvent.pointerEnter(tip.wrap, { pointerType: 'mouse' });
      clock.flush();
      const wasOpen = tip.isOpen();
      fireEvent.pointerDown(tip.wrap);
      return wasOpen;
    };
    try {
      fireEvent.pointerEnter(a.wrap, { pointerType: 'touch' });
      clock.flush();

      fireEvent.pointerUp(a.wrap, { pointerType: 'touch' });
      clock.advance(49);
      expect(open(a)).toBe(false);
      clock.advance(1);
      expect(open(a)).toBe(true);

      fireEvent.pointerUp(a.wrap, { pointerType: 'mouse' });
      expect(open(a)).toBe(true);

      fireEvent.pointerEnter(a.wrap, { pointerType: 'mouse' });
      fireEvent.pointerDown(a.wrap);
      clock.flush();
      expect(a.isOpen()).toBe(false);

      const scroller = document.createElement('div');
      document.body.append(scroller);
      fireEvent.pointerEnter(a.wrap, { pointerType: 'mouse' });
      fireEvent.scroll(scroller);
      clock.flush();
      expect(a.isOpen()).toBe(false);

      fireEvent.pointerEnter(a.wrap, { pointerType: 'mouse' });
      clock.flush();
      fireEvent.scroll(scroller);
      expect(a.isOpen()).toBe(false);
      scroller.remove();

      focusVisible(a.button);
      fireEvent.pointerEnter(a.wrap, { pointerType: 'mouse' });
      fireEvent.focus(a.button);
      clock.flush();
      expect(a.log.at(-1)).toBe('show instant');
      fireEvent.blur(a.button);

      b.log.length = 0;
      fireEvent.pointerEnter(b.wrap, { pointerType: 'mouse' });
      fireEvent.pointerLeave(b.wrap);
      clock.advance(100);
      fireEvent.pointerEnter(a.wrap, { pointerType: 'mouse' });
      expect(a.isOpen()).toBe(false);
      expect(b.log).toEqual([]);
      clock.flush();
      fireEvent.pointerLeave(a.wrap);
      clock.advance(300);
      fireEvent.pointerEnter(b.wrap, { pointerType: 'mouse' });
      expect(b.isOpen()).toBe(false);
    } finally {
      view.unmount();
      clock.restore();
    }
  }

  {
    const clock = fakeClock();
    const { view, tips } = renderTips(['A']);
    const [a] = tips;
    const sheetKeyUp = mock();
    document.addEventListener('keyup', sheetKeyUp);
    try {
      focusVisible(a.button, false);
      a.button.focus();
      expect(a.isOpen()).toBe(false);
      fireEvent.pointerEnter(a.wrap, { pointerType: 'mouse' });
      fireEvent.pointerLeave(a.wrap);
      clock.flush();
      expect(a.isOpen()).toBe(false);

      a.button.blur();
      focusVisible(a.button);
      a.button.focus();
      expect(a.isOpen()).toBe(true);
      fireEvent.pointerLeave(a.wrap);
      expect(a.isOpen()).toBe(true);

      fireEvent.blur(a.button, { relatedTarget: a.extra });
      expect(a.isOpen()).toBe(true);

      fireEvent.keyUp(a.wrap, { key: 'Enter' });
      expect(a.isOpen()).toBe(true);
      expect(sheetKeyUp).toHaveBeenCalledTimes(1);

      fireEvent.blur(a.button, { relatedTarget: null });
      expect(a.isOpen()).toBe(false);
      fireEvent.keyUp(a.wrap, { key: 'Escape' });
      expect(sheetKeyUp).toHaveBeenCalledTimes(2);
    } finally {
      document.removeEventListener('keyup', sheetKeyUp);
      view.unmount();
      clock.restore();
    }
  }

  {
    const view = render(
      <div>
        <Tooltip label="Inline">
          <button type="button">Inline</button>
        </Tooltip>
        <Tooltip label="Fill" fill>
          <button type="button">Fill</button>
        </Tooltip>
      </div>,
    );
    try {
      const [inline, fill] = view.getAllByRole('button').map((b) => b.parentElement!.style);
      expect([inline.display, inline.flexDirection]).toEqual(['inline-flex', 'column']);
      expect([fill.display, fill.flexGrow || fill.flex]).toEqual(['flex', '1']);
    } finally {
      view.unmount();
    }
  }
});

test('web tooltip with side="right" opens beside the target, centered and clamped to the viewport', () => {
  const clock = fakeClock();
  const view = render(
    <Tooltip label="Home" side="right">
      <button type="button">Home</button>
    </Tooltip>,
  );
  try {
    const button = view.getByRole('button');
    const wrap = button.parentElement!;
    const bubble = document.getElementById(wrap.getAttribute('aria-describedby')!)!;
    const { isOpen } = trackPopover(bubble);
    focusVisible(button);
    const place = (top: number, left = 50) => {
      setRect(wrap, { top, left });
      fireEvent.focus(button);
      const placed = {
        left: bubble.style.left,
        top: bubble.style.top,
        origin: bubble.style.transformOrigin,
        side: bubble.dataset.side,
      };
      fireEvent.blur(button);
      return placed;
    };

    expect(place(100)).toEqual({ left: '96px', top: '96px', origin: '0% 14px', side: 'right' });
    expect(place(0)).toMatchObject({ top: '6px', origin: '0% 4px' });
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 320 });
    expect(place(100, 260)).toEqual({
      left: '134px',
      top: '96px',
      origin: '100% 14px',
      side: 'right',
    });
    expect(isOpen()).toBe(false);
    fireEvent.focus(button);
    expect(isOpen()).toBe(true);
    view.rerender(
      <Tooltip label="" side="right">
        <button type="button">Home</button>
      </Tooltip>,
    );
    expect(bubble.isConnected).toBe(false);
  } finally {
    view.unmount();
    clock.restore();
  }
});

test('rerenders keep scroll dismissal and one open tooltip', () => {
  const tree = () => (
    <div>
      <Tooltip label="First"><button type="button">First</button></Tooltip>
      <Tooltip label="Second"><button type="button">Second</button></Tooltip>
    </div>
  );
  const view = render(tree());
  try {
    const [first, second] = view.getAllByRole('button');
    const bubble = (button: HTMLElement) =>
      document.getElementById(button.parentElement!.getAttribute('aria-describedby')!)!;
    const firstPopover = trackPopover(bubble(first!));
    const secondPopover = trackPopover(bubble(second!));
    focusVisible(first!);
    focusVisible(second!);
    fireEvent.focus(first!);
    view.rerender(tree());
    window.dispatchEvent(new Event('scroll'));
    expect(firstPopover.isOpen()).toBe(false);
    fireEvent.focus(first!);
    view.rerender(tree());
    fireEvent.focus(second!);
    expect(secondPopover.isOpen()).toBe(true);
    expect(firstPopover.isOpen()).toBe(false);
  } finally {
    view.unmount();
  }
});
