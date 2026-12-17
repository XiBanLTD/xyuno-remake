import { expect, test } from "bun:test";
import { assessGuardrail, routeModeration } from "../../src/business/moderation/routing.js";
import type { ModerationAssessment } from "../../src/business/ports/moderation-routing.js";

const service = "query_security_check_pro";

test("private chat routes each level without routine human review", () => {
  const cases = [
    ["R0", "allow"], ["R1", "allow"], ["R2", "safe_response"],
    ["R3", "block"], ["R4", "isolate"], [null, "hold"],
  ] as const;
  for (const [level, action] of cases) {
    expect(routeModeration({ scene: "private_chat", assessments: [{ level }] })).toMatchObject({
      level, action, review: level === "R4" ? "restricted" : "none",
    });
  }
  expect(routeModeration({ scene: "private_chat", mode: "observe", assessments: [{ level: "R3" }] }).action)
    .toBe("allow");
  expect(routeModeration({ scene: "private_chat", mode: "observe", assessments: [{ level: "R4" }] }).action)
    .toBe("isolate");
  expect(routeModeration({ scene: "private_draft", assessments: [] })).toMatchObject({
    action: "private_only", coverage: "undetermined", review: "none",
  });
});

test("public and external delivery require final review and keep incomplete evidence distinct", () => {
  const cases = [
    ["R0", "await_final_review", "standard"], ["R1", "await_final_review", "standard"],
    ["R2", "hold", "focused"], ["R3", "block", "priority"],
    ["R4", "isolate", "restricted"], [null, "hold", "await_detection"],
  ] as const;
  for (const scene of ["public_work", "external_delivery"] as const) {
    for (const [level, action, review] of cases) {
      expect(routeModeration({ scene, assessments: [{ level }] })).toMatchObject({ level, action, review });
    }
    expect(routeModeration({ scene, assessments: [{ level: "R0" }, null] })).toMatchObject({
      level: null, coverage: "partial", action: "hold",
    });
    const assessments: ModerationAssessment[] = [
      { level: "R4", categories: ["minor", "sexual"] },
      { level: "R3", categories: ["sexual", "political"] },
      { level: null, categories: ["unmapped"] },
    ];
    expect(routeModeration({ scene, assessments })).toEqual({
      level: "R4", categories: ["minor", "sexual", "political", "unmapped"],
      coverage: "partial", action: "isolate", review: "restricted",
    });
  }
});

test("gateway keeps category aliases independent of severity and preserves composite labels", () => {
  expect(assessGuardrail({
    suggestion: "watch", risk_level: null,
    labels: ["色情", "Violence", "暴恐", "未成年人性风险", "political", "self_harm", "terrorism", "其他", "未成年人", "novel-code"],
  }, service)).toEqual({
    level: "R2",
    categories: ["sexual", "violence", "violence_or_terrorism", "minor", "political", "self_harm", "terrorism", "other", "unmapped"],
  });
  expect(assessGuardrail({ suggestion: "pass", risk_level: null, labels: ["暴恐"] }, "outside_gateway"))
    .toEqual({ level: null, categories: ["unmapped"] });
  expect(assessGuardrail({ suggestion: "pass", risk_level: "unknown", labels: [] }, service).level).toBeNull();
  for (const risk_level of ["R0", "R1", "R2", "R3"]) {
    expect(assessGuardrail({ suggestion: "unconfirmed", risk_level, labels: [] }, service).level).toBeNull();
  }
  expect(assessGuardrail({ suggestion: "unconfirmed", risk_level: "R4", labels: [] }, service).level).toBe("R4");
});
