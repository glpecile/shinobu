import { expect, test } from 'bun:test';

import { lint } from '../test/lint.ts';

test('a setter only ever called next to another setter is reported; separate branches, lone calls and passed setters are allowed', async () => {
  {
    const diagnostics = lint('one-state-per-phase', {
      'sheet.tsx': `
        import { useState } from 'react';
        export function Rail({ onMark }: { onMark: (id: string) => void }) {
          const [credit, setCredit] = useState<string | null>(null);
          const [open, setOpen] = useState(false);
          return (
            <>
              <button onClick={() => { setCredit('a'); setOpen(true); }} />
              <button onClick={() => setOpen(false)} />
              <button onClick={() => credit && onMark(credit)} />
            </>
          );
        }
      `,
    });
    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
      expect.stringContaining('`setCredit` is only ever called next to `setOpen`'),
    ]);
  }

  {
    const diagnostics = lint('one-state-per-phase', {
      'shell.tsx': `
        import { useState } from 'react';
        export function Shell({ tab, focused, onReady }: { tab: string; focused: boolean; onReady: (f: (v: string) => void) => void }) {
          const [lastTab, setLastTab] = useState(tab);
          const [pressed, setPressed] = useState(false);
          const [query, setQuery] = useState('');
          if (lastTab !== tab) setLastTab(tab);
          if (!focused) setPressed(false);
          onReady(setQuery);
          const [left, setLeft] = useState(0);
          const [right, setRight] = useState(0);
          const bump = () => (focused ? setLeft(left + 1) : setRight(right + 1));
          return <input onChange={(e) => { setQuery(e.target.value); setPressed(true); }} onBlur={bump} onFocus={() => setPressed(true)} value={query} />;
        }
      `,
    });
    expect(diagnostics).toEqual([]);
  }
});
