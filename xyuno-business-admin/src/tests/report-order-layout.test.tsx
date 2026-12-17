import { renderToStaticMarkup } from "react-dom/server";
import { describe, it, expect } from "vitest";
import { ReportDecisionSummary } from "../live/domains/workflows/report-order-summary";
const base = {state:"completed", conclusion:"upheld", action:"hide_suspend", evidence:{target_id:"p",target_account_id:"a"},result:{action_results:[{action:"hide",target_id:"p",status:"applied"},{action:"suspend",target_id:"reporter",status:"applied"}]}};
describe("举报处理分项回执", () => {
  it("组合动作分别确认，错对象保留待核实", () => {
    const html = renderToStaticMarkup(<ReportDecisionSummary order={base}/>);
    expect(html.match(/回执确认已执行/g)).toHaveLength(1);
    expect(html).toContain("执行结果待核实");
  });
  it("结果未知不能由 applied 回执推断成功", () => {
    expect(renderToStaticMarkup(<ReportDecisionSummary order={{...base,state:"unknown"}}/>)).not.toContain("回执确认已执行");
  });
  it("未知动作不误认为驳回，未处罚不显示失败", () => {
    expect(renderToStaticMarkup(<ReportDecisionSummary order={{...base,action:"future"}}/>)).toContain("执行动作待核实");
    const html = renderToStaticMarkup(<ReportDecisionSummary order={{...base,action:"none",result:{action_results:[]}}}/>);
    expect(html).toContain("本次未执行处罚");
    expect(html).not.toContain("失败");
  });
});
