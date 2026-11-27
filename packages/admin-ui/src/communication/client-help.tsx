import { useState, type ReactNode } from "react";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { onboardingOrder, onboardingSteps, type OnboardingStep } from "./onboarding-steps";

const Code = ({ children }: { children: ReactNode }) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{children}</code>;
const Block = ({ children }: { children: string }) => <pre className="overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed whitespace-pre">{children}</pre>;

const guides: Record<OnboardingStep, { summary: string; items: ReactNode[] }> = {
  configuration: {
    summary: "在管理端登记 Client 的网络地址和连接参数。",
    items: [
      <>IP 地址填写 Admin 能直接访问到的 Client 地址；服务端口是 Client 节点对外的 TLS 监听端口，默认 <Code>18443</Code>。</>,
      <>TLS 服务名称须与证书中的名称一致，默认 <Code>xyuno-client</Code>，后台生成证书时使用此名称。</>,
      <>保存后可点「检测连通性」，按 ICMP、TCP、TLS、应用分层显示结果。Client 节点尚未安装时，TCP 或 TLS 失败属预期，可继续下一步。</>,
    ],
  },
  certificates: {
    summary: "为 Client 准备业务通信与节点管理两份独立证书。",
    items: [
      <>默认选「后台生成」，点「生成并下载部署包」。部署包为 <Code>.tar.gz</Code>，含 <Code>data.key</Code>、<Code>control.key</Code>、对应证书与 CA、<Code>configure.sh</Code>，不含 CA 私钥和应用凭据。</>,
      <>部署包含私钥，请通过受保护通道传到 Client，不要转发到聊天或邮件。服务端只短期保留，到期时间以页面为准；有效期内原生成管理员可重新下载。</>,
      <>已联机或已启用的身份不能在这里重新生成，换证须走维护流程。</>,
      <>如需在 Client 本机生成私钥，选「上传文件」，下载 CSR 脚本后运行 <Code>sh ./脚本文件名</Code>，再上传 CSR 或已有公开证书。上传不接受私钥。</>,
    ],
  },
  installation: {
    summary: "在 Client 本机安装部署包并启动通信节点。",
    items: [
      <>把部署包解到受保护目录，私钥保持 <Code>0600</Code>：<Block>{"mkdir -m 700 -p /etc/xyuno-communication\ntar -xzf client-deployment-<编号>.tar.gz -C /etc/xyuno-communication"}</Block></>,
      <>设置实际参数后运行配置脚本，脚本会校验材料与权限并生成 <Code>communication-node.json</Code>：<Block>{"cd /etc/xyuno-communication\nMATERIAL_DIR=/etc/xyuno-communication \\\nCLIENT_INTERNAL_PORT=<Client 应用端口> \\\nCLIENT_OUTBOUND_PORT=<本机出站代理端口> \\\nTOKEN_FILE=<既有受保护服务凭据文件> \\\nsh ./configure.sh"}</Block></>,
      <>按脚本输出的命令启动节点。Client 须能访问部署包中的 Admin 控制地址，跨机部署不能使用 <Code>127.0.0.1</Code>。</>,
      <>回到本页点「检查控制节点联机」，30 秒内收到当前控制证书的心跳才算完成。这一步不验证数据端口和应用凭据。</>,
    ],
  },
  verification: {
    summary: "验证双方向实际通信后启用。",
    items: [
      <>点「测试通信」，管理端会对下发和回传两个方向分别测试数据证书、监听端口和应用凭据。</>,
      <>状态变为「通信测试通过」后点「启用」；两个方向都显示「已启用」才算接入完成。</>,
      <>出现「结果待核实」时，先点「核实结果」或「继续原操作」，不要重复提交测试或启用。</>,
    ],
  },
};

function StepGuide({ step }: { step: OnboardingStep }) {
  const guide = guides[step];
  return <div className="grid gap-2 text-sm">
    <p className="text-muted-foreground">{guide.summary}</p>
    <ol className="grid list-decimal gap-2 ps-5">{guide.items.map((item,index) => <li key={index} className="grid gap-2">{item}</li>)}</ol>
  </div>;
}

export function ClientStepHelp({ step }: { step: OnboardingStep }) {
  const [open,setOpen] = useState(false);
  return <Collapsible open={open} onOpenChange={setOpen} className="grid gap-2 rounded-md border p-3" aria-label="本步骤帮助">
    <div className="flex items-center justify-between gap-2">
      <span className="text-sm font-medium">{onboardingSteps[step]}帮助</span>
      <CollapsibleTrigger asChild><Button variant="link" size="sm" className="h-auto p-0">{open ? "收起" : "查看操作说明"}</Button></CollapsibleTrigger>
    </div>
    <CollapsibleContent><StepGuide step={step}/></CollapsibleContent>
  </Collapsible>;
}

export function ClientGuideDialog({ onClose }: { onClose: () => void }) {
  return <GuardedDialog wide title="Client 接入指引" description="先选择 Client 服务类别，再按顺序完成后续四个步骤。" onClose={onClose}>
    <div className="grid gap-5" aria-label="Client 接入指引">
      <section className="grid gap-2"><h3 className="font-medium">1. 服务类别</h3><p className="text-sm text-muted-foreground">点击「添加服务」，选择「Client 服务」后进入服务配置。</p></section>
      {onboardingOrder.map((step,index) => <section key={step} className="grid gap-2"><h3 className="font-medium">{index + 2}. {onboardingSteps[step]}</h3><StepGuide step={step}/></section>)}
    </div>
  </GuardedDialog>;
}
