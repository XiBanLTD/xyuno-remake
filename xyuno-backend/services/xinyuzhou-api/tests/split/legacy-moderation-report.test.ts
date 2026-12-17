import { test, expect } from "bun:test";
import {
  legacyModerationReport as report,
  parseLegacyModerationTemplates as parse,
} from "../../src/business/moderation/legacy-report.js";
const id = "12345678-1234-1234-1234-123456789012",
  load = async () => parse();
const segment = (length = 4, positions = [[0, 2]]) => ({
  start: 0,
  length,
  riskLevel: "high",
  labels: [{ label: "customized", positions }],
});
test("1212 defaults preserve 39 words and 21 intercepts and custom defaults", () => {
  expect(Object.keys(parse().rules)).toHaveLength(39);
  expect(Object.values(parse().intercept).filter(Boolean)).toHaveLength(21);
  expect(parse({ other: "替" }).intercept.other).toBe(true);
  expect(parse({ rules: { other: "替" }, intercept: {} }).intercept.other).toBe(
    false,
  );
});
test("5000 and cached 600 segments preserve code point offsets", async () => {
  for (const [service, limit] of [
    [undefined, 600],
    ["llm_response_moderation", 5000],
  ] as const) {
    const result = await report(
      {
        id,
        mode: "short-words",
        service,
        segments: [
          { start: 0, length: limit, riskLevel: "low" },
          { ...segment(Array.from("😀甲乙").length, [[1, 2]]), start: limit },
        ],
      },
      load,
    );
    expect(result.replacements).toEqual([
      { start: limit + 1, end: limit + 2, text: "xxxx" },
    ]);
    expect(result.outcome).toBe("replaced");
  }
});
test("strict overlap merges but adjacent positions remain distinct", async () => {
  expect(
    (
      await report(
        {
          id,
          mode: "short-words",
          segments: [
            segment(8, [
              [0, 3],
              [2, 4],
              [4, 5],
            ]),
          ],
        },
        load,
      )
    ).replacements,
  ).toEqual([
    { start: 0, end: 4, text: "xxxx" },
    { start: 4, end: 5, text: "xxxx" },
  ]);
});
test("missing mode and missing or invalid positions reject", async () => {
  expect((await report({ id, segments: [segment()] }, load)).outcome).toBe(
    "rejected",
  );
  for (const positions of [[], [[-1, 2]], [[1, 5]], [[2, 2]]])
    expect(
      (
        await report(
          { id, mode: "short-words", segments: [segment(4, positions)] },
          load,
        )
      ).outcome,
    ).toBe("rejected");
});
test("failure dominates without loading rules; low risk and disabled labels allow", async () => {
  const fail = async () => {
    throw Error("must not load");
  };
  expect(
    (
      await report(
        { id, segments: [{ ...segment(), failure: "provider" }] },
        fail,
      )
    ).outcome,
  ).toBe("error");
  expect(
    (
      await report(
        { id, segments: [{ start: 0, length: 2, riskLevel: "low" }] },
        fail,
      )
    ).outcome,
  ).toBe("allowed");
  expect(
    (
      await report(
        { id, segments: [{ ...segment(), labels: [{ label: "privacy_b" }] }] },
        load,
      )
    ).outcome,
  ).toBe("allowed");
});
test("invalid envelopes, offsets and position shapes reject", async () => {
  for (const body of [
    null,
    { id, segments: [] },
    { id: "bad", segments: [segment()] },
    { id, service: "bad", segments: [segment()] },
    { id, segments: [segment(), { ...segment(), start: 600 }] },
    { id, segments: [segment(601)] },
    { id, segments: [segment(4, [[0, 1.5]])] },
    {
      id,
      segments: Array.from({ length: 33 }, (_, i) => ({
        ...segment(600),
        start: i * 600,
      })),
    },
  ])
    await expect(report(body, load)).rejects.toThrow(
      "invalid_moderation_report",
    );
});
test("configuration errors propagate", async () => {
  await expect(
    report({ id, segments: [segment()] }, async () => {
      throw Error("storage unavailable");
    }),
  ).rejects.toThrow("storage unavailable");
});
