import type { AgentRouteConfig } from './agent-route-config.mjs';
export const AGENT_ROLE_LIMIT: 30000;
export function measureAgentRole(work: unknown, options?: { template?: AgentRouteConfig; stream?: boolean; conversationOptions?: unknown }): {
  fullUsed: number; used: number; limit: number; templateUsed: number;
};
