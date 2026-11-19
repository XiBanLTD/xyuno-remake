import { type SVGProps } from 'react'
import { ThemePreview } from './theme-preview'

export function IconThemeDark(props: SVGProps<SVGSVGElement>) {
  return <ThemePreview theme='dark' {...props} />
}
