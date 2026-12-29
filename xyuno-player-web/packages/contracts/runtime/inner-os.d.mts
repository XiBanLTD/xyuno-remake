export const INNER_OS_LIMIT: 40;
export const INNER_OS_RULE: string;
export function conversationInnerOsEnabled(conversation?: any): boolean;
export function createInnerOsStream(options?: {hideState?: boolean}): { (chunk: string): string; finish(): string };
export function limitInnerOs(output?: string): string;
export function parseInnerOs(
  output?: string,
  enabled?: boolean,
  truncate?: boolean,
): { text: string; innerOs: string; malformed: boolean; rejected: boolean; changed: boolean };
export function stripInnerOs(output?: string): string;
