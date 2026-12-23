import type { ReactNode } from 'react';

export function Tooltip({ children }: {
  label: string;
  fill?: boolean;
  side?: 'right';
  children: ReactNode;
}) {
  return <>{children}</>;
}
