import { Link } from "@tanstack/react-router";
import { ListPanel } from "@xinyuzhou/admin-ui";
import { Badge, Icon } from "@/components/shared/ui";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

function SettingsLink() {
  return <Button variant="outline" size="sm" asChild>
    <Link to="/$module" params={{ module: "audit-settings" }} search={{}}>查看接入设置</Link>
  </Button>;
}

function AuditRecords({ kind, icon, description, columns }: {
  kind: string; icon: string; description: string; columns: string[];
}) {
  return <ListPanel label={`${kind}记录`}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <Badge>尚未接入</Badge>
      <SettingsLink />
    </div>
    <div className="overflow-hidden rounded-lg border">
      <Table aria-label={`${kind}记录`}>
        <TableHeader className="bg-muted/65"><TableRow>
          {columns.map(column => <TableHead key={column} className="whitespace-nowrap">{column}</TableHead>)}
        </TableRow></TableHeader>
        <TableBody><TableRow className="hover:bg-transparent"><TableCell colSpan={columns.length}>
          <div role="status" className="mx-auto flex min-h-64 max-w-lg flex-col items-center justify-center gap-3 px-3 py-10 text-center">
            <span className="rounded-full bg-muted p-3 text-muted-foreground"><Icon name={icon} /></span>
            <p className="font-medium">暂无可展示的{kind}记录</p>
            <p className="text-sm leading-6 text-muted-foreground">{description}</p>
            <p className="text-xs leading-5 text-muted-foreground">尚未接入检测结果与历史同步，当前状态不代表内容已通过审核。</p>
          </div>
        </TableCell></TableRow></TableBody>
      </Table>
    </div>
  </ListPanel>;
}

export function CardAuditsPage() {
  return <AuditRecords kind="卡片审计" icon="file-check"
    description="在这里查看卡片内容的检测结果、风险标签与审计记录。检测渠道接入并同步结果后，才能查询真实记录。"
    columns={["卡片", "所属用户", "检测渠道", "检测结果", "风险标签", "检测时间"]} />;
}

export function ConversationAuditsPage() {
  return <AuditRecords kind="用户对话审计" icon="message-search"
    description="在这里查看用户对话的检测结果，并按用户、会话与消息追溯风险来源。对话审计数据尚未接入。"
    columns={["用户", "会话 / 消息", "检测渠道", "检测结果", "风险标签", "检测时间"]} />;
}

export function UserSafetyPage() {
  return <>
    <div className="grid gap-4 sm:grid-cols-3">
      {["已分析用户", "待关注用户", "风险事件"].map(label => <ListPanel key={label} label={label}>
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-2xl font-semibold">—<span className="sr-only">暂无数据</span></p>
        <p className="text-xs text-muted-foreground">等待审计数据接入</p>
      </ListPanel>)}
    </div>
    <ListPanel label="用户安全分析">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">用户风险概览</h2><SettingsLink /></div>
      <div role="status" className="flex min-h-64 flex-col items-center justify-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
        <span className="rounded-full bg-muted p-3 text-muted-foreground"><Icon name="user-shield" /></span>
        <p className="font-medium">尚未生成用户安全分析</p>
        <p className="max-w-lg text-sm leading-6 text-muted-foreground">用户安全分析需要关联真实卡片与对话审计记录。当前尚无可用的审计数据和分析结果，无法判断用户风险。</p>
      </div>
    </ListPanel>
  </>;
}

export function AuditSettingsPage() {
  return <>
    <ListPanel label="安全审计渠道">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">检测渠道</h2><Badge>尚未接入</Badge>
      </header>
      <div className="rounded-lg border p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-3"><Icon name="shield-search" /><h3 className="font-medium">阿里云内容安全</h3><Badge>待接入</Badge></div>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">计划使用阿里云检测卡片与对话内容，并同步历史检测结果。当前页面仅展示接入规划，尚不能配置、启用渠道或发起同步。</p>
        <dl className="admin-form mt-5 grid gap-4 text-sm">
          <div className="admin-form-field"><dt className="font-medium">检测能力</dt><dd className="admin-form-control leading-6 text-muted-foreground">多模态内容检测（MultiModalGuard），尚未接入本系统审计记录。</dd></div>
          <div className="admin-form-field"><dt className="font-medium">历史结果同步</dt><dd className="admin-form-control leading-6 text-muted-foreground">计划通过 GetScanResult（ResourceType=multiModal）读取历史检测结果；当前尚未建立同步任务。</dd></div>
          <div className="admin-form-field"><dt className="font-medium">接入状态</dt><dd className="admin-form-control leading-6 text-muted-foreground">本系统尚无渠道配置、凭据保存与连接验证能力。</dd></div>
          <div className="admin-form-field"><dt className="font-medium">最近同步</dt><dd className="admin-form-control text-muted-foreground">—（尚未接入）</dd></div>
        </dl>
      </div>
    </ListPanel>
    <ListPanel label="接入准备">
      <h2 className="font-semibold">接入准备</h2>
      <p className="text-sm leading-6 text-muted-foreground">启用前需完成服务端渠道配置与凭据管理、检测结果保存、历史同步，以及卡片、会话和用户的关联。其他检测渠道可在后续按需接入。</p>
      <p className="text-sm leading-6 text-muted-foreground">接入完成并核实数据范围后，卡片审计、用户对话审计与用户安全分析才能展示真实结果。</p>
    </ListPanel>
  </>;
}
