import type { PresentationDiagnostic } from './role-presentation.mjs';
export function xyunoWorkSelector(workId: string): string;
export function compileAuthorCss(source: string, workId?: string): { cssA: string; cssB: string; diagnostics: PresentationDiagnostic[] };
