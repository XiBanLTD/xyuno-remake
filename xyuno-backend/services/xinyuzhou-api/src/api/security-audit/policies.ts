import type { GuardrailPolicies } from "../../business/moderation/policies.js";
import type { AdminRequest } from "../router.js";
import { BusinessError } from "../errors.js";
import { legacyAsync } from "../failures.js";

export function guardrailPolicyAdmin(service: GuardrailPolicies, input: AdminRequest) {
    return legacyAsync(async () => {
        const path = input.path.replace(/^\/admin\/v1\/product\/security-audit\/guardrail-policies/, "").replace(/\/$/, "");
        if (!path && input.method === "GET") return {items: await service.history(input.actor, Object.fromEntries(input.url.searchParams))};
        if (!path && input.method === "PATCH") return service.change(input.actor, input.body);
        if (path === "/rollback" && input.method === "POST") return service.change(input.actor, input.body, true);
        throw new BusinessError(404, "not_found", "防护策略接口不存在。");
    });
}
