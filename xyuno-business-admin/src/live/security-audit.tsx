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

export function AuditDashboardPage() {
  return <>
    <ListPanel label="审计数据状态">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3"><h2 className="font-semibold">审计数据状态</h2><Badge>尚未接入</Badge></div>
        <SettingsLink />
      </div>
      <p className="text-sm leading-6 text-muted-foreground">本系统尚未接入检测渠道与审计结果，暂时无法统计审核量、风险和待处理事项。「—」表示暂无数据，不代表零风险或内容已通过审核。</p>
    </ListPanel>
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {[
        { label: "检测请求总量", value: "—", description: "最近30天 · 尚无检测统计" },
        { label: "检出风险", value: "—", description: "最近30天 · 不等同于已拦截" },
        { label: "待处理事项", value: "—", description: "尚未建立审计待处理队列" },
        { label: "检测服务", value: "未接入", description: "阿里云内容安全 · 待接入" },
      ].map(metric => <ListPanel key={metric.label} label={metric.label}>
        <h2 className="text-sm font-medium text-muted-foreground">{metric.label}</h2>
        <p className="text-2xl font-semibold tracking-tight">{metric.value}{metric.value === "—" && <span className="sr-only">暂无数据</span>}</p>
        <p className="text-xs leading-5 text-muted-foreground">{metric.description}</p>
      </ListPanel>)}
    </div>
    <ListPanel label="审计覆盖范围">
      <h2 className="font-semibold">审计覆盖范围</h2>
      <div className="grid gap-4 md:grid-cols-2">
        {[
          { module: "card-audits", title: "卡片审计", description: "查看卡片内容的检测结论、风险标签与审计记录。" },
          { module: "conversation-audits", title: "用户对话审计", description: "覆盖用户输入（Prompt）与模型输出，按用户、会话与消息追溯。" },
        ].map(item => <div key={item.module} className="flex min-w-0 flex-col gap-3 rounded-lg border p-4">
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-medium">{item.title}</h3><Badge>尚未接入</Badge></div>
          <p className="text-sm leading-6 text-muted-foreground">{item.description}</p>
          <dl className="grid grid-cols-2 gap-3 text-sm">
            <div><dt className="text-muted-foreground">覆盖率</dt><dd className="mt-1">—<span className="sr-only">暂无数据</span></dd></div>
            <div><dt className="text-muted-foreground">最近检测</dt><dd className="mt-1">—<span className="sr-only">暂无数据</span></dd></div>
          </dl>
          <Button variant="outline" size="sm" className="mt-auto self-start" asChild>
            <Link to="/$module" params={{ module: item.module }} search={{}}>查看{item.title}</Link>
          </Button>
        </div>)}
      </div>
      <p className="text-xs leading-5 text-muted-foreground">灵芯（lingxin）、千问等模型渠道的调用不代表已受到审计防护。卡片、用户输入与模型输出的实际检测范围，需在接入阿里云审计结果后核实。</p>
    </ListPanel>
    <ListPanel label="防护维度">
      <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">防护维度</h2><span className="text-xs text-muted-foreground">最近30天 · 等待检测数据</span></div>
      <div className="overflow-x-auto rounded-lg border">
        <Table aria-label="防护维度覆盖状态">
          <TableHeader className="bg-muted/65"><TableRow>
            <TableHead>检测维度</TableHead><TableHead>本系统状态</TableHead><TableHead className="text-right">请求数</TableHead><TableHead className="text-right">检出风险</TableHead>
          </TableRow></TableHeader>
          <TableBody>{["内容合规", "敏感数据", "提示词攻击", "恶意 URL", "模型幻觉"].map(dimension => <TableRow key={dimension}>
            <TableCell className="whitespace-nowrap font-medium">{dimension}</TableCell><TableCell><Badge>尚未接入</Badge></TableCell><TableCell className="text-right">—</TableCell><TableCell className="text-right">—</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>
      <p className="text-xs leading-5 text-muted-foreground">以上为待接入的防护范围。恶意 URL、模型幻觉为公测能力；模型幻觉检测还需提供参考内容。实际启用范围须在接入后确认。</p>
    </ListPanel>
    <div className="grid gap-4 lg:grid-cols-2">
      <ListPanel label="请求与风险趋势">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">请求与风险趋势</h2><span className="text-xs text-muted-foreground">最近30天</span></div>
        <div role="status" className="flex min-h-40 flex-col justify-center gap-2 rounded-lg bg-muted/30 p-5 text-center">
          <p className="text-sm font-medium">暂无可展示的趋势</p>
          <p className="text-sm leading-6 text-muted-foreground">检测结果与时间记录接入后，才能对比请求总量与检出风险的变化。</p>
        </div>
      </ListPanel>
      <ListPanel label="风险标签排行">
        <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-semibold">风险标签 TOP 5</h2>
          <Button variant="outline" size="sm" asChild><Link to="/$module" params={{ module: "user-safety" }} search={{}}>查看用户安全分析</Link></Button>
        </div>
        <div role="status" className="flex min-h-40 flex-col justify-center gap-2 rounded-lg bg-muted/30 p-5 text-center">
          <p className="text-sm font-medium">暂无风险标签排行</p>
          <p className="text-sm leading-6 text-muted-foreground">等待最近30天的真实风险标签与命中次数，当前无法识别主要风险或待关注用户。</p>
        </div>
      </ListPanel>
    </div>
    <ListPanel label="服务容量与数据同步">
      <h2 className="font-semibold">服务容量与数据同步</h2>
      <dl className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ["QPS 使用 / 容量", "— / —", "近24小时 · 容量数据尚未接入"],
          ["历史结果同步", "待接入", "尚未同步历史检测结果"],
          ["最近同步时间", "—", "尚未同步"],
          ["审计追溯", "待接入", "暂无法按卡片、消息与用户追溯"],
        ].map(([label, value, description]) => <div key={label} className="grid content-start gap-2 rounded-lg border p-4">
          <dt className="text-sm text-muted-foreground">{label}</dt><dd className="font-medium">{value}</dd><dd className="text-xs leading-5 text-muted-foreground">{description}</dd>
        </div>)}
      </dl>
      <p className="text-xs leading-5 text-muted-foreground">统计范围尚待接入后核实。阿里云检测统计仅计成功检测请求，不等同于全部业务调用；检出风险不代表已完成拦截或人工处置。</p>
    </ListPanel>
  </>;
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
