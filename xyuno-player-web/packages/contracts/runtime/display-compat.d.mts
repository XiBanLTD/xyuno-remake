import { compileAuthorCss } from './xyuno-author-css.mjs';
export const compileDisplayCss: typeof compileAuthorCss;
export function displayStyleSource(source?: string): string;
export function avatarFrame(source: string | undefined, side: 'char' | 'user'): {src:string;size:number;left:number;top:number} | undefined;
