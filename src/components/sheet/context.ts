import { createContext } from 'react';

export const SheetCloseContext = createContext<(() => void) | null>(null);

/** The id of the open web sheet's title, for the dialog's `aria-labelledby`. */
export const SheetTitleIdContext = createContext<string | undefined>(undefined);
