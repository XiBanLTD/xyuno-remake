import { useState, type ReactNode } from "react";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { OnboardingSteps } from "./onboarding-steps";
import { ClientStepHelp } from "./client-help";
import { Field } from "./views";

export type ClientIdentity = { id: string; address: string; description: string; control_version: number; port: number; servername: string; connect_timeout_ms: number; request_timeout_ms: number };
export type ClientConfiguration = {address:string;description:string;port:number;servername:string;connect_timeout_ms:number;request_timeout_ms:number;control_version?:number};
export function ClientEditor({ initial, busy, feedback, onClose, onSave }: {
  initial?: ClientIdentity; busy: boolean; feedback?: ReactNode; onClose: () => void;
  onSave: (body: ClientConfiguration) => void;
}) {
  const [baselineIdentity] = useState(initial);
  const [address, setAddress] = useState(initial?.address ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [port,setPort] = useState(String(initial?.port ?? 18443));
  const [servername,setServername] = useState(initial?.servername ?? "xyuno-client");
  const [connectTimeout,setConnectTimeout] = useState(String((initial?.connect_timeout_ms ?? 3000)/1000));
  const [requestTimeout,setRequestTimeout] = useState(String((initial?.request_timeout_ms ?? 10000)/1000));
  type ValidationField = "address" | "port" | "servername" | "connect" | "request";
  const [validation, setValidation] = useState<Partial<Record<ValidationField,string>>>({});
  const clearValidation = (field: ValidationField) => setValidation(previous => ({...previous,[field]:undefined}));
  const fieldError = (field: ValidationField) => validation[field] && <p role="alert" className="text-sm text-destructive">{validation[field]}</p>;
  const current = {address:address.trim(),description:description.trim(),port:Number(port),servername:servername.trim(),connect_timeout_ms:Math.round(Number(connectTimeout)*1000),request_timeout_ms:Math.round(Number(requestTimeout)*1000)};
  const baseline = {address:baselineIdentity?.address ?? "",description:baselineIdentity?.description ?? "",port:baselineIdentity?.port ?? 18443,servername:baselineIdentity?.servername ?? "xyuno-client",connect_timeout_ms:baselineIdentity?.connect_timeout_ms ?? 3000,request_timeout_ms:baselineIdentity?.request_timeout_ms ?? 10000};
  const dirty = JSON.stringify(current) !== JSON.stringify(baseline);
  const save = () => {
    const ip = address.trim();
    const ipv4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(ip) && ip.split('.').every(value => /^(0|[1-9]\d{0,2})$/.test(value) && Number(value) <= 255);
    let ipv6 = false;
    if (ip.includes(':')) {
      try { ipv6 = new URL(`https://[${ip}]/`).hostname.startsWith('['); } catch { ipv6 = false; }
    }
    if (!ipv4 && !ipv6) { setValidation({address:"请输入有效的 Client IP 地址。"}); return; }
    if (!Number.isInteger(current.port) || current.port < 1 || current.port > 65535) {setValidation({port:"服务端口应为 1–65535 的整数。"});return;}
    if (!servername.trim()) {setValidation({servername:"请填写证书中的 TLS 服务名称。"});return;}
    if (!(current.connect_timeout_ms >= 100 && current.connect_timeout_ms <= 10000)) {setValidation({connect:"连接超时应为 0.1–10 秒。"});return;}
    if (!(current.request_timeout_ms >= 100 && current.request_timeout_ms <= 120000)) {setValidation({request:"响应空闲超时应为 0.1–120 秒。"});return;}
    onSave({...current,...(baselineIdentity ? {control_version:baselineIdentity.control_version} : {})});
  };
  return <GuardedDialog wide title={initial ? "编辑服务配置" : "添加 Client 服务"} dirty={dirty} busy={busy} onClose={onClose}
    footer={<Button disabled={busy || !address.trim() || (!!initial && !dirty)} onClick={save}>{busy ? "等待确认" : initial ? "保存配置" : "保存并下一步"}</Button>}>
    {!initial && <div className="grid gap-2"><OnboardingSteps current="configuration"/><p className="text-sm text-muted-foreground">保存后准备证书、安装并测试启用。</p><ClientStepHelp step="configuration"/></div>}
    <fieldset className="grid gap-4" disabled={busy}>
      <Field title="IP 地址"><Input autoComplete="off" value={address} placeholder="例如 192.168.1.20" onChange={event => { setAddress(event.target.value); clearValidation("address"); }} />{fieldError("address")}</Field>
      <Field title="服务端口"><Input type="number" min={1} max={65535} step={1} value={port} onChange={event => {setPort(event.target.value);clearValidation("port");}} />{fieldError("port")}</Field>
      <Field title="TLS 服务名称"><Input value={servername} placeholder="证书中的服务域名" onChange={event => {setServername(event.target.value);clearValidation("servername");}} />{fieldError("servername")}</Field>
      <Field title="连接超时（秒）"><Input type="number" min={0.1} max={10} step={0.1} value={connectTimeout} onChange={event => {setConnectTimeout(event.target.value);clearValidation("connect");}} />{fieldError("connect")}</Field>
      <Field title="响应空闲超时（秒）"><Input type="number" min={0.1} max={120} step={0.1} value={requestTimeout} onChange={event => {setRequestTimeout(event.target.value);clearValidation("request");}} />{fieldError("request")}</Field>
      <Field title="说明"><Textarea maxLength={500} value={description} placeholder="可选，便于识别该 Client" onChange={event => setDescription(event.target.value)} /></Field>
    </fieldset>
    {feedback}
  </GuardedDialog>;
}
