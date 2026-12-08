import type { ReactNode } from 'react';

/** Native stacks animate their own pushes. */
export function PageEnter({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
