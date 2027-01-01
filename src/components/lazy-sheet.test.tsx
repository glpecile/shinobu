import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, test } from 'bun:test';
import { type PropsWithChildren, useState } from 'react';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const errorToast = mock();
mock.module('@/lib/toast', () => ({ toast: { error: errorToast } }));
const Slot = ({ children }: PropsWithChildren) => <div>{children}</div>;
mock.module('react-native', () => ({ Modal: Slot, ScrollView: Slot, View: Slot }));
const motion = { duration: () => motion, easing: () => motion, withCallback: () => motion };
mock.module('react-native-reanimated', () => ({
  FadeInDown: motion,
  FadeOutDown: motion,
  useReducedMotion: () => false,
}));
mock.module('react-native-worklets', () => ({ scheduleOnRN: () => {} }));
mock.module('@/lib/motion', () => ({
  DURATION: {},
  fadeIn: () => motion,
  fadeOut: () => motion,
}));
mock.module('@/lib/ipad-window', () => ({ subscribeWindowResize: () => () => {} }));
mock.module('@/components/rail', () => ({ RailFadeColor: Slot }));
mock.module('@/components/sheet/header', () => ({ SheetDismissHeader: Slot }));
let entered = 0;
mock.module('@/components/animated-view', () => ({
  AnimatedView: ({ children, entering }: PropsWithChildren<{ entering?: object }>) => {
    useState(() => (entered += entering == null ? 0 : 1));
    return <div>{children}</div>;
  },
}));
const { Sheet: WebSheet } = await import('@/components/sheet/index.web');
mock.module('@/components/sheet', () => ({ Sheet: WebSheet }));
const PageHeader = ({ children }: PropsWithChildren) => <header>{children}</header>;
PageHeader.Content = Slot;
PageHeader.Title = Slot;
mock.module('@/components/sheet-header', () => ({ SheetHeader: PageHeader }));
const reload = mock(() => false);
mock.module('@/lib/stale-bundle', () => ({
  isStaleBundleError: (error: Error) => error.name === 'AsyncRequireError',
  reloadOnStaleBundle: reload,
}));
const { act, render } = await import('@testing-library/react');
const { lazySheet } = await import('./lazy-sheet');

function chunkError() {
  const error = new Error('Loading module failed');
  error.name = 'AsyncRequireError';
  return error;
}

test('a failed chunk closes the sheet with a toast, and the next open loads it again', async () => {
  let loads = 0;
  let online = false;
  const onClose = mock();
  const Sheet = lazySheet<{ open: boolean; onClose: () => void }>(async () => {
    loads += 1;
    if (!online) throw chunkError();
    return ({ open }) => <p>{open ? 'Log' : 'Closed'}</p>;
  });
  const element = (open: boolean) => (
    <>
      <p>Page</p>
      <Sheet onClose={onClose} open={open} />
    </>
  );

  const view = await act(async () => render(element(false)));
  expect(loads).toBe(0);
  document.body.dispatchEvent(new Event('pointerover', { bubbles: true }));
  document.body.dispatchEvent(new Event('pointerover', { bubbles: true }));
  expect(loads).toBe(1);

  onClose.mockImplementation(() => view.rerender(element(false)));
  await act(async () => view.rerender(element(true)));
  expect(view.container.textContent).toBe('Page');
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(errorToast).toHaveBeenCalledTimes(1);
  expect(reload).toHaveBeenCalledTimes(1);

  online = true;
  await act(async () => view.rerender(element(true)));
  expect(view.container.textContent).toBe('PageLog');
});

test('a slow chunk shows the pending sheet until it loads', async () => {
  const chunk = Promise.withResolvers<() => React.ReactNode>();
  const Sheet = lazySheet<{ open: boolean; onClose: () => void }>(() => chunk.promise);
  const view = await act(async () => render(<Sheet onClose={() => {}} open />));
  expect(view.container.textContent).toBe('');
  expect(await view.findByText('Loading…', {}, { timeout: 5000 })).toBeDefined();
  await act(async () => chunk.resolve(() => <p>Log</p>));
  expect(view.getByText('Log')).toBeDefined();
  expect(view.queryByText('Loading…')).toBeNull();

  view.rerender(<Sheet key="next" onClose={() => {}} open />);
  expect(view.container.textContent).toBe('Log');
});

