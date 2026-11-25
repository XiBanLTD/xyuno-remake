import { useState, type ReactNode } from "react";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SelectControl } from "../select-control";
import { OnboardingSteps, type StepCompletion } from "./onboarding-steps";
import { ClientStepHelp } from "./client-help";
import { Field, selectClass } from "./views";

export type Capabilities = { diagnostics: boolean; certificate_issuing: boolean; certificate_import: boolean; certificate_generation?: boolean; reason?: string; ca_name?: string };
export type CertificateDelivery = { id:string; expires_at:string; status:"ready"|"expired"|"unavailable"; download_available:boolean; reason?:string };
export type CertificateGeneration = {allowed:boolean;reason?:string};
export function certificateDeliveryState(delivery?: CertificateDelivery) {
  const expired = !!delivery && (delivery.status === "expired" || Date.parse(delivery.expires_at) <= Date.now());
  const downloadable = !!delivery && !expired && delivery.status === "ready" && delivery.download_available;
  return {expired,downloadable,reason:expired ? "部署包已过期，当前证书状态仍保留。" : delivery?.reason || "当前账号不可下载此部署包。"};
}
export function ClientCertificate({ address, capabilities, busy, feedback, onClose, onUpload, onGenerate, onDownloadGenerated, delivery, generation, onDownloadCsr, completed }: {
  address: string; capabilities?: Capabilities; busy: boolean; feedback?: ReactNode; onClose: () => void; onDownloadCsr?: () => void; completed?: Partial<StepCompletion>;
  delivery?: CertificateDelivery; generation?:CertificateGeneration; onGenerate?: () => void; onDownloadGenerated?: () => void;
  onUpload: (body: { action: "issue" | "import"; purpose: "data" | "control"; pem: string }) => void;
}) {
  const [mode,setMode] = useState<"generate"|"upload">("generate");
  const [action, setAction] = useState<"issue" | "import">(capabilities?.certificate_issuing ? "issue" : "import");
  const [purpose,setPurpose] = useState<"data" | "control">("data");
  const [file, setFile] = useState<File>();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const deliveryState = certificateDeliveryState(delivery);
  const deliveryReady = deliveryState.downloadable;
  const generationAllowed = capabilities?.certificate_generation === true && generation?.allowed === true;
  const uploadAllowed = action === "issue" ? capabilities?.certificate_issuing : capabilities?.certificate_import;
  async function upload() {
    if (!file || busy || reading || !uploadAllowed) return;
    setReading(true); setError("");
    try {
      if (file.size > 32 * 1024) throw new Error("公开证书或 CSR 文件不能超过 32 KB。");
      const pem = await file.text();
      if (/-----BEGIN [^-]*PRIVATE KEY-----/.test(pem)) throw new Error("上传仅接受公开 CSR 或证书文件，不接受私钥。");
      if (action === "issue" && !/-----BEGIN (?:NEW )?CERTIFICATE REQUEST-----/.test(pem)) throw new Error("申请证书需要 CSR 文件。");
      if (action === "import" && !/-----BEGIN CERTIFICATE-----/.test(pem)) throw new Error("请选择 PEM 编码的公开证书文件（.pem/.crt）。");
      onUpload({ action, purpose, pem });
    } catch (reason) { setError(reason instanceof Error ? reason.message : "无法读取文件。"); }
    finally { setReading(false); }
  }
  return <GuardedDialog title={`证书 · ${address}`} dirty={mode === "upload" && !!file} busy={busy || reading} onClose={onClose}
    footer={mode === "generate"
      ? <Button disabled={busy || (!deliveryReady && (!generationAllowed || !onGenerate)) || (!!deliveryReady && !onDownloadGenerated)} onClick={() => deliveryReady ? onDownloadGenerated?.() : onGenerate?.()}>{busy ? "等待确认" : deliveryReady ? "下载部署包" : "生成并下载部署包"}</Button>
      : <Button disabled={!file || !uploadAllowed || busy || reading} onClick={() => void upload()}>{busy ? "等待确认" : reading ? "读取文件中" : action === "issue" ? "上传并申请证书" : "上传证书"}</Button>}>
    <OnboardingSteps current="certificates" completed={completed}/>
    <ClientStepHelp step="certificates"/>
    <Field title="证书准备方式"><SelectControl className={selectClass} disabled={busy || reading} value={mode} onValueChange={value => {setMode(value as "generate"|"upload");setFile(undefined);setError("");}}><option value="generate">后台生成</option><option value="upload">上传文件</option></SelectControl></Field>
    {mode === "generate" ? <section className="grid gap-2 text-sm" aria-label="后台生成证书">
      <p>分别生成业务通信与节点管理证书及独立私钥，完成后下载部署包。</p>
      {deliveryReady && delivery && <p className="text-muted-foreground">部署包可下载至 {new Date(delivery.expires_at).toLocaleString("zh-CN",{hour12:false})}。</p>}
      {delivery && !deliveryReady && <p className="text-muted-foreground">{deliveryState.reason}</p>}
      {!generationAllowed && !deliveryReady && <p role="status" className="text-muted-foreground">{!capabilities ? "后台生成能力尚未确认。" : capabilities.certificate_generation !== true ? capabilities.reason || "当前尚未启用后台生成证书。" : !generation ? "尚未确认此 Client 的证书生成状态。" : generation.reason || "当前证书状态不允许生成，请核实已部署身份。"}</p>}
    </section> : <>
      {onDownloadCsr && <div className="grid justify-items-start gap-2"><Button variant="outline" disabled={busy || reading} onClick={onDownloadCsr}>下载本机 CSR 生成脚本</Button><p className="text-sm text-muted-foreground">下载后使用 sh 脚本文件名 运行。</p></div>}
      <Field title="证书用途"><SelectControl className={selectClass} disabled={busy || reading} value={purpose} onValueChange={value => setPurpose(value as "data" | "control")}><option value="data">业务通信</option><option value="control">节点管理</option></SelectControl></Field>
      <Field title="文件类型"><SelectControl className={selectClass} disabled={busy || reading} value={action} onValueChange={value => {setAction(value as "issue" | "import");setFile(undefined);setError("");}}><option value="issue">CSR 证书申请文件</option><option value="import">已有证书</option></SelectControl></Field>
      {!uploadAllowed && <p role="status" className="text-sm text-muted-foreground">{capabilities?.reason || (action === "issue" ? "当前尚未配置证书签发服务。" : "证书导入暂不可用。")}</p>}
      <Field title={action === "issue" ? "CSR 文件" : "证书文件"}>
        <Input key={action} type="file" accept={action === "issue" ? ".csr,.pem" : ".pem,.crt,.cer"} disabled={busy || reading} onChange={event => {setFile(event.target.files?.[0]);setError("");}} />
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {file && <small className="text-muted-foreground">{(file.size / 1024).toFixed(1)} KB · {reading ? "正在读取" : "已选择"}</small>}
      </Field>
    </>}
    {feedback}
  </GuardedDialog>;
}
