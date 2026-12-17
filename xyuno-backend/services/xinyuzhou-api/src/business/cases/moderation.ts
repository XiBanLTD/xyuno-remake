import type { CaseModeration, JsonObject } from "../ports/case-archive.js";
import { requireValue } from "../rules.js";
import { riskCategories, riskLevels, routeModeration } from "../moderation/routing.js";

/** Only the explicitly versioned evidence contract participates in routing. */
export function caseModeration(evidence: JsonObject): CaseModeration | undefined {
  if (!Object.hasOwn(evidence, "moderation")) return undefined;
  const raw = evidence.moderation;
  requireValue(raw && typeof raw === "object" && !Array.isArray(raw),
    "invalid_case_event", "审核分流证据无效。");
  const { schema_version, frozen_digest, policy_version, assessments, mode = "enforce" } = raw as JsonObject;
  requireValue(schema_version === 1 && typeof frozen_digest === "string" && /^[0-9a-f]{64}$/.test(frozen_digest)
    && typeof policy_version === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(policy_version)
    && (mode==="enforce" || mode==="observe") && Array.isArray(assessments) && assessments.length > 0 && assessments.length <= 256,
    "invalid_case_event", "审核分流证据必须包含冻结摘要、策略版本和应检项。");
  const items = assessments.map((assessment: unknown) => {
    if (assessment === null) return null;
    requireValue(assessment && typeof assessment === "object" && !Array.isArray(assessment),
      "invalid_case_event", "审核分流的检测结果无效。");
    const { level, categories } = assessment as JsonObject;
    const known = riskLevels.find(item => item === level);
    requireValue(level === null || known, "invalid_case_event", "审核分流的风险等级无效。");
    requireValue(Array.isArray(categories) && categories.length <= riskCategories.length &&
      categories.every(category => riskCategories.includes(category)),
      "invalid_case_event", "审核分流的风险类别无效。");
    return { level: known ?? null, categories };
  });
  return {
    frozen_digest, policy_version, mode,
    route: routeModeration({ scene: "public_work", assessments: items, mode }),
  };
}
