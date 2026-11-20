import { describe, it, expect } from "vitest";
import { auditDay, auditRangeError } from "../api/audit";
import { licenseSummary } from "../features/workspace";
describe("board date accounting", () => {
  it("uses Shanghai dates at the UTC midnight boundary", () => {
    expect(auditDay(Date.parse("2026-11-17T16:00:00Z"))).toBe("2026-11-18");
    expect(auditDay(Date.parse("2026-11-17T15:59:59Z"))).toBe("2026-11-17");
  });
  it("rejects impossible dates, reversed periods and oversized windows", () => {
    expect(auditRangeError("2026-02-30", "2026-03-01")).not.toBe("");
    expect(auditRangeError("2026-11-19", "2026-11-18")).not.toBe("");
    expect(auditRangeError("2025-01-01", "2026-11-19")).not.toBe("");
    expect(auditRangeError("2024-02-29", "2024-02-29")).toBe("");
    expect(auditRangeError("2026-08-22", "2026-11-19")).toBe("");
  });
  it("keeps activation eligibility separate from binding and availability counts", () => {
    expect(
      licenseSummary([
        { biz_status: "available", status: "activated", binding_matches: true },
        { status: "bound", binding_matches: false },
        { status: "unknown" },
      ]).map((v) => v[1]),
    ).toEqual([1, 1, 1, 1]);
  });
});
