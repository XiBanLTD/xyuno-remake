import type { CertificateDeliveryStore, PreparedCertificateDelivery } from '../ports/certificate-delivery.js';
import { serviceApiRules } from '@xinyuzhou/service-rules/service-apis';
import { randomUUID } from 'node:crypto';
import {isIP} from 'node:net';
import type { ConnectionAsset, PublicCertificate } from '../ports/connection-onboarding.js';
import type { ConnectionRepository, Direction } from '../ports/service-connections.js';
import type { ServiceConnections } from './service-connections.js';
import type { ConnectionOnboarding } from './connection-onboarding.js';
import { ConnectionError, conflict, digest, integer, invalid, notFound, object, string } from './connection-profiles.js';

type ClientState = {
  credential_ref?: string;
  address: string; description: string; port: number; servername: string; candidate_port: number;
  connect_timeout_ms: number; request_timeout_ms: number; control_version: number; updated_at: string;
  diagnostics: Record<string, unknown>[]; certificates: Record<string, unknown>[];
  data_certificate_id?: string; control_certificate_id?: string;
  links: Record<string, unknown>[]; status: string; runs: Record<string, unknown>[];
  active_request?: {key:string;kind:string};
  certificate_delivery?: {id:string;actor:string;expires_at:string;data_certificate_id:string;control_certificate_id:string;address:string;servername:string};
  generating_delivery?: {id:string;actor:string;key:string;data_certificate_id:string;control_certificate_id:string;address:string;servername:string};
};
const directions: Direction[] = ['business-to-client','client-to-business'];
export class ConnectionClients {
  constructor(private readonly db: ConnectionRepository, private readonly connections: ServiceConnections,
    private readonly onboarding: ConnectionOnboarding, private readonly controlOnboarding: ConnectionOnboarding,
    readonly environment = 'default', readonly credentialRef = 'bootstrap-service-v1', private readonly bootstrap?: {control:{address:string;port:number;servername:string;fingerprint:string};allowLoopback?:boolean},private readonly deliveries?:CertificateDeliveryStore) {}
  private view(a: ConnectionAsset): Record<string,unknown> & {id:string;node_id:string} { const {active_request,generating_delivery,certificate_delivery,...state}=a.state; return { id: a.id, node_id: a.node_id, environment: a.environment, ...state, authentication: { status: a.state.data_certificate_id && a.state.control_certificate_id ? 'registered' : 'pending', message: a.state.data_certificate_id && a.state.control_certificate_id ? '数据及控制公开证书已登记，仍须通过节点 mTLS 完整测试确认本机私钥和服务凭据。' : '请登记独立的数据与控制证书，私钥保留在 Client 本机。' } }; }
  private async get(id: string) {
    const a = await this.db.transaction((tx) => tx.asset(id));
    if (!a || a.kind !== 'client' || a.environment !== this.environment) notFound();
    return a as ConnectionAsset & { state: ClientState };
  }
  private async save(a: ConnectionAsset) {
    await this.db.transaction(async(tx) => {
      const current=await tx.asset(a.id);
      const active=current?.state.active_request as {key?:string}|undefined;
      const owner=a.state.active_request as {key?:string}|undefined;
      if (active && active.key!==owner?.key) conflict('OPERATION_IN_PROGRESS','Client 正由另一原请求处理。');
      // Writers reserve this row under the same transaction lock before external work.
      // Reads never save projections, so the owning request is the only state writer.
      await tx.saveAsset(a);
    });
  }
  async read(actor: string, path: string[], q: URLSearchParams, key: unknown) {
    if (path.join('/') === 'requests/lookup') {
      const r = await this.db.transaction((tx) => tx.request(actor, this.environment, 'client-'+string(q.get('kind')), string(key)));
      if (!r) notFound();
      const response = r.response as {id?:string;status?:string};
      if (response.status === 'unknown' && response.id) {
        const originalKey=string(key),kind=string(q.get('kind'));
        if(kind==='generate' && this.deliveries){
          const client=await this.get(response.id);const pending=client.state.generating_delivery;
          if(pending && pending.key===originalKey){
            let prepared:PreparedCertificateDelivery|undefined;
            try{prepared=await this.deliveries.inspect(pending.id,actor,client.id);}
            catch(error){
              if(!(error instanceof ConnectionError) || error.status!==410)throw error;
              const failed={id:client.id,status:'failed',error:'原临时部署材料已过期或不存在，未重复生成，请明确重新发起。'};
              await this.db.transaction(async(tx)=>{
                const current=await tx.asset(client.id);if(!current)notFound();
                const state=current.state as unknown as ClientState;
                if(state.generating_delivery?.key===originalKey)delete state.generating_delivery;
                if(state.active_request?.key===originalKey)delete state.active_request;
                await tx.saveAsset(current);await tx.completeRequest(actor,this.environment,'client-generate',originalKey,{fingerprint:r.fingerprint,response:failed});
              });return failed;
            }
            if(prepared)return this.commitGeneration(actor,client,originalKey,r.fingerprint,prepared);
          }else if(client.state.certificate_delivery){
            const recovered={...await this.refresh(client,actor),request_status:'recovered'};
            await this.db.transaction(tx=>tx.completeRequest(actor,this.environment,'client-generate',originalKey,{fingerprint:r.fingerprint,response:recovered}));
            return recovered;
          }
        }
        if (kind==='certificate' || kind==='diagnostic') {
          const recovered=await this.db.transaction(async(tx)=>{
            const client=await tx.asset(response.id!);
            if(!client || client.kind!=='client')notFound();
            const state=client.state as unknown as ClientState;
            const purposes=kind==='certificate'?['data','control']:['diagnostic'];
            for(const purpose of purposes){
              const child=await tx.request(actor,this.environment,'onboarding-'+kind,originalKey+'-'+purpose);
              const childResponse=child?.response as {id?:string}|undefined;
              if(!childResponse?.id)continue;
              const asset=await tx.asset(childResponse.id);
              if(!asset || asset.state.status==='pending' || asset.state.status==='unknown')continue;
              if(asset.state.status==='complete'){
                if(kind==='certificate'){
                  const material=asset.state.result as unknown as PublicCertificate;
                  const other=await tx.asset(String(purpose==='data'?state.control_certificate_id:state.data_certificate_id));
                  const otherMaterial=other?.state.result as unknown as PublicCertificate|undefined;
                  if(otherMaterial && (otherMaterial.certificate.fingerprint256===material.certificate.fingerprint256 || (material.public_key_fingerprint && material.public_key_fingerprint===otherMaterial.public_key_fingerprint)))invalid('控制与数据证书必须使用独立密钥。');
                  state[purpose==='data'?'data_certificate_id':'control_certificate_id']=asset.id;
                  if(!state.certificates.some((c)=>c.id===asset.id))state.certificates.unshift({id:asset.id,created_at:asset.created_at,purpose,status:'complete',certificate:material.certificate,certificate_ref:material.certificate_ref,trust_ref:material.trust_ref});
                }else{
                  const result=asset.state.result as Record<string,unknown>;
                  if(!state.diagnostics.some((d)=>d.id===asset.id))state.diagnostics.unshift({id:asset.id,created_at:asset.created_at,target:asset.state.target,layers:result.layers,status:'complete'});
                  state.status='diagnosed';
                }
              }
              if(state.active_request?.key===originalKey)delete state.active_request;
              await tx.saveAsset(client);
              const recovered=asset.state.status==='complete'?this.view(client):{id:client.id,status:'failed',error:asset.state.error};
              await tx.completeRequest(actor,this.environment,'client-'+kind,originalKey,{fingerprint:r.fingerprint,response:recovered});
              return recovered;
            }
            return undefined;
          });
          if(recovered)return recovered;
        }
        if (['test','activate','reconcile','resume'].includes(kind)) {
          const recovered=await this.db.transaction(async(tx)=>{
            const client=await tx.asset(response.id!); if(!client || client.kind!=='client')notFound();
            const state=client.state as unknown as ClientState;
            const run=state.runs.find((r)=>r.request_key===originalKey);
            if(!run)return undefined;
            const children=run.children as Record<string,unknown>[];
            let found=0;
            for(const child of children){
              const childKind=kind==='test'?'test':kind==='activate'?'activate':kind;
              const saved=await tx.request(actor,this.environment,childKind,String(child.request_key));
              const opResponse=saved?.response as {operation_id?:string}|undefined;
              let cid=child.connection_id as string|undefined;
              if(!cid){
                const created=await tx.request(actor,this.environment,'create',String(child.request_key)+'-create');
                cid=(created?.response as {id?:string}|undefined)?.id;
              }
              if(!cid || !opResponse?.operation_id)continue;
              const c=await tx.get(cid);const op=c?.operations.find((o)=>o.operation_id===opResponse.operation_id);
              if(!op)continue;found++;
              const previous=state.links.find((l)=>l.direction===child.direction);
              state.links=state.links.filter((l)=>l.direction!==child.direction);
              state.links.push({...previous,direction:child.direction,connection_id:cid,revision:op.revision,operation_id:op.operation_id,...(kind==='test'?{test_id:op.operation_id}:{}),status:op.status});
              Object.assign(child,{connection_id:cid,operation_id:op.operation_id,stage:'complete'});
            }
            if(!found)return undefined;
            // Existing child IDs are enough to leave the lost parent request and expose reconciliation.
            // Missing children remain explicit; this lookup never dispatches a replacement.
            if(state.active_request?.key===originalKey)delete state.active_request;
            state.status=found===2 ? kind==='test'?'testing':'activating' : 'unknown';
            await tx.saveAsset(client);
            const recovered={...this.view(client),request_status:'recovered',...(found<2?{readiness_error:'已找回部分原操作；缺失方向未重新发送，请核实原操作。'}:{})};
            await tx.completeRequest(actor,this.environment,'client-'+kind,originalKey,{fingerprint:r.fingerprint,response:recovered});
            return recovered;
          });
          if(recovered)return recovered;
        }
        return {id:response.id,status:'unknown',request_status:'unknown',message:'原请求尚未确认；保留原资产与请求标识，未重复执行。'};
      }
      return q.get('kind')==='generate'?this.generatedResponse(actor,r.response):r.response;
    }
    if (path.length) return this.refresh(await this.get(path[0]!),actor);
    const query = (q.get('q') ?? '').toLowerCase(), status = q.get('status');
    const rows = (await this.db.transaction((tx) => tx.assets('client'))).filter(a => a.environment === this.environment) as (ConnectionAsset & { state: ClientState })[];
    // Link projection reads shared connections. Sync the registry once for the whole listing (it used to sync before every link read)
    // and read each connection once. Only the rows of the requested page get the full projection; status is derived from the links,
    // so a status filter projects the links of every candidate first.
    if (rows.some(a => a.state.links.length)) await this.connections.syncRegistry();
    const details = new Map<string, Promise<Record<string,unknown>>>();
    const readLink = (id: string) => { let d = details.get(id); if (!d) details.set(id, d = this.connections.connectionDetail(id) as Promise<Record<string,unknown>>); return d; };
    let filtered = rows.filter((a) => !query || `${a.state.address} ${a.state.description}`.toLowerCase().includes(query));
    if (status) {
      for (const a of filtered) await this.projectLinks(a, readLink);
      filtered = filtered.filter((a) => a.state.status === status);
    }
    const page = integer(Number(q.get('page') ?? 1)), page_size = integer(Number(q.get('page_size') ?? 20));
    if (page_size > 100) invalid('每页最多100条。');
    const items = [];
    for (const a of filtered.slice((page-1)*page_size,page*page_size)) {
      if (!status) await this.projectLinks(a, readLink);
      items.push(await this.describe(a, actor));
    }
    return { items, total: filtered.length, page, page_size };
  }
  private async generatedResponse(actor:string,response:unknown){
    if(!response || typeof response!=='object' || !('id' in response) || !('certificate_delivery' in response))return response;
    const saved=response.certificate_delivery as {id?:string;expires_at?:string}|undefined;if(!saved?.id)return response;
    const client=await this.get(String(response.id)),current=await this.deliveryProjection(client,actor);
    const certificate_delivery=current?.id===saved.id ? current : {...saved,status:Date.parse(saved.expires_at??'')<=Date.now()?'expired':'unavailable',download_available:false,reason:'原部署包已被当前身份或目标替代，未重新生成。'};
    return {...response,certificate_delivery};
  }
  generationAvailable(){return !!this.deliveries && this.onboarding.capabilities().certificate_issuing && this.controlOnboarding.capabilities().certificate_issuing;}
  private deliveryMatches(a:ConnectionAsset & {state:ClientState}){
    const d=a.state.certificate_delivery;
    return !!d && d.data_certificate_id===a.state.data_certificate_id && d.control_certificate_id===a.state.control_certificate_id && d.address===a.state.address && d.servername===a.state.servername;
  }
  private async deliveryProjection(a:ConnectionAsset & {state:ClientState},actor:string){
    const d=a.state.certificate_delivery;if(!d)return undefined;
    const status=Date.parse(d.expires_at)<=Date.now()?'expired':'ready';
    let reason=status==='expired'?'部署包保留期已结束，当前证书状态仍保留。':undefined;
    let available=status==='ready' && !!this.deliveries && this.deliveryMatches(a) && d.actor===actor;
    if(status==='ready' && !this.deliveryMatches(a))reason='当前证书或目标已变化，原部署包不再提供下载。';
    else if(status==='ready' && d.actor!==actor)reason='仅生成此部署包的管理员可在保留期内下载。';
    if(available){
      try{available=!!await this.deliveries!.inspect(d.id,actor,a.id);}
      catch(error){if(error instanceof ConnectionError && error.status===410){available=false;reason=error.message;}else throw error;}
    }
    return {id:d.id,expires_at:d.expires_at,status,download_available:available,...(reason?{reason}:{})};
  }
  private async generationPolicy(a:ConnectionAsset & {state:ClientState},actor:string){
    if(!this.generationAvailable())return {allowed:false,reason:'尚未配置双用途签发 CA 或受保护临时交付目录。'};
    if(a.state.generating_delivery)return {allowed:false,reason:'原生成请求尚未确认，请先用原请求标识核实。'};
    const d=await this.deliveryProjection(a,actor);
    if(d?.status==='ready' && this.deliveryMatches(a))return {allowed:d.download_available,reason:d.download_available?'复用当前有效部署包，不重新生成或轮换身份。':d.reason??'当前部署包尚不可下载。'};
    const deployed=await this.db.transaction(async(tx)=>{
      const connections=await tx.environment(this.environment);
      return connections.some((c)=>c.revisions.find((r)=>r.revision===c.last_converged_revision)?.profile.bindings.some((b)=>b.node_id===a.node_id));
    });
    const installation=await this.installation(a);
    if(deployed || installation.ready)return {allowed:false,reason:'此节点已有已联机或已启用身份，请通过维护流程轮换，不能直接重新生成。'};
    return {allowed:true,reason:'显式生成独立数据与控制密钥，部署包仅短时保留。'};
  }
  private async commitGeneration(actor:string,a:ConnectionAsset & {state:ClientState},key:string,fingerprint:string,prepared:PreparedCertificateDelivery){
    await this.db.transaction(async(tx)=>{
      if(!(await tx.authorized(actor)))throw new ConnectionError(403,'FORBIDDEN','管理权限已失效。');
      const current=await tx.asset(a.id);if(!current || current.kind!=='client')notFound();
      const state=current.state as unknown as ClientState,pending=state.generating_delivery;
      if(!pending || pending.key!==key || pending.actor!==actor || pending.id!==prepared.id || pending.address!==state.address || pending.servername!==state.servername)conflict('REVISION_CONFLICT','原生成目标已变化，未替换当前身份。');
      for(const purpose of ['data','control'] as const){
        const id=purpose==='data'?pending.data_certificate_id:pending.control_certificate_id;
        const material=prepared[purpose];
        await tx.saveAsset({id,kind:'certificate',environment:this.environment,node_id:a.node_id,actor,created_at:new Date().toISOString(),state:{status:'complete',reason:'管理员显式后台生成',action:'generate',purpose,delivery_id:prepared.id,result:material}});
        state[purpose==='data'?'data_certificate_id':'control_certificate_id']=id;
        state.certificates.unshift({id,created_at:new Date().toISOString(),purpose,status:'complete',certificate:material.certificate,certificate_ref:material.certificate_ref,trust_ref:material.trust_ref});
      }
      state.certificate_delivery={id:prepared.id,actor,expires_at:prepared.expires_at,data_certificate_id:pending.data_certificate_id,control_certificate_id:pending.control_certificate_id,address:pending.address,servername:pending.servername};
      delete state.generating_delivery;delete state.active_request;state.control_version++;state.updated_at=new Date().toISOString();
      await tx.saveAsset(current);
      await tx.completeRequest(actor,this.environment,'client-generate',key,{fingerprint,response:{...this.view(current),certificate_delivery:{id:prepared.id,expires_at:prepared.expires_at,status:'ready',download_available:true}}});
    });
    return this.refresh(await this.get(a.id),actor);
  }
  private async generate(actor:string,a:ConnectionAsset & {state:ClientState},key:string,fingerprint:string){
    const existing=await this.deliveryProjection(a,actor);
    if(existing?.status==='ready' && existing.download_available)return this.refresh(a,actor);
    const policy=await this.generationPolicy(a,actor);if(!policy.allowed)throw new ConnectionError(409,'MATERIAL_NOT_READY',policy.reason??'当前不能生成证书。');
    const pending={id:randomUUID(),actor,key,data_certificate_id:randomUUID(),control_certificate_id:randomUUID(),address:a.state.address,servername:a.state.servername};
    a.state.generating_delivery=pending;await this.save(a);
    let prepared:PreparedCertificateDelivery;
    try{prepared=await this.deliveries!.prepare({id:pending.id,actor,client_id:a.id,node_id:a.node_id,environment:this.environment,address:a.state.address,servername:a.state.servername});}
    catch(error){
      if(error instanceof ConnectionError && error.code!=='OPERATION_UNKNOWN'){delete a.state.generating_delivery;await this.save(a);}
      throw error;
    }
    return this.commitGeneration(actor,a,key,fingerprint,prepared);
  }
  async generatedDownload(actor:string,id:string,deliveryId:string){
    const a=await this.get(id),d=a.state.certificate_delivery;
    if(!d || d.id!==deliveryId || !this.deliveries)notFound();
    const allowed=await this.db.transaction(tx=>tx.authorized(actor));if(!allowed)throw new ConnectionError(403,'FORBIDDEN','管理权限已失效。');
    const projection=await this.deliveryProjection(a,actor);
    if(!projection?.download_available)throw new ConnectionError(projection?.status==='expired'?410:403,'DELIVERY_UNAVAILABLE',projection?.reason??'部署包不可下载。');
    const bundle=JSON.parse((await this.download(id,'bundle')).content) as {public_files:Record<string,string>;configure_sh:string};
    const bytes=await this.deliveries.archive(d.id,actor,id,{...bundle.public_files,'configure.sh':bundle.configure_sh,
      'README.txt':'此包包含独立数据与控制私钥。请通过受保护通道部署并限制文件权限。设置 MATERIAL_DIR、CLIENT_INTERNAL_PORT、CLIENT_OUTBOUND_PORT 和既有 TOKEN_FILE 后运行 sh configure.sh。此包不包含 CA 私钥或既有服务令牌。服务端仅短时保留，具体到期时间请查看页面；期间可重新下载处理网络中断。'});
    await this.db.transaction(async(tx)=>{
      if(!(await tx.authorized(actor)))throw new ConnectionError(403,'FORBIDDEN','管理权限已失效。');
      const current=await tx.asset(id);if(!current)notFound();
      const selected=current as ConnectionAsset & {state:ClientState};
      if(!this.deliveryMatches(selected) || selected.state.certificate_delivery?.id!==d.id || selected.state.control_version!==a.state.control_version)conflict('REVISION_CONFLICT','当前身份已变化，原私钥包不再提供下载。');
      const downloads=(current.state.certificate_delivery_downloads??[]) as unknown[];
      current.state.certificate_delivery_downloads=[...downloads,{actor,at:new Date().toISOString(),delivery_id:d.id}];
      await tx.saveAsset(current);
    });
    return {filename:a.node_id+'-deployment.tar.gz',bytes};
  }
  private async installation(a: ConnectionAsset & {state: ClientState}) {
    const facts=await this.db.transaction(async(tx)=>({
      data:a.state.data_certificate_id ? await tx.asset(a.state.data_certificate_id) : undefined,
      control:a.state.control_certificate_id ? await tx.asset(a.state.control_certificate_id) : undefined,
      agent:await tx.agent(a.node_id)
    }));
    const valid=(asset:ConnectionAsset|undefined)=>{
      const certificate=(asset?.state.result as PublicCertificate|undefined)?.certificate;
      return asset?.kind==='certificate' && asset.state.status==='complete' && !!certificate && !certificate.revoked &&
        Date.parse(certificate.not_before)<=Date.now() && Date.parse(certificate.not_after)>Date.now();
    };
    const currentControl=(facts.control?.state.result as PublicCertificate|undefined)?.certificate.fingerprint256;
    const certificates_ready=valid(facts.data) && valid(facts.control);
    const identity_matches=!!currentControl && currentControl===facts.agent?.control_fingerprint256;
    const heartbeat_fresh=!!facts.agent && Date.now()-Date.parse(facts.agent.seen_at)<30000;
    const ready=certificates_ready && identity_matches && heartbeat_fresh;
    const reason=!certificates_ready ? '请先完成当前数据与控制证书，且证书须在有效期内。' :
      !identity_matches ? '尚未收到当前控制证书身份的节点连接。' :
      !heartbeat_fresh ? '控制节点心跳已过期，请确认节点进程和控制连接。' :
      '当前控制身份已通过 mTLS 联机；数据证书、监听端口和应用凭据由下一步测试验证。';
    return {ready,reason,observed_at:facts.agent?.seen_at ?? null,control_version:a.state.control_version,
      verification:'current-control-identity' as const,data_plane_verified:false,certificates_ready};
  }
  private async refresh(a: ConnectionAsset & {state: ClientState},actor=a.actor): Promise<Record<string,unknown> & {id:string;node_id:string}> {
    await this.projectLinks(a);
    return this.describe(a,actor);
  }
  /** Recomputes link states and the derived Client status in memory from the linked connections; never saved. */
  private async projectLinks(a: ConnectionAsset & {state: ClientState},readLink:(id:string)=>Promise<Record<string,unknown>>=(id)=>this.connections.read(a.actor,[id],new URLSearchParams(),undefined) as Promise<Record<string,unknown>>) {
    if (a.state.links.length) {
      const links = [];
      for (const link of a.state.links) {
        const c = await readLink(String(link.connection_id));
        const operations = c.operations as Record<string,unknown>[];
        const operation = operations.find((o) => o.operation_id === link.operation_id);
        links.push({ ...link, status: operation?.status ?? c.status, desired_revision: c.desired_revision,
          last_converged_revision: c.last_converged_revision, active_operation_id: c.active_operation_id });
      }
      a.state.links = links;
      const statuses = links.map((l) => String(l.status));
      a.state.status = statuses.every((s) => s === 'converged') ? 'converged' : statuses.every((s) => s === 'passed') ? 'tested' :
        statuses.some((s) => ['unknown','partial'].includes(s)) ? 'unknown' : statuses.some((s) => s === 'failed') ? 'failed' :
        statuses.some((s) => ['preparing','activating','verifying'].includes(s)) ? 'activating' : 'testing';
    }
  }
  private async describe(a: ConnectionAsset & {state: ClientState},actor: string): Promise<Record<string,unknown> & {id:string;node_id:string}> {
    return {...this.view(a),installation:await this.installation(a),certificate_delivery:await this.deliveryProjection(a,actor),certificate_generation:await this.generationPolicy(a,actor)};
  }
  async download(id: string, file = 'bundle') {
    const a = await this.get(id);
    const credentialRef = a.state.credential_ref ?? this.credentialRef;
    const materials: Record<string,PublicCertificate> = {};
    for (const [purpose,id] of [['data',a.state.data_certificate_id],['control',a.state.control_certificate_id]] as const) {
      if (!id) continue;
      const asset=await this.db.transaction((tx)=>tx.asset(id));
      if(asset?.state.status==='complete') materials[purpose]=asset.state.result as unknown as PublicCertificate;
    }
    const quote=(value:string)=>"'"+value.replaceAll("'", "'\\''")+"'";
    const csr = `#!/bin/sh
set -eu
umask 077
mkdir -p client-materials
cd client-materials
for purpose in data control; do
  test ! -e "$purpose.key" || { echo "Existing key retained; refusing overwrite" >&2; exit 1; }
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout "$purpose.key" -out "$purpose.csr" -subj ${quote('/CN='+a.node_id)} -addext ${quote('subjectAltName=DNS:'+a.state.servername+',IP:'+a.state.address)}
done
printf '%s\n' 'Upload data.csr and control.csr separately. Never upload .key files.'
`;
    if(file==='csr')return {filename:a.node_id+'-generate-csr.sh',content:csr};
    if(!this.bootstrap) throw new ConnectionError(409,'MATERIAL_NOT_READY','尚未配置 Client 可回连的 Admin 控制地址，暂不能生成可安装配置。');
    if(!materials.data || !materials.control) throw new ConnectionError(409,'MATERIAL_NOT_READY','请先完成独立的数据与控制证书。');
    const base='/etc/xyuno-communication',data=materials.data,control=materials.control;
    const config={node_id:a.node_id,environment:this.environment,service:'client',state_dir:'/var/lib/xyuno-communication',allow_loopback:this.bootstrap.allowLoopback===true,
      listeners:{'business-to-client':{address:isIP(a.state.address)===6?'::':'0.0.0.0',port:a.state.port,application_port:0},'client-to-business':{port:0}},profiles:{},
      assets:{peers:{},candidate_ports:{'business-to-client':a.state.candidate_port}},
      identities:{[data.certificate_ref]:{cert:base+'/data.pem',key:base+'/data.key'}},trust:{[data.trust_ref]:base+'/data-ca.pem'},
      credentials:{[credentialRef]:base+'/service.token'},timeouts:{'standard-v1':5000},
      control:{...this.bootstrap.control,cert:base+'/control.pem',key:base+'/control.key',ca:base+'/control-ca.pem'}};
    const installer=`#!/bin/sh
set -eu
umask 077
: "$\{CLIENT_INTERNAL_PORT:?Set existing Client application listening port}"
: "$\{CLIENT_OUTBOUND_PORT:?Set local outbound proxy listening port}"
: "$\{TOKEN_FILE:?Set protected existing application service token file}"
: "$\{MATERIAL_DIR:?Set directory containing downloaded public certificates and locally generated private keys}"
export CLIENT_INTERNAL_PORT CLIENT_OUTBOUND_PORT TOKEN_FILE MATERIAL_DIR
node --input-type=module <<'XYUNO_CONFIG'
import fs from 'node:fs';
const config=${JSON.stringify(config)};
const port=(v)=>{const n=Number(v);if(!Number.isInteger(n)||n<1||n>65535)throw Error('Invalid application port');return n;};
config.listeners['business-to-client'].application_port=port(process.env.CLIENT_INTERNAL_PORT);
config.listeners['client-to-business'].port=port(process.env.CLIENT_OUTBOUND_PORT);
const root=process.env.MATERIAL_DIR;
if(!root.startsWith('/'))throw Error('MATERIAL_DIR must be absolute');
const files=['data.pem','data.key','data-ca.pem','control.pem','control.key','control-ca.pem'];
for(const name of files)if(!fs.statSync(root+'/'+name).isFile())throw Error('Missing '+name);
for(const name of ['data.key','control.key'])if(fs.statSync(root+'/'+name).mode&0o077)throw Error('Private key must be mode 600');
config.identities[${JSON.stringify(data.certificate_ref)}]={cert:root+'/data.pem',key:root+'/data.key'};
config.trust[${JSON.stringify(data.trust_ref)}]=root+'/data-ca.pem';
config.control={...config.control,cert:root+'/control.pem',key:root+'/control.key',ca:root+'/control-ca.pem'};
if(fs.statSync(process.env.TOKEN_FILE).mode&0o077)throw Error('Service token file must be private');
config.credentials[${JSON.stringify(credentialRef)}]=process.env.TOKEN_FILE;
fs.writeFileSync('communication-node.json',JSON.stringify(config,null,2),{mode:0o600,flag:'wx'});
console.log('Generated communication-node.json. Run: node /path/to/communication-node/main.mjs communication-node.json');
XYUNO_CONFIG
`;
    if(file==='installer')return {filename:a.node_id+'-configure.sh',content:installer};
    if(file!=='bundle')invalid('下载类型错误。');
    return {filename:a.node_id+'-public-setup.json',content:JSON.stringify({node_id:a.node_id,installation_ready:true,service_configuration:{address:a.state.address,port:a.state.port,servername:a.state.servername,candidate_port:a.state.candidate_port,connect_timeout_ms:a.state.connect_timeout_ms,request_timeout_ms:a.state.request_timeout_ms},
      public_files:{'data.pem':data.chain_pem||data.certificate_pem,'data-ca.pem':data.ca_pem,'control.pem':control.chain_pem||control.certificate_pem,'control-ca.pem':control.ca_pem},
      generate_csr_sh:csr,configure_sh:installer,config_template:config,
      required_local_files:['data.key','control.key','protected existing service token'],
      instruction:'在 Client 本机生成独立密钥并保留。保存公开文件后运行 configure.sh，必须显式指定既有应用端口和受保护服务凭据。此包不包含私钥或服务令牌，尚未部署或证明远端就绪。'},null,2)};
  }
  async write(actor: string, path: string[], input: unknown, header: unknown) {
    if (typeof header !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(header)) invalid('需要有效的 Idempotency-Key。');
    const key = header, kind = !path.length ? 'create' : path.length === 1 ? 'update' : path.length===3 && path[1]==='certificates' && path[2]==='generate' ? 'generate' :
      ({ diagnostics:'diagnostic',certificates:'certificate',tests:'test',activations:'activate',reconcile:'reconcile',resume:'resume',restorations:'restore' } as Record<string,string>)[path[1]!];
    if (!kind) notFound();
    const b = object(input, ['address','description','port','servername','candidate_port','connect_timeout_ms','request_timeout_ms','control_version','reason','action','pem','purpose','release_id']);
    const fingerprint = digest({path,b});
    const reserved = await this.db.transaction(async (tx) => {
      const old = await tx.request(actor,this.environment,'client-'+kind,key);
      if (old) { if (old.fingerprint !== fingerprint) conflict('IDEMPOTENCY_CONFLICT','原请求标识已用于其他参数。'); return { existing: old.response }; }
      if (!(await tx.authorized(actor))) throw new ConnectionError(403,'FORBIDDEN','管理权限已失效。');
      const id = path[0] ?? randomUUID();
      if (path.length) {
        const current=await tx.asset(id);
        if (!current || current.kind!=='client' || current.environment!==this.environment) notFound();
        const state=current.state as unknown as ClientState;
        if(state.generating_delivery && ['update','certificate','generate','test','activate'].includes(kind))conflict('OPERATION_UNKNOWN','原生成请求尚未确认，请先核实原请求。');
        if (state.active_request) conflict('OPERATION_IN_PROGRESS','原请求仍在处理，请先使用原请求标识核实。');
        if ((kind==='update' || (kind==='generate' && b.control_version!==undefined)) && integer(b.control_version)!==state.control_version) conflict('REVISION_CONFLICT','Client 配置已变化。');
        if (['update','certificate','generate','test','activate'].includes(kind)) {
          for (const link of state.links) {
            const c=await tx.get(String(link.connection_id));
            const op=c?.operations.find((o)=>o.operation_id===link.operation_id);
            if (op && !['passed','failed','converged','superseded'].includes(op.status)) conflict('OPERATION_IN_PROGRESS','请先核实当前通信操作。');
          }
        }
        state.active_request={key,kind};
        await tx.saveAsset(current);
      }
      const pending = { id, status:'unknown', request_kind:kind, message:'请求已受理，正在核实结果。' };
      await tx.record(actor,this.environment,'client-'+kind,key,{fingerprint,response:pending});
      return { id };
    });
    if ('existing' in reserved) {
      if(kind==='generate' && (reserved.existing as {status?:string})?.status==='unknown')return this.read(actor,['requests','lookup'],new URLSearchParams({kind:'generate'}),key);
      return kind==='generate'?this.generatedResponse(actor,reserved.existing):reserved.existing;
    }
    const id = reserved.id!;
    let response: unknown;
    try {
      let a: ConnectionAsset & {state: ClientState};
      if (kind === 'create' || kind === 'update') {
        const previous = kind === 'update' ? await this.get(id) : undefined;
        if (previous && integer(b.control_version) !== previous.state.control_version) conflict('REVISION_CONFLICT','Client 配置已变化。');

        const old = previous?.state;
        const target = this.onboarding.adapter.validateTarget({ address: String(b.address ?? old?.address ?? ''), port: Number(b.port ?? old?.port ?? 18443), servername: String(b.servername ?? old?.servername ?? 'xyuno-client') });
        const candidate_port = Number(b.candidate_port ?? old?.candidate_port ?? 18444);
        if (!Number.isInteger(candidate_port) || candidate_port < 1 || candidate_port > 65535 || candidate_port === target.port) invalid('候选端口必须有效且不同于服务端口。');
        const timeout = (value: unknown, fallback: number, max: number) => { const n = value === undefined ? fallback : value; if (typeof n !== 'number' || !Number.isInteger(n) || n < 100 || n > max) invalid('超时配置超出允许范围。'); return n; };
        a = { id, kind:'client',environment:this.environment,node_id:previous?.node_id ?? 'client-'+id,actor,created_at:previous?.created_at ?? new Date().toISOString(),state:{
          ...target, candidate_port, credential_ref: old?.credential_ref ?? this.credentialRef, description: b.description === undefined ? old?.description ?? '' : String(b.description).slice(0,500),
          connect_timeout_ms:timeout(b.connect_timeout_ms,old?.connect_timeout_ms ?? 3000,10000), request_timeout_ms:timeout(b.request_timeout_ms,old?.request_timeout_ms ?? 10000,120000),
          control_version:(old?.control_version ?? 0)+1,updated_at:new Date().toISOString(),diagnostics:old?.address===target.address && old?.port===target.port && old?.servername===target.servername ? old.diagnostics : [],certificates:old?.certificates ?? [],active_request:old?.active_request,
          certificate_delivery:old?.address===target.address && old?.servername===target.servername ? old.certificate_delivery : undefined,
          data_certificate_id:old?.address===target.address && old?.servername===target.servername ? old.data_certificate_id : undefined,control_certificate_id:old?.address===target.address && old?.servername===target.servername ? old.control_certificate_id : undefined,links:[],status:'draft',runs:old?.runs ?? []
        }};
        delete a.state.active_request; response=this.view(a);
        await this.db.transaction(async(tx)=>{
          const current=await tx.asset(a.id);
          const active=current?.state.active_request as {key?:string}|undefined;
          if(active && active.key!==key)conflict('OPERATION_IN_PROGRESS','Client 正由其他原请求处理。');
          await tx.saveAsset(a);
          await tx.completeRequest(actor,this.environment,'client-'+kind,key,{fingerprint,response});
        });
      } else {
        a=await this.get(id);
        if (kind === 'diagnostic') {
          const data = a.state.data_certificate_id ? await this.db.transaction((tx)=>tx.asset(a.state.data_certificate_id!)) : undefined;
          const pin = (data?.state.result as unknown as PublicCertificate|undefined)?.certificate.fingerprint256;
          const result = await this.onboarding.write(actor,'diagnostic',{ environment:this.environment,node_id:a.node_id,address:a.state.address,port:a.state.port,servername:a.state.servername,expectedFingerprint:pin,connect_timeout_ms:a.state.connect_timeout_ms,request_timeout_ms:a.state.request_timeout_ms,reason:'诊断 Client 连通性' },key+'-diagnostic') as Record<string,unknown>;
          a.state.diagnostics.unshift({id:result.id,created_at:result.created_at,target:{address:a.state.address,port:a.state.port,servername:a.state.servername},layers:result.layers,status:result.status,error:(result.state as Record<string,unknown>)?.error});
          a.state.status=result.status==='complete' && result.layers ? 'diagnosed' : result.status==='failed' ? 'failed' : 'unknown'; await this.save(a); response=this.view(a);
        } else if(kind==='generate'){
          response=await this.generate(actor,a,key,fingerprint);
        } else if (kind === 'certificate') {

          const purpose = b.purpose ?? 'data'; if (purpose !== 'data' && purpose !== 'control') invalid('证书用途错误。');
          const service = purpose === 'data' ? this.onboarding : this.controlOnboarding;
          const result = await service.write(actor,'certificate',{environment:this.environment,node_id:a.node_id,address:a.state.address,servername:a.state.servername,action:b.action,pem:b.pem,reason:`${purpose}通道证书`},key+'-'+purpose) as Record<string,unknown>;
          const material = result.certificate as PublicCertificate['certificate'] | undefined;
          if (result.status === 'complete' && material) {
            const other = purpose === 'data' ? a.state.control_certificate_id : a.state.data_certificate_id;
            if (other) {
              const old = await this.db.transaction((tx)=>tx.asset(other));
              const oldMaterial = old?.state.result as unknown as PublicCertificate | undefined;
              if (oldMaterial && (oldMaterial.certificate.fingerprint256 === material.fingerprint256 || (oldMaterial.public_key_fingerprint && oldMaterial.public_key_fingerprint === result.public_key_fingerprint))) invalid('控制与数据通道必须使用不同证书及独立密钥。');
            }
            a.state[purpose === 'data' ? 'data_certificate_id' : 'control_certificate_id']=String(result.id);
          }
          if(result.status==='complete')delete a.state.certificate_delivery;
          a.state.certificates.unshift({id:result.id,created_at:result.created_at,purpose,status:result.status,certificate:material,certificate_ref:result.certificate_ref,trust_ref:result.trust_ref,error:(result.state as Record<string,unknown>)?.error});
          a.state.control_version++; a.state.updated_at=new Date().toISOString(); await this.save(a); response=this.view(a);
        } else { response=await this.operation(actor,a,kind,b,key); }
      }
    } catch(error) {
      response = { id,status:error instanceof ConnectionError ? 'failed':'unknown',error:error instanceof ConnectionError ? error.message : '操作结果尚未确认，请使用原请求标识核实。' };
    }
    if (response && typeof response==='object' && 'address' in response)
      {const current=await this.get(id);response={...response,installation:await this.installation(current),certificate_delivery:await this.deliveryProjection(current,actor),certificate_generation:await this.generationPolicy(current,actor)};}
    await this.db.transaction(async(tx)=>{
      const current=await tx.asset(id);
      if (current && (current.state.active_request as {key?:string}|undefined)?.key===key) {
        delete current.state.active_request; await tx.saveAsset(current);
      }
      if (!(await tx.authorized(actor))) response={id,status:'unknown',error:'管理权限已变化，原处理结果保留待核实。'};
      await tx.completeRequest(actor,this.environment,'client-'+kind,key,{fingerprint,response});
    });
    return response;
  }
  private async operation(actor: string, a: ConnectionAsset & {state: ClientState}, kind: string, b: Record<string,unknown>, key: string) {
    // Different environments may point at different authoritative Client databases. Never combine their peer lists.
    const all = (await this.db.transaction((tx)=>tx.assets('client'))).filter(client => client.environment === this.environment) as (ConnectionAsset & {state:ClientState})[];
    if (kind === 'reconcile' || kind === 'resume') {
      for (const original of [...a.state.runs].reverse()) {
        const children=original.children as Record<string,unknown>[]|undefined;
        if (!children) continue;
        for (const child of children) {
          if (!child.request_key || !child.direction) continue;
          const req=await this.db.transaction(async(tx)=>
            await tx.request(actor,this.environment,'test',String(child.request_key)) ??
            await tx.request(actor,this.environment,'activate',String(child.request_key)));
          const op=req?.response as Record<string,unknown>|undefined;
          if (!op?.operation_id) continue;
          let link=a.state.links.find((l)=>l.direction===child.direction);
          if (!link && child.connection_id) { link={direction:child.direction,connection_id:child.connection_id,revision:child.revision}; a.state.links.push(link); }
          if (link && !link.operation_id) Object.assign(link,{operation_id:op.operation_id,...(original.kind==='test'?{test_id:op.operation_id}:{})});
        }
      }
      await this.save(a);
      if (!a.state.links.length) return {...this.view(a),readiness_error:'原请求尚未确认到节点操作，未重新发送；请核对原请求状态。'};
    }
    if (kind === 'test') {
      const catalog = await this.connections.read(actor,['catalog'],new URLSearchParams(),undefined) as { current_admin: {node_id:string;bindings:unknown[]}|null };
      if (!catalog.current_admin) { a.state.status='pending_identity'; await this.save(a); return {...this.view(a),readiness_error:'当前 Admin 尚未部署独立通信身份。连通诊断与证书处理仍可使用。'}; }
      for (const c of all) if (!c.state.data_certificate_id || !c.state.control_certificate_id) {
        a.state.status='pending_identity'; await this.save(a); return {...this.view(a),readiness_error:'请先为所有已登记 Client 配置独立的数据和控制证书。'};
      }
    }
    if (kind==='test' || kind==='activate') {
      for(const client of all){
        const installation=await this.installation(client);
        if(!installation.ready){
          a.state.status='pending_identity';await this.save(a);
          return {...this.view(a),installation:await this.installation(a),readiness_error:installation.reason};
        }
      }
    }
    const run = { id:randomUUID(),kind,request_key:key,created_at:new Date().toISOString(),children:[] as Record<string,unknown>[] };
    a.state.runs.push(run); a.state.status = kind === 'test' ? 'testing' : 'activating';
    await this.save(a); // Parent intent and each child identity survive lost responses.
    try {
      for (const direction of directions) {
        let link = a.state.links.find((l)=>l.direction===direction);
        const childKey = digest({key,client:a.id,direction,kind});
        const child: Record<string,unknown> = {direction,request_key:childKey,stage:'pending'};
        run.children.push(child); await this.save(a);
        if (kind === 'test') {
          const clients = [], endpoints = [];
          for (const c of all) {
            const asset = await this.db.transaction((tx)=>tx.asset(c.state.data_certificate_id!));
            const cert = asset?.state.result as unknown as PublicCertificate;
            clients.push({node_id:c.node_id,name:c.state.description||c.state.address,certificate_ref:cert.certificate_ref,trust_ref:cert.trust_ref,credential_ref:c.state.credential_ref ?? this.credentialRef});
            endpoints.push({node_id:c.node_id,address:c.state.address,port:c.state.port,servername:c.state.servername,candidate_port:c.state.candidate_port,connect_timeout_ms:c.state.connect_timeout_ms,request_timeout_ms:c.state.request_timeout_ms});
          }
          const list = await this.connections.read(actor,[],new URLSearchParams({environment:this.environment,direction}),undefined) as {items:Record<string,unknown>[]};
          const current = list.items[0];
          // The operator's API choice for this direction rides in the configuration; a direction never authorized keeps the defaults.
          const chosen = (await this.db.transaction((tx)=>tx.authorizations(this.environment))).find((row)=>row.direction===direction);
          const api_authorization = chosen ? {rules:serviceApiRules(direction,chosen.apis)} : undefined;
          const config = {environment:this.environment,direction,profile_id:'clients-'+digest({direction,clients,endpoints,...(chosen?{apis:chosen.apis}:{})}).slice(0,24),label:'内部 Client 通信',timeout_profile_ref:'standard-v1',clients,endpoints,...(api_authorization?{api_authorization}:{})};
          let c: Record<string,unknown>;
          if (current) {
            const detail = await this.connections.read(actor,[String(current.id)],new URLSearchParams(),undefined) as Record<string,unknown>;
            const revisions = detail.revisions as Record<string,unknown>[];
            c = await this.connections.write(actor,[String(current.id),'revisions'],{control_version:detail.control_version,base_revision:revisions.at(-1)!.revision,client_config:config,reason:'更新已登记 Client 服务配置'},childKey+'-revision') as Record<string,unknown>;
          } else c = await this.connections.write(actor,[],{environment:this.environment,direction,name:'内部 Client 通信',client_config:config,reason:'建立已登记 Client 通信'},childKey+'-create') as Record<string,unknown>;
          const revisions = c.revisions as Record<string,unknown>[], revision = revisions.at(-1)!.revision;
          link = {direction,connection_id:c.id,revision};
          a.state.links=a.state.links.filter((l)=>l.direction!==direction); a.state.links.push(link);
          Object.assign(child,{connection_id:c.id,revision,stage:'test'}); await this.save(a);
          const op = await this.connections.write(actor,[String(c.id),'tests'],{revision},childKey) as Record<string,unknown>;
          Object.assign(link,{operation_id:op.operation_id,test_id:op.operation_id,status:op.status});
          Object.assign(child,{operation_id:op.operation_id,stage:'complete'});
        } else {
          if (!link) invalid('请先测试 Client 配置。');
          const cid=String(link.connection_id);
          const c=await this.connections.read(actor,[cid],new URLSearchParams(),undefined) as Record<string,unknown>;
          let op: Record<string,unknown>;
          if (kind === 'activate') op=await this.connections.write(actor,[cid,'activations'],{control_version:c.control_version,revision:link.revision,test_id:link.test_id,reason:'启用 Client 服务配置'},childKey) as Record<string,unknown>;
          else if (kind === 'reconcile' || kind === 'resume') {
            const operation=(c.operations as Record<string,unknown>[]).find((o)=>o.operation_id===link!.operation_id) ?? notFound();
            if (kind==='reconcile' && !['unknown','partial'].includes(String(operation.status))) {
              Object.assign(link,{status:operation.status}); continue;
            }
            op=await this.connections.write(actor,[cid,'operations',String(link.operation_id),kind],{...(kind==='resume'?{operation_version:operation.version}:{}),reason:'核实 Client 原通信操作'},childKey) as Record<string,unknown>;
          } else invalid('暂不支持此恢复操作，请先核实原操作。');
          Object.assign(link,{operation_id:op.operation_id,status:op.status});
          Object.assign(child,{connection_id:cid,operation_id:op.operation_id,stage:'complete'});
        }
        await this.save(a);
      }
      return this.refresh(a);
    } catch(error) {
      a.state.status='unknown'; await this.save(a);
      return {...this.view(a),readiness_error:error instanceof ConnectionError ? error.message : '部分执行结果尚未确认，请核实原操作。'};
    }
  }
}
