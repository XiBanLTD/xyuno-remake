export interface ContextPolicy {
  compressionTrigger: number;
  compressionTarget: number;
  recentTurns: number;
}

export const DEFAULT_CONTEXT_POLICY: Readonly<ContextPolicy>;
export function validateContextPolicy(value?: unknown): ContextPolicy;
export function contextPolicy(snapshot?: unknown): ContextPolicy;
