export type StatusStyleProposal = { ready: boolean; html: string; css: string; addedCss: string; problems: string[] };
export function proposeStatusStyles(source: string, currentCss: string, field: 'before' | 'after'): StatusStyleProposal;
export function proposeOpeningAliases(source: string, css: string): StatusStyleProposal;
