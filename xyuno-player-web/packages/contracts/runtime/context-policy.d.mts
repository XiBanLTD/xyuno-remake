export interface ContextPolicy {
  compressionTrigger: number;
  compressionTarget: number;
  recentTurns: number;
  recentMessages?: number;
  maxInput?: number;
  summaryTrigger?: number;
}
export const DEFAULT_CONTEXT_POLICY: Readonly<ContextPolicy>;
export const CHAT_INPUT_LIMIT: 800;
export function validateContextPolicy(value?: unknown): ContextPolicy;
export type CompressionPolicy = Pick<ContextPolicy, 'compressionTrigger' | 'compressionTarget' | 'recentTurns'>;
export function compressionPolicyError(value?: unknown): string;
export function contextPolicy(snapshot?: unknown, modelPolicy?: CompressionPolicy): ContextPolicy;
