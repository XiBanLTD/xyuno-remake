import { expect, test, vi } from "vitest";
import { adminRequest } from "../live/infra/api";
import { readCustomerExport } from "../live/domains/accounts/controller";
import { decodeOperationList, readOperationPage } from "../live/shared/operations/list-api";
vi.mock("../live/infra/api", async original => ({
  ...await original<typeof import("../live/infra/api")>(),
  adminRequest: vi.fn(),
}));

test("successful HTTP payloads without a list or a stable record identity are rejected", async () => {
  for (const response of [{}, { items: {} }, { items: [null] }, { items: [{ name: "missing identity" }] }]) {
    vi.mocked(adminRequest).mockResolvedValueOnce(response);
    await expect(readOperationPage("admin", "accounts", "product/accounts", false))
      .rejects.toMatchObject({ code: "invalid_response", uncertain: false });
  }
});

test("list contracts preserve exact IDs, opaque cursors, page metadata and the legacy adapter", async () => {
  const row = { id: "9007199254740993123", amount: "900719925474099312345" };
  const response = { items: [row], next_cursor: "opaque/+=", total: 37, page: 2 };
  expect(decodeOperationList("earnings", response)).toEqual(response);
  vi.mocked(adminRequest).mockResolvedValueOnce({ items: [row], next_cursor: 31 });
  expect(await readOperationPage("old-admin", "earnings", "product/earnings", true)).toEqual({
    data: { items: [row], next_cursor: "31" },
    records: [{ ...row, can_open_work_order: false, can_create_work_order: false }],
  });
});

test("pagination metadata is never coerced into a valid empty or first page", () => {
  for (const metadata of [{ total: "5" }, { total: -1 }, { page: 0 }, { next_cursor: {} }]) {
    expect(() => decodeOperationList("accounts", { items: [], ...metadata })).toThrow("列表响应");
  }
  expect(decodeOperationList("accounts", { items: [], total: 0, page: 1, next_cursor: null }).items).toEqual([]);
});

test("prices use model identity and non-list billing/overview responses keep their contracts", async () => {
  expect(decodeOperationList("prices", { prices: [{ model: "model-1", unit_price: "1" }] }).items)
    .toEqual([{ model: "model-1", unit_price: "1" }]);
  for (const module of ["billing", "cdk"]) {
    const data = { wallet: { balance: "1" } };
    vi.mocked(adminRequest).mockResolvedValueOnce(data);
    expect(await readOperationPage("admin", module, "product/" + module, false)).toEqual({ data, records: [] });
  }
});


test("customer CSV export keeps filters, removes pagination and rejects incomplete export results", async () => {
  const exported = { filename: "客户.csv", csv: "id,name\n9007199254740993123,客户" };
  vi.mocked(adminRequest).mockResolvedValueOnce(exported);
  expect(await readCustomerExport("admin", false, {}, "active",
    "q=customer&page=3&cursor=old&limit=20&status=active", 20)).toEqual(exported);
  expect(adminRequest).toHaveBeenLastCalledWith("admin", "product/accounts/export?q=customer&limit=20&status=active");
  vi.mocked(adminRequest).mockResolvedValueOnce({ filename: "客户.csv" });
  await expect(readCustomerExport("admin", false, {}, "", "", 20))
    .rejects.toMatchObject({ code: "invalid_response", uncertain: false });
});
