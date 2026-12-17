import { defaultShortWords } from "./legacy-defaults.js";
export const LEGACY_MODERATION_TEMPLATE_KEY = "input-moderation-short-words-v1";
const defaultPrompt =
  "本轮输入中的敏感内容已作概括处理。沿用替换后的称呼和描述，不猜测、不还原被隐去的细节，按角色设定自然回应。";
const intercepted = new Set([
  "political_n",
  "political_p",
  "political_a",
  "violent_extremist",
  "violent_extremists",
  "violent_incidents",
  "privacy_p",
  "pornographic_adult",
  "sexual_terms",
  "sexual_suggestive",
  "sexual_prompts",
  "violent_weapons",
  "violent_prompts",
  "contraband_drug",
  "contraband_gambling",
  "contraband_act",
  "contraband_entity",
  "inappropriate_discrimination",
  "inappropriate_profanity",
  "inappropriate_religion",
  "customized",
]);
export interface LegacyModerationTemplates {
  revision: number;
  rules: Record<string, string>;
  intercept: Record<string, boolean>;
  moderationPrompt: string;
}
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function parseLegacyModerationTemplates(
  stored: unknown = defaultShortWords,
  revision = 0,
): LegacyModerationTemplates {
  const value = stored ?? defaultShortWords;
  if (!object(value) || !object(value.rules ?? value))
    throw Error("invalid_rules");
  const rules = value.rules ?? value;
  if (!object(rules)) throw Error("invalid_rules");
  if (
    !Object.values(rules).every((v) => typeof v === "string") ||
    (value.intercept !== undefined &&
      (!object(value.intercept) ||
        !Object.values(value.intercept).every((v) => typeof v === "boolean")))
  )
    throw Error("invalid_rules");
  const configuredIntercept = value.intercept as
    Record<string, boolean> | undefined;
  const labels = new Set([
    ...Object.keys(defaultShortWords),
    ...Object.keys(rules),
    ...Object.keys(configuredIntercept ?? {}),
  ]);
  return {
    revision,
    rules: { ...rules } as Record<string, string>,
    intercept: Object.fromEntries(
      [...labels].map((label) => [
        label,
        configuredIntercept?.[label] ??
          (intercepted.has(label) ||
            (!value.intercept && !Object.hasOwn(defaultShortWords, label))),
      ]),
    ),
    moderationPrompt:
      typeof value.moderationPrompt === "string"
        ? value.moderationPrompt
        : defaultPrompt,
  };
}
interface Label {
  label?: string;
  positions?: number[][];
}
interface Segment {
  start: number;
  length: number;
  riskLevel?: string;
  failure?: string;
  labels: Label[];
}
export interface LegacyReplacement {
  start: number;
  end: number;
  text: string;
}
export function legacyReplacementPlan(
  segments: Segment[],
  rules: Record<string, string>,
  intercept: Record<string, boolean>,
): LegacyReplacement[] | null {
  const spans: LegacyReplacement[] = [];
  for (const segment of segments.filter((s) => s.riskLevel === "high")) {
    if (!segment.labels.length) return null;
    for (const hit of segment.labels) {
      if (!hit.label) return null;
      if (intercept[hit.label] !== true || hit.label === "nonLabel") continue;
      if (!Object.hasOwn(rules, hit.label) || !hit.positions?.length)
        return null;
      for (const [start, end] of hit.positions) {
        if (start < 0 || start >= end || end > segment.length) return null;
        spans.push({
          start: segment.start + start,
          end: segment.start + end,
          text: rules[hit.label]!,
        });
      }
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: LegacyReplacement[] = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
    else merged.push(span);
  }
  return merged;
}
// Browser observations are diagnostic only. This result never authorizes inference or penalties.
export async function legacyModerationReport(
  body: unknown,
  loadRules: () => Promise<LegacyModerationTemplates>,
) {
  const invalid = (): never => {
    throw Error("invalid_moderation_report");
  };
  if (
    !object(body) ||
    typeof body.id !== "string" ||
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(body.id) ||
    !Array.isArray(body.segments) ||
    !body.segments.length ||
    body.segments.length > 32
  )
    return invalid();
  const service = body.service ?? "chat_detection_pro";
  if (service !== "chat_detection_pro" && service !== "llm_response_moderation")
    return invalid();
  const limit = service === "llm_response_moderation" ? 5000 : 600;
  const rawSegments = body.segments;
  const segments: Segment[] = rawSegments.map((s: unknown, index: number) => {
    if (
      !object(s) ||
      s.start !== index * limit ||
      typeof s.length !== "number" ||
      !Number.isInteger(s.length) ||
      s.length < 1 ||
      s.length > limit ||
      (index < rawSegments.length - 1 && s.length !== limit)
    )
      return invalid();
    const riskLevel =
      typeof s.riskLevel === "string" &&
      ["none", "low", "medium", "high"].includes(s.riskLevel)
        ? s.riskLevel
        : undefined;
    const failure =
      typeof s.failure === "string" &&
      ["token", "provider", "transport", "invalid_response"].includes(s.failure)
        ? s.failure
        : undefined;
    if (!riskLevel && !failure) return invalid();
    if (
      (s.labels !== undefined && !Array.isArray(s.labels)) ||
      (Array.isArray(s.labels) && s.labels.length > 64)
    )
      return invalid();
    const labels = (Array.isArray(s.labels) ? s.labels : []).map(
      (v: unknown) => {
        if (
          !object(v) ||
          (v.positions !== undefined &&
            (!Array.isArray(v.positions) ||
              v.positions.length > limit ||
              !v.positions.every(
                (p: unknown) =>
                  Array.isArray(p) &&
                  p.length === 2 &&
                  p.every(Number.isSafeInteger),
              )))
        )
          return invalid();
        return {
          label:
            typeof v.label === "string" ? v.label.slice(0, 128) : undefined,
          positions: v.positions as number[][] | undefined,
        };
      },
    );
    return { start: s.start, length: s.length, riskLevel, failure, labels };
  });
  const failed = segments.some((s) => s.failure),
    high = segments.some((s) => s.riskLevel === "high");
  let replacements: LegacyReplacement[] | null = null;
  if (high && !failed) {
    const { rules, intercept } = await loadRules();
    replacements = legacyReplacementPlan(segments, rules, intercept);
  }
  const outcome = failed
    ? "error"
    : !high || replacements?.length === 0
      ? "allowed"
      : replacements && body.mode === "short-words"
        ? "replaced"
        : "rejected";
  return { ok: true as const, outcome, replacements };
}
