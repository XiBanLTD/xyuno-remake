import type { FormEventHandler, ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { filterFields } from './list-toolbar';

// Query application and pagination stay with the caller.
export function FilterBar({ children, className, onSubmit }: {
  children: ReactNode;
  className?: string;
  onSubmit?: FormEventHandler<HTMLFormElement>;
}) {
  const classes = cn(filterFields, className);
  return onSubmit
    ? <form className={classes} onSubmit={onSubmit}>{children}</form>
    : <div className={classes}>{children}</div>;
}
