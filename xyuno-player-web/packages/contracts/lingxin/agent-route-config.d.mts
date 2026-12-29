export type AgentStep = 'work' | 'state' | 'summary' | 'memory';
export interface AgentRouteConfig {
  dialoguePreset?: 'lumeow-v1' | 'original';
  lumeowTexts?: string[];
  messageLayout?: import('../runtime/lumeow-layout.mjs').MessageRow[];
  thinkingLevel?: string;
  panelTemplate?: {system:string;input:string};
  steps: AgentStep[];
  inputTemplate: string;
  texts?: Record<string, string>;
  compressionPolicy?: import('../runtime/context-policy.mjs').CompressionPolicy;
}
export function defaultAgentConfig(): AgentRouteConfig;
export const panelInputs:Record<string,string>;
export const defaultPanelTemplate:{system:string;input:string};
export function agentConfigError(value: unknown): string;
