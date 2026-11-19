import { type SVGProps } from 'react'
import { cn } from '@/lib/utils'
import { ThemePreview } from './theme-preview'

export function IconThemeSystem({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <>
      <ThemePreview theme='light' className={cn('[@media(prefers-color-scheme:dark)]:hidden', className)} {...props} />
      <ThemePreview theme='dark' className={cn('hidden [@media(prefers-color-scheme:dark)]:block', className)} {...props} />
    </>
  )
}
