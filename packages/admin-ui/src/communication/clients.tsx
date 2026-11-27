import { useEffect, useRef, useState, type ReactNode } from "react";
import { DataTable, DeferredLoading, ListPage, useTableColumns } from "@xinyuzhou/admin-ui";
import { GuardedDialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCommunicationNotices } from "./request-notices";
import { ApiError, type AdminClient } from "./client";
import { OnboardingSteps, onboardingOrder, type OnboardingStep, type StepCompletion } from "./onboarding-steps";
import { ClientEditor } from "./client-editor";
import { ClientCertificate, type Capabilities, type CertificateDelivery, type CertificateGeneration, certificateDeliveryState } from "./client-certificate";
import { ClientDiagnostics, type Diagnostic } from "./client-diagnostics";
import { ClientGuideDialog, ClientStepHelp } from "./client-help";
import { AuthorizationDialog } from "./authorization";
import { root, time, useRead, type Profile, type Page } from "./model";
import { Pager, Table, certificateStatus } from "./views";

import { ModelConnections, type ModelClient } from "./model-connections";

const clientsRoot = root + "/clients";
type Certificate = { id: string; created_at: string; purpose: "data" | "control"; status: string; error?: string; certificate_ref: string; trust_ref: string; certificate: Profile["bindings"][number]["certificate"] };
type Link = { direction: string; connection_id: string; status: string; desired_revision: number | null; last_converged_revision: number | null; active_operation_id: string | null };
export type ManagedClient = { id: string; node_id: string; address: string; description: string; port: number; servername: string; candidate_port: number; certificate_delivery?: CertificateDelivery; certificate_generation?:CertificateGeneration; data_certificate_id?: string; control_certificate_id?: string; control_version: number; connect_timeout_ms: number; request_timeout_ms: number; updated_at: string; status: string; installation?: {ready:boolean;reason:string;observed_at:string|null;control_version:number;verification:"current-control-identity";data_plane_verified:false}; runs: {id: string; kind: string; created_at: string; children: {direction: string; revision?: number; operation_id?: string}[]}[]; authentication: {status: string; message: string}; diagnostics: Diagnostic[]; certificates: Certificate[]; links: Link[] };
type RequestKind = "create" | "update" | "diagnostic" | "certificate" | "generate" | "test" | "activate" | "reconcile" | "resume" | "restore";
type Pending = { key: string; path: string; kind: RequestKind; clientId?: string; body: Record<string, unknown> };
type View = { kind: "detail" | "edit" | "certificate"; id: string } | { kind: "create" };
const stateLabels: Record<string,string> = { draft:"待接入",ready:"已就绪",active:"已启用",converged:"已启用",passed:"通过",failed:"失败",unavailable:"不可用",unknown:"结果待核实",partial:"部分生效",checking:"检测中",preparing:"准备中",activating:"启用中",verifying:"验证中",verification_failed:"验证失败",issued:"已签发",imported:"已导入",pending:"待确认",pending_identity:"待配置证书",diagnosed:"已检测",testing:"通信测试中",tested:"通信测试通过",configured:"已配置",reachable:"可连接",unreachable:"无法连接",connected:"可连接",disconnected:"无法连接",enabled:"已启用",registered:"待检测",error:"异常" };
const stateLabel = (value: string) => stateLabels[value] ?? value;
const latest = <T,>(items: T[]) => items[0];
function connectionState(client: ManagedClient) {
  const diagnostic = latest(client.diagnostics);
  return diagnostic ? diagnostic.layers ? diagnostic.layers.tcp.status === "passed" ? "TCP 可连接" : diagnostic.layers.tcp.message : diagnostic.error || "检测结果未确认" : "尚未检测";
}
function certState(client: ManagedClient) {
  if (!client.certificates.length) return "未配置";
  return (["data","control"] as const).map(purpose => {
    const currentId = purpose === "data" ? client.data_certificate_id : client.control_certificate_id;
    const cert = client.certificates.find(cert => cert.id === currentId) ?? client.certificates.filter(cert => cert.purpose === purpose)[0];
    return `${purpose === "data" ? "数据" : "控制"}：${cert ? cert.status === "complete" ? certificateStatus(cert.certificate) : stateLabel(cert.status) : "未配置"}`;
  }).join("；");
}
export function clientStepCompletion(client: ManagedClient): StepCompletion {
  const configuration = client.control_version > 0;
  const certificate = (id?: string) => client.certificates.find(certificate => certificate.id === id && certificate.status === "complete")?.certificate;
  const data = certificate(client.data_certificate_id), control = certificate(client.control_certificate_id);
  const valid = (certificate: Certificate["certificate"]) => !!certificate && !certificate.revoked && Date.parse(certificate.not_before) <= Date.now() && Date.parse(certificate.not_after) > Date.now();
  const certificates = configuration && valid(data) && valid(control) && data!.fingerprint256 !== control!.fingerprint256;
  const installation = certificates && client.installation?.ready === true && client.installation.control_version === client.control_version;
  const verification = installation && ["business-to-client","client-to-business"].every(direction => client.links.some(link => link.direction === direction && link.status === "converged"));
  return {configuration,certificates,installation,verification};
}
function firstIncompleteStep(client: ManagedClient): OnboardingStep {
  const completion = clientStepCompletion(client);
  return onboardingOrder.find(step => !completion[step]) ?? "verification";
}
export function ClientsManager({ client, actor, app = "service", renderToolbar, modelClient }: {
  client: AdminClient; modelClient?: ModelClient; actor: string; app?: "business" | "service";
  renderToolbar?: (props: { columnEditor: ReactNode; refresh: () => void; loading: boolean; children: ReactNode }) => ReactNode;
}) {
  const storageKey = "client-onboarding:request:" + actor;
  const [pending,setPending] = useState<Pending | null>(() => JSON.parse(sessionStorage.getItem(storageKey) ?? "null"));
  // The Client whose connectivity check was started from the list; its result is shown in a dialog.
  const [diagnosing,setDiagnosing] = useState<string | null>(null);
  // The Client row whose "授权" was opened; the choice itself applies to the whole environment.
  const [authorizing,setAuthorizing] = useState<string | null>(null);
  const [busy,setBusy] = useState(false), [notFound,setNotFound] = useState(false);
  const {notify,recovered} = useCommunicationNotices();
  const [view,setView] = useState<View>(), [tick,setTick] = useState(0), [page,setPage] = useState(1), [search,setSearch] = useState(""), [status,setStatus] = useState("");
  const lock = useRef(false);
  const [modelCreate,setModelCreate] = useState(false);
  const [guide,setGuide] = useState(false);
  const [step,setStep] = useState<OnboardingStep>("configuration");
  const query = new URLSearchParams({page:String(page),page_size:"20",q:search,status});
  const list = useRead<Page<ManagedClient>>(client, clientsRoot + "?" + query,tick);
  const capabilities = useRead<Capabilities>(client,root + "/capabilities",tick);
  const selected = view && view.kind !== "create" ? view.id : undefined;
  const detail = useRead<ManagedClient>(client,selected ? clientsRoot + "/" + encodeURIComponent(selected) : null,tick);
  useEffect(() => {
    if (list.error) notify("读取 Client 列表",list.error,"list");
    else if (list.data && !list.busy) recovered("list");
  },[list.error,list.data,list.busy,notify,recovered]);
  useEffect(() => {
    if (capabilities.error) notify("读取接入能力",capabilities.error,"capabilities");
    else if (capabilities.data && !capabilities.busy) recovered("capabilities");
  },[capabilities.error,capabilities.data,capabilities.busy,notify,recovered]);
  useEffect(() => {
    if (!selected) return;
    const scope = "detail:"+selected;
    if (detail.error) notify("读取 Client 配置",detail.error,scope);
    else if (detail.data && !detail.busy) recovered(scope);
  },[selected,detail.error,detail.data,detail.busy,notify,recovered]);
  useEffect(() => {
    if (!selected || pending || view?.kind !== "detail") return;
    const timer = window.setInterval(() => setTick(value => value + 1),5000);
    return () => window.clearInterval(timer);
  },[selected,pending,view?.kind]);
  const refresh = () => setTick(value => value + 1);
  function clearPending() { sessionStorage.removeItem(storageKey); setPending(null); setNotFound(false); }
  async function execute(request: Pending, lookup = false) {
    if (lock.current) return;
    lock.current = true; setBusy(true); setNotFound(false);
    const operation = lookup ? "查询原请求" : ({create:"保存服务配置",update:"保存服务配置",diagnostic:"检测连通性",certificate:"处理证书",generate:"生成证书",test:"测试通信",activate:"启用配置",reconcile:"核实结果",resume:"继续原操作",restore:"恢复配置"} as const)[request.kind];
    try {
      const result = await client.request<ManagedClient & {error?: string; message?: string; readiness_error?: string; request_status?: string}>(lookup ? clientsRoot + "/requests/lookup?kind=" + request.kind : request.path,
        lookup ? undefined : request.body,undefined,{idempotency:request.key});
      if (["pending","unknown"].includes(result.request_status ?? "") || !Object.hasOwn(result,"address")) {
        notify(operation,result.error || result.message || "请求结果尚未确认，请查询原请求。");
        if (result.status === "failed" && !["pending","unknown"].includes(result.request_status ?? "")) clearPending();
        return;
      }
      const certificateResult = (request.kind === "certificate" || request.kind === "generate") ? result.certificates?.[0] : undefined;
      if (certificateResult && ["pending","unknown","failed"].includes(certificateResult.status)) {
        notify(operation,certificateResult.error || "证书处理结果尚未确认，请查询原请求。");
        if (certificateResult.status === "failed") {clearPending();refresh();}
        return;
      }
      if (request.kind === "diagnostic" && result.status === "unknown") {
        notify(operation,"检测结果尚未确认，请查询原请求。");
        return;
      }
      if (request.kind === "generate" && !result.certificate_delivery) {
        notify(operation,"尚未收到部署包记录，请查询原请求，避免重复生成。");
        return;
      }
      clearPending(); refresh();
      if (result.readiness_error) notify(operation,result.readiness_error); else recovered(operation);
      if (result.id || request.clientId) {
        if (request.kind === "create" || request.kind === "certificate" || request.kind === "generate") setStep("certificates");
        if (request.kind === "diagnostic" && (!view || view.kind === "create" || view.id !== result.id)) setStep(firstIncompleteStep(result));
        setView({kind:request.kind === "create" ? "certificate" : "detail",id:result.id || request.clientId!});
        if (request.kind === "generate" && result.certificate_delivery?.download_available) await downloadGenerated(result.id,result.certificate_delivery);
      } else setView(undefined);
    } catch (reason) {
      notify(operation,reason);
      if (lookup && reason instanceof ApiError && reason.status === 404) setNotFound(true);
      else if (!lookup && reason instanceof ApiError && !reason.uncertain && reason.status !== 401) clearPending();
      if (reason instanceof ApiError && reason.status === 409) refresh();
    } finally { lock.current=false; setBusy(false); }
  }
  function send(kind: RequestKind,path: string,body: Record<string,unknown>,clientId?: string) {
    if (pending || lock.current) return;
    const request = {kind,path,body,clientId,key:crypto.randomUUID()};
    try { sessionStorage.setItem(storageKey,JSON.stringify(request)); }
    catch { notify("保存待确认请求","浏览器无法保存待确认请求，请允许本页使用会话存储。"); return; }
    setPending(request); void execute(request);
  }
  function open(next: View) {
    if (pending || lock.current) return;
    if (next.kind === "detail") {
      const record = list.data?.items.find(item => item.id === next.id);
      if (record) setStep(firstIncompleteStep(record));
    }
    setView(next);
  }
  async function downloadGenerated(clientId: string, delivery: CertificateDelivery) {
    setBusy(true);
    try {
      const query = new URLSearchParams({file:"generated",delivery_id:delivery.id});
      const blob = await client.request<Blob>(clientsRoot+"/"+encodeURIComponent(clientId)+"/download?"+query,undefined,undefined,{format:"blob"});
      const url = URL.createObjectURL(blob), anchor = document.createElement("a");
      anchor.href=url;anchor.download="client-deployment-"+clientId+".tar.gz";anchor.click();URL.revokeObjectURL(url);
      recovered("下载证书部署包");
    } catch (reason) {notify("下载证书部署包",reason);}
    finally {setBusy(false);}
  }
  async function downloadBundle(file: "bundle" | "csr" | "installer" = "bundle") {
    if (!detail.data) return;
    setBusy(true);
    try {
      const blob = await client.request<Blob>(clientsRoot + "/" + detail.data.id + "/download?file="+file,undefined,undefined,{format:"blob"});
      const url = URL.createObjectURL(blob); const anchor = document.createElement("a"); anchor.href=url; anchor.download=detail.data.address+(file === "bundle" ? "-client-setup.json" : file === "csr" ? "-generate-csr.sh" : "-install.sh"); anchor.click(); URL.revokeObjectURL(url);
    } catch (reason) { notify("下载接入文件",reason); }
    finally { setBusy(false); }
  }
  async function download(cert: Certificate,file: "certificate" | "chain" | "ca") {
    setBusy(true);
    try {
      const blob = await client.request<Blob>(root + "/certificates/" + encodeURIComponent(cert.id) + "/download?file=" + file,undefined,undefined,{format:"blob"});
      const url = URL.createObjectURL(blob); const anchor = document.createElement("a");
      anchor.href=url; anchor.download=`${detail.data?.address ?? "client"}-${cert.purpose}-${file}.pem`; anchor.click(); URL.revokeObjectURL(url);
    } catch (reason) { notify("下载公开证书",reason); }
    finally { setBusy(false); }
  }
  const feedback = <>
    {pending && <div role="status" className="grid gap-2 text-sm"><p>{busy ? "正在处理，请等待结果。" : "请求结果尚未确认，请核实原请求。"}</p><div className="flex flex-wrap gap-2">
      <Button variant="outline" disabled={busy} onClick={() => void execute(pending,true)}>查询原请求</Button>
      {notFound && <Button variant="outline" disabled={busy} onClick={() => void execute(pending)}>原请求重送</Button>}
    </div></div>}
  </>;
  const columns = useTableColumns<ManagedClient>(app,"communication-clients",[
    {id:"address",header:"Client IP",fixed:true,cell:row => <button className="font-medium hover:underline" onClick={() => open({kind:"detail",id:row.id})}>{row.address}</button>},
    {id:"description",header:"说明",cell:row => row.description || "—"},
    {id:"connectivity",header:"连通状态",cell:connectionState},
    {id:"certificate",header:"证书状态",cell:certState},
    {id:"status",header:"接入状态",filter:{values:status ? [status]:[],options:["draft","pending_identity","diagnosed","testing","tested","activating","converged","failed","unknown"].map(value => [value,stateLabel(value)]),onChange:values => {setStatus(values.at(-1) ?? "");setPage(1);}},cell:row => stateLabel(row.status)},
    {id:"updated_at",header:"更新时间",cell:row => time(row.updated_at)},
    {id:"actions",header:"操作",cell:row => <div className="flex flex-wrap gap-1"><Button variant="link" size="sm" disabled={!!pending || busy} onClick={() => {setDiagnosing(row.id);send("diagnostic",clientsRoot+"/"+row.id+"/diagnostics",{},row.id);}}>检测</Button><Button variant="link" size="sm" disabled={!!pending || busy} onClick={() => {open({kind:"detail",id:row.id});}}>接入配置</Button><Button variant="link" size="sm" disabled={!!pending || busy} onClick={() => setAuthorizing(row.id)}>授权</Button></div>},
  ]);
  const tools = <><Input className="w-full sm:max-w-64" aria-label="搜索 Client" placeholder="搜索 IP 或说明" value={search} onChange={event => {setSearch(event.target.value);setPage(1);}} />{(search || status) && <Button variant="ghost" size="sm" onClick={() => {setSearch("");setStatus("");setPage(1);}}>清除筛选</Button>}</>;
  const toolbar = {columnEditor:columns.editor,refresh,loading:list.busy,children:tools};
  const current = detail.data;
  const diagnosingClient = diagnosing ? list.data?.items.find(item => item.id === diagnosing) : undefined;
  const diagnosingBusy = !!diagnosing && pending?.kind === "diagnostic" && pending.clientId === diagnosing;
  const completion = current ? clientStepCompletion(current) : {configuration:false,certificates:false,installation:false,verification:false};
  const stepIndex = onboardingOrder.indexOf(step);
  const unsettled = !!current && ["testing","activating","unknown"].includes(current.status);
  const close = () => {
    if (view && (view.kind === "edit" || view.kind === "certificate")) {setView({kind:"detail",id:view.id});}
    else setView(undefined);
  };
  useEffect(() => {
    if (!current) return;
    const firstIncomplete = onboardingOrder.findIndex(step => !completion[step]);
    if (firstIncomplete >= 0 && stepIndex > firstIncomplete) setStep(onboardingOrder[firstIncomplete]);
  },[current?.id,completion.configuration,completion.certificates,completion.installation,completion.verification,stepIndex]);
  return <>
    <ListPage title="服务间通信" label="Client 列表" actions={<div className="flex flex-wrap gap-2"><Button variant="outline" onClick={() => setGuide(true)}>接入指引</Button><Button disabled={!!pending || busy} onClick={() => open({kind:"create"})}>添加服务</Button></div>}
      filters={renderToolbar ? renderToolbar(toolbar) : <div className="flex flex-wrap gap-2">{tools}<Button variant="outline" disabled={list.busy} onClick={refresh}>刷新</Button>{columns.editor}</div>}
      pagination={list.data && <Pager page={page} total={list.data.total} size={20} onPage={setPage}/>}>
      <DataTable tableLabel="Client 节点" columns={columns.visibleColumns} sizing={columns.sizing} rows={list.data?.items ?? []} rowKey={row => row.id} rowOffset={(page-1)*20}
        loading={!list.data && list.busy ? <div className="p-10"><DeferredLoading>正在读取 Client…</DeferredLoading></div> : undefined}
        empty={<div className="grid justify-items-center gap-3 p-10 text-center text-sm text-muted-foreground">{list.error ? <>Client 列表暂时无法加载<Button variant="outline" onClick={refresh}>重试</Button></> : search || status ? "没有匹配的 Client" : "尚未添加 Client"}</div>}/>
    </ListPage>
    {modelClient && <ModelConnections client={modelClient} actor={actor} creating={modelCreate} onClose={()=>setModelCreate(false)}/>}
    {view?.kind === "create" && <ClientEditor selectCategory onModel={modelClient ? ()=>{setView(undefined);setModelCreate(true);} : undefined} busy={busy || !!pending} feedback={feedback} onClose={close} onSave={body => send("create",clientsRoot,body)}/>}
    {view?.kind === "edit" && current && <ClientEditor key={current.id} initial={current} busy={busy || !!pending} feedback={feedback} onClose={close} onSave={body => send("update",clientsRoot+"/"+current.id,body,current.id)}/>}
    {view?.kind === "certificate" && current && <ClientCertificate key={current.id} address={current.address} capabilities={capabilities.data} busy={busy || !!pending} feedback={feedback} onClose={close} completed={completion} delivery={current.certificate_delivery} generation={current.certificate_generation} onGenerate={() => send("generate",clientsRoot+"/"+current.id+"/certificates/generate",{},current.id)} onDownloadGenerated={() => {if (current.certificate_delivery) void downloadGenerated(current.id,current.certificate_delivery);}} onDownloadCsr={() => void downloadBundle("csr")} onUpload={body => send("certificate",clientsRoot+"/"+current.id+"/certificates",body,current.id)}/>}
    {view?.kind === "detail" && current && <GuardedDialog wide title={current.address+":"+current.port+" 接入配置"} busy={busy || !!pending} onClose={() => setView(undefined)} initialFocus="title"><section className="grid gap-5" aria-label="Client 服务配置">
      <header className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-sm text-muted-foreground">{stateLabel(current.status)} · {time(current.updated_at)}</p></div><div className="flex gap-2">{step === "configuration" && <Button disabled={busy || !!pending || unsettled} onClick={() => open({kind:"edit",id:current.id})}>编辑服务配置</Button>}</div></header>
      <OnboardingSteps current={step} completed={completion}/>
      <ClientStepHelp key={step} step={step}/>
      {unsettled && <section className="grid gap-2" aria-label="原操作核实"><p className="text-sm">通信操作尚未完成，请核实原操作。</p><div className="flex gap-2"><Button variant="outline" disabled={busy || !!pending} onClick={() => send("reconcile",clientsRoot+"/"+current.id+"/reconcile",{},current.id)}>核实结果</Button><Button variant="outline" disabled={busy || !!pending || !current.links.length || current.status !== "unknown"} onClick={() => send("resume",clientsRoot+"/"+current.id+"/resume",{},current.id)}>继续原操作</Button></div></section>}
      {step === "configuration" && <>
        <section className="grid gap-3" aria-label="已保存服务配置"><h3 className="font-medium">服务配置</h3><Table headers={["地址","服务端口","TLS 服务名称","连接超时","响应空闲超时"]} rows={[[current.address,current.port,current.servername,`${current.connect_timeout_ms / 1000} 秒`,`${current.request_timeout_ms / 1000} 秒`]]} empty=""/></section>
        {current.description && <p className="text-sm">{current.description}</p>}
        <div className="flex flex-wrap gap-2"><Button disabled={busy || !!pending || !capabilities.data?.diagnostics} onClick={() => send("diagnostic",clientsRoot+"/"+current.id+"/diagnostics",{},current.id)}>检测连通性</Button></div>
        <ClientDiagnostics diagnostic={latest(current.diagnostics)} checking={pending?.kind === "diagnostic" && pending.clientId === current.id}/>
      </>}
      {step === "certificates" && <>
        <h3 className="font-medium">证书准备</h3>
        <div className="flex flex-wrap gap-2"><Button disabled={busy || !!pending || unsettled} onClick={() => open({kind:"certificate",id:current.id})}>生成或上传证书</Button>{certificateDeliveryState(current.certificate_delivery).downloadable && <Button variant="outline" disabled={busy || !!pending} onClick={() => void downloadGenerated(current.id,current.certificate_delivery!)}>下载部署包</Button>}</div>
      {current.certificate_delivery && <p className="text-sm text-muted-foreground">{certificateDeliveryState(current.certificate_delivery).downloadable ? "部署包可下载至 "+time(current.certificate_delivery.expires_at) : certificateDeliveryState(current.certificate_delivery).reason}</p>}
      <section aria-label="认证状态" className="grid gap-2"><h3 className="font-medium">认证状态</h3><p className="text-sm">{current.authentication.message}</p></section>
      <section className="grid gap-3" aria-label="Client 证书"><h3 className="font-medium">证书</h3><Table headers={["用途","状态","有效期至","下载"]} rows={current.certificates.map(cert => [cert.purpose === "control" ? "控制证书" : "数据证书",cert.error || (cert.status === "complete" ? certificateStatus(cert.certificate) : stateLabel(cert.status)),time(cert.certificate?.not_after),<div className="flex flex-wrap gap-1">{([['certificate','证书'],['chain','证书链'],['ca','CA证书']] as const).map(([file,title]) => <Button key={file} size="sm" variant="link" disabled={busy || cert.status !== "complete"} onClick={() => void download(cert,file)}>{title}</Button>)}</div>])} empty="尚未配置证书"/></section>
      </>}
      {step === "installation" && <section className="grid gap-3" aria-label="安装配置">
        <h3 className="font-medium">安装联机</h3>
        <p className="text-sm text-muted-foreground">{current.data_certificate_id && current.control_certificate_id ? "下载配置和脚本，在 Client 本机安装。" : "先完成业务通信与节点管理两份证书，才能生成安装配置。"}</p>
        {current.certificate_delivery && <section className="grid gap-2 rounded-md border p-3" aria-label="证书部署包"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-medium">证书与私钥部署包</span><Button disabled={busy || !!pending || !certificateDeliveryState(current.certificate_delivery).downloadable} onClick={() => void downloadGenerated(current.id,current.certificate_delivery!)}>下载部署包</Button></div><p className="text-sm text-muted-foreground">{certificateDeliveryState(current.certificate_delivery).downloadable ? "有效期至 "+time(current.certificate_delivery.expires_at) : certificateDeliveryState(current.certificate_delivery).reason}</p></section>}
        {current.status === "converged" && !completion.installation && <p className="text-sm">双向最近已确认生效，当前控制节点联机待确认。</p>}
        <p role="status" className="text-sm">{current.installation?.reason || "尚未确认当前控制节点联机。"}</p>
        <p className="text-sm text-muted-foreground">观察时间：{time(current.installation?.observed_at)}。数据证书、监听和服务凭据在下一步验证。</p>
        <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy || !!pending} onClick={refresh}>检查控制节点联机</Button><Button variant="outline" disabled={busy || !!pending || !current.data_certificate_id || !current.control_certificate_id} onClick={() => void downloadBundle("installer")}>下载安装脚本</Button><Button variant="outline" disabled={busy || !!pending || !current.data_certificate_id || !current.control_certificate_id} onClick={() => void downloadBundle()}>下载接入配置</Button></div>
      </section>}
      {step === "verification" && <>
        <h3 className="font-medium">测试与启用</h3>
        {!current.data_certificate_id || !current.control_certificate_id ? <p className="text-sm text-muted-foreground">完成两份证书并在 Client 本机安装配置后，测试实际节点通信。</p> : null}
        <div className="flex flex-wrap gap-2"><Button disabled={busy || !!pending || !capabilities.data?.diagnostics} onClick={() => send("diagnostic",clientsRoot+"/"+current.id+"/diagnostics",{},current.id)}>重新检测</Button><Button disabled={busy || !!pending || unsettled || !current.data_certificate_id || !current.control_certificate_id} onClick={() => send("test",clientsRoot+"/"+current.id+"/tests",{},current.id)}>测试通信</Button><Button variant="outline" disabled={busy || !!pending || current.status !== "tested"} onClick={() => send("activate",clientsRoot+"/"+current.id+"/activations",{},current.id)}>启用</Button></div>
        <ClientDiagnostics diagnostic={latest(current.diagnostics)} checking={pending?.kind === "diagnostic" && pending.clientId === current.id}/>
      <section className="grid gap-3" aria-label="执行记录"><h3 className="font-medium">执行记录</h3><Table headers={["时间","操作","配置版本","操作编号"]} rows={current.runs.map(run => [time(run.created_at),({test:"通信测试",activate:"启用配置",reconcile:"核实结果",resume:"继续原操作",restore:"恢复配置"} as Record<string,string>)[run.kind] ?? run.kind,run.children.map(child => child.revision == null ? "—" : "v"+child.revision).join(" / "),run.id])} empty="尚无测试或启用记录"/></section>
      </>}
      {current.links.length > 0 && <section className="grid gap-3" aria-label="通信状态"><h3 className="font-medium">通信状态</h3><Table headers={["链路","状态","期望版本","已确认版本"]} rows={current.links.map(link => [link.direction === "business-to-client" ? "下发" : "回传",stateLabel(link.status),link.desired_revision == null ? "—" : "v"+link.desired_revision,link.last_converged_revision == null ? "—" : "v"+link.last_converged_revision])} empty="尚未测试和启用"/></section>}
      <div className="flex items-center justify-between gap-3 border-t pt-4"><Button variant="outline" disabled={busy || !!pending || stepIndex === 0} onClick={() => setStep(onboardingOrder[stepIndex-1])}>上一步</Button>{stepIndex < onboardingOrder.length-1 && <Button disabled={busy || !!pending || !completion[step]} onClick={() => {if (completion[step]) setStep(onboardingOrder[stepIndex+1]);}}>下一步</Button>}</div>
      {feedback}
    </section></GuardedDialog>}
    {view && view.kind !== "create" && !current && <GuardedDialog title="读取 Client" busy={busy || !!pending} onClose={close}>{detail.error ? <div className="grid justify-items-start gap-3 text-sm">Client 配置暂时无法加载<Button variant="outline" onClick={refresh}>重试</Button></div> : <DeferredLoading>正在读取 Client…</DeferredLoading>}{feedback}</GuardedDialog>}
    {guide && !view && <ClientGuideDialog onClose={() => setGuide(false)}/>}
    {authorizing && (() => { const row = list.data?.items.find(item => item.id === authorizing); return row && <AuthorizationDialog client={client} clientId={row.id} address={row.address+":"+row.port}
      onClose={() => setAuthorizing(null)} onApplied={refresh}/>; })()}
    {diagnosingClient && <GuardedDialog wide title={diagnosingClient.address+":"+diagnosingClient.port+" 连通性检测"} busy={diagnosingBusy} onClose={() => setDiagnosing(null)} initialFocus="title">
      <div className="grid gap-4">
        <p className="text-sm text-muted-foreground">依次检查网络、端口、加密连接和应用响应，前一步失败时后面的步骤不再执行。</p>
        <ClientDiagnostics diagnostic={latest(diagnosingClient.diagnostics)} checking={diagnosingBusy}/>
        <div className="flex justify-end gap-2"><Button variant="outline" disabled={diagnosingBusy || busy}
          onClick={() => send("diagnostic",clientsRoot+"/"+diagnosingClient.id+"/diagnostics",{},diagnosingClient.id)}>重新检测</Button></div>
      </div>
    </GuardedDialog>}
    {!view && pending && <GuardedDialog title="核实原请求" busy onClose={() => {}}>{feedback}</GuardedDialog>}
  </>;
}
