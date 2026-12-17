import { BusinessError } from '../rules.js';
import type { ModerationService } from './service.js';

/** Resolve only references already present in the authorized, active Client view. */
export async function modelGuardrailView(
  actor: {role: string}, read: () => Promise<unknown>, moderation: ModerationService,
) {
  if (actor.role !== 'superadmin')
    throw new BusinessError('forbidden', 'permission_denied', '仅超级管理员可以查看模型防护关联。');
  const result = await read();
  if (!result || typeof result !== 'object') return result;
  const page = result as Record<string, unknown>;
  const distribution = page.distribution as {state?: string; models?: unknown[]} | undefined;
  if (distribution?.state !== 'active' || !Array.isArray(distribution.models)) return result;
  return {...page, distribution: {...distribution, models: distribution.models.map(value => {
    if (!value || typeof value !== 'object') return value;
    const model = value as Record<string, unknown>;
    return typeof model.guardrail_policy_ref === 'string' && model.guardrail_policy_ref
      ? {...model, guardrail_policy: moderation.describe(model.guardrail_policy_ref)} : model;
  })}};
}
