import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const errorToast = mock();
mock.module('@/lib/toast', () => ({ toast: { error: errorToast } }));
const PageSheet = ({ open }: { open: boolean }) => (open ? <p>Loading</p> : null);
mock.module('@/components/sheet', () => ({ Sheet: PageSheet }));
const PageHeader = () => null;
PageHeader.Content = () => null;
PageHeader.Title = () => null;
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
  expect(await view.findByText('Loading')).toBeDefined();
  await act(async () => chunk.resolve(() => <p>Log</p>));
  expect(view.getByText('Log')).toBeDefined();
  expect(view.queryByText('Loading')).toBeNull();

  view.rerender(<Sheet key="next" onClose={() => {}} open />);
  expect(view.container.textContent).toBe('Log');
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
