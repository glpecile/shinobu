import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, expect, mock, test } from 'bun:test';
import type { ReactNode } from 'react';

GlobalRegistrator.register();
afterAll(() => GlobalRegistrator.unregister());
const { act, cleanup, fireEvent, render } = await import('@testing-library/react');

type Children = { children: ReactNode };
const Box = ({ children }: Children) => <div>{children}</div>;
mock.module('react-native', () => ({ View: Box, Text: Box }));
mock.module('@/lib/haptics', () => ({ haptics: { selection: () => {} } }));
let fontScale = 1;
mock.module('@/lib/window-dimensions', () => ({ useWindowDimensions: () => ({ fontScale }) }));
mock.module('@/components/presstable', () => ({
  PresstableScale: ({
    children,
    onPress,
    style,
  }: Children & { onPress: () => void; style?: { width: number } }) => (
    <button onClick={onPress} style={style}>
      {children}
    </button>
  ),
}));

type RailProps = Children & {
  contentOffset: { x: number };
  onLayout: (event: { nativeEvent: { layout: { width: number } } }) => void;
};
let layout: RailProps['onLayout'];
function Rail({ children, contentOffset, onLayout }: RailProps) {
  layout = onLayout;
  return (
    <div data-testid="rail" data-offset={contentOffset.x}>
      {children}
    </div>
  );
}
Rail.Content = Box;
mock.module('@/components/rail', () => ({ Rail }));

const { PreviewPicker } = await import('./preview-picker');

afterEach(() => {
  cleanup();
  fontScale = 1;
});

test('a reopened icon rail reveals the selection without moving under a tap', () => {
  const select = mock(() => {});
  function picker(index?: number) {
    return (
      <PreviewPicker
        label="Preview"
        value={String(index)}
        initialScrollIndex={index}
        onSelect={select}
      >
        {Array.from({ length: 7 }, (_, i) => (
          <PreviewPicker.Option key={i} value={String(i)}>
            {i}
          </PreviewPicker.Option>
        ))}
      </PreviewPicker>
    );
  }
  const ui = render(picker(6));
  function offset(width: number) {
    act(() => layout({ nativeEvent: { layout: { width } } }));
    return Number(ui.getByTestId('rail').dataset.offset);
  }
  const end = 7 * 84 + 6 * 10 - 300;
  expect(offset(300)).toBe(end);
  expect(ui.getByText('6').style.width).toBe('84px');
  fireEvent.click(ui.getByText('6'));
  expect(select).not.toHaveBeenCalled();
  fireEvent.click(ui.getByText('4'));
  expect(select).toHaveBeenCalledWith('4');
  ui.rerender(picker(4));
  expect(offset(300)).toBe(end);
  ui.rerender(<></>);
  ui.rerender(picker(4));
  expect(offset(300)).toBe(4 * (84 + 10) + 84 / 2 - 300 / 2);
  expect(offset(900)).toBe(0);
  ui.rerender(picker());
  expect(ui.queryByTestId('rail')).toBeNull();
  expect(ui.getByText('0').style.width).toBe('');
});

test('icon rail options widen with a large font scale', () => {
  fontScale = 1.5;
  const ui = render(
    <PreviewPicker label="Preview" value="6" initialScrollIndex={6} onSelect={() => {}}>
      {Array.from({ length: 7 }, (_, i) => (
        <PreviewPicker.Option key={i} value={String(i)}>
          {i}
        </PreviewPicker.Option>
      ))}
    </PreviewPicker>,
  );
  act(() => layout({ nativeEvent: { layout: { width: 300 } } }));
  expect(ui.getByText('0').style.width).toBe('126px');
  expect(Number(ui.getByTestId('rail').dataset.offset)).toBe(7 * 126 + 6 * 10 - 300);
});
