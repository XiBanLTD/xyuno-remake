import { useState } from "react";
import { toast } from "sonner";
import { ListPanel } from "@xinyuzhou/admin-ui";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useResourceRead } from "../../infra/resource";
import { RequestNotification } from "../../shared/lists/request-notification";
import { ActionDialog } from "../../shared/action-dialog";
import type { FormSpec } from "../../shared/forms/model";
import { generalForm, handled, labelConfig, labelForm, labelsOf, promptSummary } from "./label-prompt-forms";
/** 安全审计 → 接入设置：玩家本轮输入通过检测但命中标签时，按标签追加给模型的提示（超级管理员）。 */
export function LabelPromptsPanel() {
  const { data, error, loading, refresh } = useResourceRead("product/guardrail-label-prompts");
  const [dialog, setDialog] = useState<FormSpec>();
  const config = data ? labelConfig(data) : undefined;
  return <ListPanel label="输入风控提示">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid gap-1">
        <h2 className="font-semibold">输入风控提示</h2>
        <p className="text-sm text-muted-foreground">玩家本轮输入通过检测、但检测结果带了标签时，按标签把这里写的提示追加到本轮请求的系统提示。命中的文字不会被替换，被拒绝的输入也不会送到模型。</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={!config || loading} onClick={() => config && setDialog(generalForm(config))}>编辑通用提示</Button>
        <Button size="sm" variant="outline" disabled={!config || loading} onClick={() => config && setDialog(labelForm(config))}>添加标签</Button>
      </div>
    </div>
    <RequestNotification message={error} retained={!!data} onRetry={refresh} />
    {config && <>
      <p className="text-sm" data-testid="general-prompt">通用提示：{config.general_prompt || "未设置"} <span className="text-muted-foreground">· 第 {config.revision} 版</span></p>
      <Table><TableHeader><TableRow><TableHead>标签</TableHead><TableHead>命中时</TableHead><TableHead>提示</TableHead><TableHead>操作</TableHead></TableRow></TableHeader>
        <TableBody>{labelsOf(config).map(label => <TableRow key={label}>
          <TableCell className="font-mono text-xs">{label}</TableCell>
          <TableCell>{handled(config, label) ? "处理" : "不处理"}{label in config.intercept ? "" : "（默认）"}</TableCell>
          <TableCell className="max-w-md truncate" title={promptSummary(config, label)}>{promptSummary(config, label)}</TableCell>
          <TableCell><Button size="sm" variant="outline" aria-label={`设置标签 ${label}`} onClick={() => setDialog(labelForm(config, label))}>设置</Button></TableCell>
        </TableRow>)}</TableBody></Table>
    </>}
    {dialog && <ActionDialog drawer spec={dialog} onClose={() => setDialog(undefined)}
      onSaved={() => { setDialog(undefined); toast.success("已保存：" + dialog.title); refresh(); }} />}
  </ListPanel>;
}
