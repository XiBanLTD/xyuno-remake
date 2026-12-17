import { createHash } from "node:crypto";
import type { ModelCatalogVersion } from "../ports/model-catalog.js";

type Scope = {
  tenant_id: string;
  node_ids: string[];
  configuration_ids: string[];
  capabilities: string[];
};

// Only immutable, validated releases enter this projection. Keep each configuration
// paired with its own capabilities, including [] for all configurations.
function grants(release?: ModelCatalogVersion) {
  return release?.action === "publish" ? (release.model.scopes as Scope[]) : [];
}

export function distribution(
  previous: ModelCatalogVersion | undefined,
  current: ModelCatalogVersion,
  active: ModelCatalogVersion[],
  sequence: string,
) {
  return distributionBatch(
    [...(previous ? [previous] : []), current],
    active,
    sequence,
  );
}

export function distributionBatch(
  releases: ModelCatalogVersion[],
  active: ModelCatalogVersion[],
  sequence: string,
) {
  const targets = new Map<string, { tenant_id: string; node_id: string }>();
  for (const scope of releases.flatMap((release) => grants(release))) {
    for (const node_id of scope.node_ids) {
      const target = { tenant_id: scope.tenant_id, node_id };
      targets.set(JSON.stringify(target), target);
    }
  }
  return Array.from(targets.values(), (target) => {
    const models = active.flatMap((release) => {
      const permissions = grants(release)
        .filter(
          (s) =>
            s.tenant_id === target.tenant_id &&
            s.node_ids.includes(target.node_id),
        )
        .map(({ configuration_ids, capabilities }) => ({
          configuration_ids,
          capabilities,
        }));
      if (!permissions.length) return [];
      const {
        id,
        display_name,
        provider_id,
        upstream_model,
        context_tokens,
        output_tokens,
        thinking_levels,
        pricing_ref,
        guardrail_policy_ref,
      } = release.model;
      return [
        {
          id,
          version: release.version,
          display_name,
          provider_id,
          upstream_model,
          context_tokens,
          output_tokens,
          thinking_levels,
          ...(release.model.thinking_level !== undefined ? { thinking_level: release.model.thinking_level } : {}),
          pricing_ref,
          guardrail_policy_ref,
          ...(id === "qwen3.7-plus" && provider_id === "lingxin" && upstream_model === "qwen3.7-plus"
            ? {}
            : { binding_digest: createHash("sha256")
                .update(JSON.stringify([provider_id, release.model.credential_ref]))
                .digest("hex") }),
          permissions,
        },
      ];
    });
    // Persist the exact bytes hashed, independent of JSONB key ordering.
    const payload = JSON.stringify({ ...target, sequence, models });
    return {
      ...target,
      payload,
      digest: createHash("sha256").update(payload).digest("hex"),
    };
  });
}
