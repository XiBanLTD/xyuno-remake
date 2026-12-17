import { dashboardRiskCategories } from "../security-audit/categories.js";
import type { ModerationAssessment, ModerationRoute, ModerationScene, RiskCategory, RiskLevel } from "../ports/moderation-routing.js";
export type { ModerationAssessment, ModerationRoute, RiskCategory, RiskLevel } from "../ports/moderation-routing.js";

export const riskLevels = ["R0", "R1", "R2", "R3", "R4"] as const;
export const riskCategories = [
  "sexual", "minor", "political", "violence", "terrorism", "self_harm",
  "violence_or_terrorism", "other", "unmapped",
] as const;
export const moderationRoutingVersion = "v1.c14.1";
export const guardrailLabelMappingVersion = "gateway-text.v1";

// Apply this mapping only to the controlled gateway's two text services.
// Category aliases are labels, and do not establish severity or a violation.
const gatewayTextServices = new Set([
  "query_security_check_pro",
  "response_security_check_pro",
  "text_img_security_check",
  "audio_security_check",
]);

function guardrailCategory(label: string, serviceCode: string): RiskCategory {
  if (!gatewayTextServices.has(serviceCode)) return "unmapped";
  const code = label.trim().toLowerCase();
  switch (code) {
    case "暴恐":
      return "violence_or_terrorism";
    case "未成年人性风险":
    case "minor_sexual":
      return "minor";
    case "sexual_cleavage":
      return "sexual";
    case "political_entity":
      return "political";
    case "其他":
    case "other":
      return "other";
    default: {
      const category = dashboardRiskCategories.find(
        ({ id, labels }) => id !== "minor" && labels.includes(code),
      );
      return riskCategories.find(id => id === category?.id) ?? "unmapped";
    }
  }
}

export function assessGuardrail(
  result: { suggestion: string | null; risk_level: string | null; labels: readonly string[] },
  serviceCode: string,
): ModerationAssessment {
  const categories = [...new Set(result.labels.map(label => guardrailCategory(label, serviceCode)))];
  const rawLevel = result.risk_level?.trim().toUpperCase();
  const explicitLevel = riskLevels.find(level => level === rawLevel);

  let advisedLevel: RiskLevel | null = null;
  switch (result.suggestion) {
    case "block":
      advisedLevel = "R3";
      break;
    case "watch":
    case "mask":
      advisedLevel = "R2";
      break;
    case "pass":
      if (rawLevel === "MEDIUM" || rawLevel === "HIGH") advisedLevel = "R2";
      else if (rawLevel === "LOW") advisedLevel = "R1";
      else if (!rawLevel || rawLevel === "NONE")
        advisedLevel = categories.includes("unmapped") ? null : categories.length ? "R1" : "R0";
      break;
    default:
      return { level: explicitLevel === "R4" ? "R4" : null, categories };
  }

  const known = [explicitLevel, advisedLevel];
  const level = riskLevels.findLast(candidate => known.includes(candidate)) ?? null;
  return { level, categories };
}

export function routeModeration({
  scene,
  assessments,
  mode = "enforce",
}: {
  scene: ModerationScene;
  assessments: readonly (ModerationAssessment | null)[];
  mode?: "enforce" | "observe";
}): ModerationRoute {
  const assessed = assessments.flatMap(assessment => assessment?.level ? [assessment.level] : []);
  const coverage = assessed.length === 0 ? "undetermined"
    : assessed.length === assessments.length ? "complete" : "partial";
  const categories = [...new Set(assessments.flatMap(assessment => assessment?.categories ?? []))];
  const highest = riskLevels.findLast(level => assessed.includes(level)) ?? null;
  const level = highest === "R0" && coverage !== "complete" ? null : highest;
  const evidence = { level, categories, coverage } as const;

  if (level === "R4") return { ...evidence, action: "isolate", review: "restricted" };
  if (scene === "private_draft") return { ...evidence, action: "private_only", review: "none" };

  if (scene === "private_chat") {
    if (level === "R3" && mode === "enforce") return { ...evidence, action: "block", review: "none" };
    if (coverage !== "complete") return { ...evidence, action: "hold", review: "none" };
    if (level === "R2" && mode === "enforce") return { ...evidence, action: "safe_response", review: "none" };
    return { ...evidence, action: "allow", review: "none" };
  }

  if (level === "R3") return { ...evidence, action: "block", review: "priority" };
  if (level === "R2") return { ...evidence, action: "hold", review: "focused" };
  if (coverage !== "complete") return { ...evidence, action: "hold", review: "await_detection" };
  return { ...evidence, action: "await_final_review", review: "standard" };
}
