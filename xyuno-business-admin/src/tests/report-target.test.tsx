import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect, vi } from "vitest";
const reads = vi.hoisted(() => vi.fn());
vi.mock("../live/infra/resource", () => ({ useResourceRead: reads }));
vi.mock("@tanstack/react-router", () => ({ Link: ({children}: {children: React.ReactNode}) => <a>{children}</a> }));
import { ReportTarget } from "../live/domains/workflows/report-target";
describe("举报对象读回", () => {
  it("按发布编号和被举报账号读取，不使用举报人", () => {
    reads.mockImplementation((path: string) => ({data: path.includes("publications") ? {id:"publication",status:"withdrawn",account_id:"author"} : {id:"author",tenant_id:"tenant",product_status:"suspended"},refresh:vi.fn()}));
    const html = renderToStaticMarkup(<ReportTarget order={{id:"order",tenant_id:"tenant",account_id:"reporter",evidence:{target_type:"publication",target_id:"publication",target_account_id:"author"}}} />);
    expect(reads.mock.calls.map(call => call[0])).toEqual(["product/publications/publication?statuses=published,withdrawn","product/accounts/author"]);

    expect(html).toContain("审核状态");
    reads.mockClear();
  });
  it("读取失败不能显示成功或独立处置入口", () => {
    reads.mockReturnValue({error:"无权访问",refresh:vi.fn()});
    const html = renderToStaticMarkup(<ReportTarget order={{evidence:{target_type:"publication",target_id:"p",target_account_id:"a"}}} />);
    expect(html).toContain("状态未确认：无权访问");
    expect(html).not.toContain("查看作品与独立处置");
  });
});
