import * as React from 'react'
import { twMerge as cn } from 'tailwind-merge'
import { TableText } from './table-text'
import './table.css'

export const cardScroll = 'min-h-0 max-h-[min(18rem,60dvh)] overflow-auto'
export const cardTableScroll = cardScroll + ' [&>table>thead]:sticky [&>table>thead]:top-0 [&>table>thead]:z-10 [&>table>thead]:bg-muted'

function Table({ className, scrollWithinCard, ...props }: React.ComponentProps<'table'> & { scrollWithinCard?: boolean }) {
  return (
    <div
      data-slot='table-container'
      className={cn('relative w-full', scrollWithinCard ? cardTableScroll : 'overflow-x-auto')}
    >
      <table
        data-slot='table'
        className={cn('w-full caption-bottom text-sm', className)}
        {...props}
      />
    </div>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<'thead'>) {
  return (
    <thead
      data-slot='table-header'
      className={cn('bg-muted/65 [&_tr]:h-10 [&_tr]:border-b', className)}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<'tbody'>) {
  return (
    <tbody
      data-slot='table-body'
      className={cn('[&_tr:last-child]:border-0', className)}
      {...props}
    />
  )
}

function TableFooter({ className, ...props }: React.ComponentProps<'tfoot'>) {
  return (
    <tfoot
      data-slot='table-footer'
      className={cn(
        'border-t bg-muted/50 font-medium [&>tr]:last:border-b-0',
        className
      )}
      {...props}
    />
  )
}

function TableRow({ className, ...props }: React.ComponentProps<'tr'>) {
  return (
    <tr
      data-slot='table-row'
      className={cn(
        'h-12 border-b transition-colors hover:bg-muted/50 data-[state=selected]:bg-muted',
        className
      )}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<'th'>) {
  return (
    <th
      data-slot='table-head'
      className={cn(
        'h-10 px-2 text-start align-middle font-medium whitespace-nowrap text-muted-foreground *:[[role=checkbox]]:translate-y-0.5',
        className
      )}
      {...props}
    />
  )
}

function TableActions({ children }: { children: React.ReactNode }) {
  return <div className="admin-table-actions">{children}</div>
}

function TableCell({ className, children, ...props }: React.ComponentProps<'td'>) {
  return (
    <td
      data-slot='table-cell'
      className={cn(
        'p-2 align-middle *:[[role=checkbox]]:translate-y-0.5',
        className, 'whitespace-nowrap'
      )}
      {...props}
    >{typeof children === 'string' || typeof children === 'number' ? <TableText>{children}</TableText> : children}</td>
  )
}

function TableCaption({
  className,
  ...props
}: React.ComponentProps<'caption'>) {
  return (
    <caption
      data-slot='table-caption'
      className={cn('mt-4 text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
  TableActions,
  TableText,
}
