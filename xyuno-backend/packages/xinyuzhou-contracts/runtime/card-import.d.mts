export const CARD_JSON_LIMIT: number;
export const CARD_FILE_LIMIT: number;
export class CardImportError extends Error {
  code: string;
  kind: 'invalid' | 'payload_too_large';
}
export interface CardImportReport {
  source: string;
  stats: { warnings: number; dropped: number; markup: number; sourceBytes?: number };
  warnings: { code: string; field?: string; detail: string }[];
  dropped: { code: string; field?: string; detail: string }[];
  fields: Record<string, { sourceUnits: number }>;
  placementOptions: never[];
  stories?: string;
}
export function readCardSource(bytes: Buffer): string;
export function plainText(value: unknown): { text: string; markup: boolean };
export function importCard(source: string, options?: { tier?: 'standard' | 'extended' }): {
  work: { kind: 'character'; name: string; content: Record<string, unknown> };
  report: CardImportReport;
};
