export const INNER_OS_LIMIT: 40;
export function limitInnerOs(output?: string): string;
export function parseInnerOs(
  output?: string,
  enabled?: boolean,
  truncate?: boolean,
): { text: string; innerOs: string; malformed: boolean; changed: boolean };
export function stripInnerOs(output?: string): string;
