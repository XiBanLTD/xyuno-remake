export type RiskLevel = "R0" | "R1" | "R2" | "R3" | "R4";
export type RiskCategory =
  | "sexual"
  | "minor"
  | "political"
  | "violence"
  | "terrorism"
  | "self_harm"
  | "violence_or_terrorism"
  | "other"
  | "unmapped";

export interface ModerationAssessment {
  level: RiskLevel | null;
  categories?: readonly RiskCategory[];
}

export type ModerationScene = "private_chat" | "private_draft" | "public_work" | "external_delivery";

export interface ModerationRoute extends ModerationAssessment {
  categories: RiskCategory[];
  coverage: "complete" | "partial" | "undetermined";
  action: "allow" | "safe_response" | "block" | "hold" | "await_final_review" | "isolate" | "private_only";
  review: "none" | "standard" | "focused" | "priority" | "restricted" | "await_detection";
}
