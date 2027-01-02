import { createContext } from 'react';

export const SheetCloseContext = createContext<(() => void) | null>(null);

/** The id of the open web sheet's title, for the dialog's `aria-labelledby`. */
export const SheetTitleIdContext = createContext<string | undefined>(undefined);

/** True inside a web sheet that waits for another sheet's chunk. That sheet then shows only its content. */
export const SheetHostContext = createContext(false);
