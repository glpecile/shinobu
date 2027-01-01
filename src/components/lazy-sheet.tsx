import { type ComponentType, lazy, type ReactNode, Suspense, useState } from 'react';
import { View, type ViewInstance } from 'react-native';
import { ErrorBoundary } from 'react-error-boundary';

import { Sheet } from '@/components/sheet';
import { SheetHostContext } from '@/components/sheet/context';
import { SheetHeader } from '@/components/sheet-header';
import { isStaleBundleError, reloadOnStaleBundle } from '@/lib/stale-bundle';
import { toast } from '@/lib/toast';

const PENDING_DELAY_MS = 500;

/** Runs once, on the first of these events, before the page handles that event. */
function onNextInput(types: readonly string[], run: () => void) {
  function handle() {
    for (const type of types) document.removeEventListener(type, handle, true);
    run();
  }
  for (const type of types) document.addEventListener(type, handle, true);
}

/** Web only. Loads a chunk on the page's first hover, touch or focus. */
export function preloadOnFirstInput(load: () => Promise<unknown>) {
  if (typeof document === 'undefined') return;
  onNextInput(['pointerover', 'focusin'], () => void load().catch(() => {}));
}

function focusFirstControl(view: ViewInstance | null) {
  const element = view as unknown as HTMLElement | null;
  element?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
}

interface ShellProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
}

const NoShell = ({ children }: ShellProps) => children;

function PendingShell({ open, onClose, children }: ShellProps) {
  return (
    <Sheet onClose={onClose} open={open}>
      <SheetHostContext.Provider value>
        <Suspense
          fallback={
            <SheetHeader>
              <SheetHeader.Content>
                <SheetHeader.Title>Loading…</SheetHeader.Title>
              </SheetHeader.Content>
            </SheetHeader>
          }
        >
          <View ref={focusFirstControl}>{children}</View>
        </Suspense>
      </SheetHostContext.Provider>
    </Sheet>
  );
}

/**
 * Web only. A sheet in its own chunk, which loads on the page's first hover, touch or focus.
 * If the chunk does not load, the sheet closes with a toast, and the next open loads it again.
 * A stale chunk reloads the page. If the page stays, the next input closes the sheet.
 */
export function lazySheet<Props extends { open: boolean; onClose: () => void }>(
  load: () => Promise<ComponentType<Props>>,
) {
  let loaded: ComponentType<Props> | undefined;
  const loadContent = async () => (loaded = await load());
  preloadOnFirstInput(loadContent);

  function createChunk() {
    if (loaded != null) return { Shell: NoShell, Content: loaded, failed: false };
    const content = loadContent();
    const pending = new Promise((resolve) => setTimeout(resolve, PENDING_DELAY_MS));
    const chunk = {
      failed: false,
      Shell: lazy(() =>
        Promise.race([content.then(() => NoShell), pending.then(() => PendingShell)]).then(
          (shell) => ({ default: shell }),
        ),
      ),
      Content: lazy(() => content.then((component) => ({ default: component }))),
    };
    content.catch(() => (chunk.failed = true));
    return chunk;
  }

  return function LazySheet(props: Props) {
    const { open, onClose } = props;
    const [chunk, setChunk] = useState(() => (open ? createChunk() : null));
    const [wasOpen, setWasOpen] = useState(open);
    if (open !== wasOpen) setWasOpen(open);
    if (open && (chunk == null || (!wasOpen && chunk.failed))) setChunk(createChunk());
    if (chunk == null) return null;
    const { Shell, Content } = chunk;

    function reset() {
      setChunk(null);
      if (open) onClose();
    }

    function onError(error: unknown) {
      if (!isStaleBundleError(error)) return;
      if (open && reloadOnStaleBundle(error)) {
        onNextInput(['pointerdown', 'keydown', 'click'], reset);
        return;
      }
      reset();
      if (!open) return;
      toast.error(
        'Could not open this',
        navigator.onLine
          ? 'Reload the page, then try again.'
          : 'Check your connection, then try again.',
      );
    }

    return (
      <ErrorBoundary
        fallbackRender={({ error }) => {
          if (!isStaleBundleError(error)) throw error;
          return null;
        }}
        onError={onError}
      >
        <Suspense fallback={null}>
          <Shell onClose={onClose} open={open}>
            <Content {...props} />
          </Shell>
        </Suspense>
      </ErrorBoundary>
    );
  };
}