test('a slow chunk plays the enter motion once, and the next open plays it again', async () => {
  const chunk =
    Promise.withResolvers<(props: { open: boolean; onClose: () => void }) => React.ReactNode>();
  const Sheet = lazySheet<{ open: boolean; onClose: () => void }>(() => chunk.promise);
  entered = 0;
  const view = await act(async () => render(<Sheet onClose={() => {}} open />));
  await view.findByText('Loading…', {}, { timeout: 5000 });
  const once = entered;
  expect(once).toBeGreaterThan(0);

  await act(async () => chunk.resolve((props) => <WebSheet {...props}>Log</WebSheet>));
  expect(view.container.textContent).toBe('Log');
  expect(entered).toBe(once);

  await act(async () => view.rerender(<Sheet onClose={() => {}} open={false} />));
  await act(async () => view.rerender(<Sheet onClose={() => {}} open />));
  expect(entered).toBe(once * 2);
});

test('a chunk that fails after the user closes the sheet shows no toast and does not reload', async () => {
  errorToast.mockClear();
  reload.mockClear();
  const chunk = Promise.withResolvers<() => React.ReactNode>();
  const Sheet = lazySheet<{ open: boolean; onClose: () => void }>(() => chunk.promise);
  const view = await act(async () => render(<Sheet onClose={() => {}} open />));
  await act(async () => view.rerender(<Sheet onClose={() => {}} open={false} />));
  await act(async () => chunk.reject(chunkError()));
  expect(errorToast).not.toHaveBeenCalled();
  expect(reload).not.toHaveBeenCalled();
});

test('a chunk that fails after the user closes the pending sheet loads again on the next open', async () => {
  errorToast.mockClear();
  reload.mockClear();
  const chunk = Promise.withResolvers<never>();
  let loads = 0;
  const Sheet = lazySheet<{ open: boolean; onClose: () => void }>(() => {
    loads += 1;
    return loads === 1 ? chunk.promise : Promise.resolve(() => <p>Log</p>);
  });
  const view = await act(async () => render(<Sheet onClose={() => {}} open />));
  await view.findByText('Loading…', {}, { timeout: 5000 });
  await act(async () => view.rerender(<Sheet onClose={() => {}} open={false} />));
  await act(async () => chunk.reject(chunkError()));
  await act(async () => view.rerender(<Sheet onClose={() => {}} open />));

  expect(loads).toBe(2);
  expect(view.container.textContent).toBe('Log');
  expect(reload).not.toHaveBeenCalled();
  expect(errorToast).not.toHaveBeenCalled();
});

test('a page reload for a stale chunk leaves the sheet open for the new page', async () => {
  errorToast.mockClear();
  reload.mockReturnValueOnce(true);
  const onClose = mock();
  const Sheet = lazySheet<{ open: boolean; onClose: () => void }>(async () => {
    throw chunkError();
  });
  await act(async () => render(<Sheet onClose={onClose} open />));
  expect(onClose).not.toHaveBeenCalled();
  expect(errorToast).not.toHaveBeenCalled();
});

test('after the user stops the reload for a stale chunk, each tap tries again', async () => {
  errorToast.mockClear();
  reload.mockReturnValueOnce(true);
  let gone = true;
  let loads = 0;
  const Sheet = lazySheet<{ open: boolean; onClose: () => void }>(async () => {
    loads += 1;
    if (gone) throw chunkError();
    return ({ open }) => <p>{open ? 'Log' : 'Closed'}</p>;
  });
  function Page() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <button onClick={() => setOpen(true)}>Open</button>
        <Sheet onClose={() => setOpen(false)} open={open} />
      </>
    );
  }
  const view = await act(async () => render(<Page />));
  const button = view.getByText('Open');
  async function tap() {
    await act(async () => button.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await act(async () => button.click());
  }

  await tap();
  expect(loads).toBe(1);
  expect(errorToast).not.toHaveBeenCalled();

  await tap();
  expect(loads).toBe(2);
  expect(errorToast).toHaveBeenCalledTimes(1);

  gone = false;
  await tap();
  expect(loads).toBe(3);
  expect(view.container.textContent).toBe('OpenLog');
});
