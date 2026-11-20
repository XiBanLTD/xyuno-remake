import { type SVGProps } from 'react'
import { ThemePreview } from './theme-preview'

export function IconThemeLight(props: SVGProps<SVGSVGElement>) {
  return <ThemePreview theme='light' {...props} />
}
