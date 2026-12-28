import { randomUUID } from 'node:crypto';
import type { ConnectionOnboardingAdapter, ConnectionAsset, PublicCertificate } from '../ports/connection-onboarding.js';
import type { ConnectionRepository } from '../ports/service-connections.js';
import { ConnectionError, conflict, digest, invalid, notFound, object, string } from './connection-profiles.js';

export class ConnectionOnboarding {
  constructor(private readonly db: ConnectionRepository, readonly adapter: ConnectionOnboardingAdapter) {}
  capabilities() { return this.adapter.capabilities(); }
  /** Newest `limit` assets of the kind (default 100, 1-100) across environments; `cursor` is the id of the last asset of the previous page. */
  async list(kind: 'certificate' | 'diagnostic', q: URLSearchParams) {
    const limitText = q.get('limit'), cursor = q.get('cursor') || null;
    let limit = 100;
    if (limitText) {
      limit = /^\d{1,6}$/.test(limitText) ? Number(limitText) : 0;
      if (limit < 1 || limit > 100) invalid('每页条数必须为 1 至 100 的整数。');
    }
    if (cursor !== null && cursor.length > 160) invalid('分页位置不正确。');
    return this.db.transaction(async (tx) => {
      if (cursor !== null && (await tx.asset(cursor))?.kind !== kind) invalid('分页位置不正确。');
      const rows = await tx.assetPage(kind, cursor, limit + 1), items = rows.slice(0, limit), hasMore = rows.length > limit;
      return { items, has_more: hasMore, next_cursor: hasMore ? items[items.length - 1]!.id : null };
    });
  }
  async download(id: string, file: string) {
    if (!['certificate','chain','ca'].includes(file)) invalid('下载类型错误。');
    const asset = await this.db.transaction((tx) => tx.asset(id));
    if (!asset || asset.kind !== 'certificate' || asset.state.status !== 'complete') notFound();
    const material = asset.state.result as unknown as PublicCertificate;
    const pem = file === 'certificate' ? material.certificate_pem : file === 'chain' ? material.chain_pem : material.ca_pem;
    if (!pem) throw new ConnectionError(409, 'MATERIAL_NOT_READY', '当前记录没有可下载的此项公开证书。');
    return { filename: `${asset.node_id}-${file}.pem`, content: pem };
  }
  async write(actor: string, kind: 'diagnostic' | 'certificate', input: unknown, header: unknown) {
    const keys = kind === 'diagnostic' ? ['environment','node_id','address','port','servername','expectedFingerprint','connect_timeout_ms','request_timeout_ms','reason'] :
      ['environment','node_id','action','pem','servername','address','reason'];
    const b = object(input, keys);
    const environment = string(b.environment), node_id = string(b.node_id), reason = string(b.reason, 500);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/.test(node_id)) invalid('Client 节点标识格式错误。');
    if (typeof header !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(header)) invalid('需要有效的 Idempotency-Key。');
    const key = header, fingerprint = digest(b), requestKind = `onboarding-${kind}`;
    const target = kind === 'diagnostic' ? this.adapter.validateTarget({ address: b.address as string, port: b.port as number, servername: b.servername as string,expectedFingerprint:b.expectedFingerprint as string|undefined,connect_timeout_ms:b.connect_timeout_ms as number|undefined,request_timeout_ms:b.request_timeout_ms as number|undefined }) : undefined;
    if (kind === 'certificate') {
      if (b.action !== 'issue' && b.action !== 'import') invalid('证书操作错误。');
      if (typeof b.pem !== 'string' || b.pem.length > 32768 || /PRIVATE KEY/.test(b.pem)) invalid('仅允许上传受限大小的公开 CSR 或证书链，禁止私钥。');
      string(b.servername, 253);
    }
    const reservation = await this.db.transaction(async (tx) => {
      const old = await tx.request(actor, environment, requestKind, key);
      if (old) {
        if (old.fingerprint !== fingerprint) conflict('IDEMPOTENCY_CONFLICT', '同一请求标识已用于不同参数。');
        const response = old.response as {id?:string;status?:string};
        const saved = response.id ? await tx.asset(response.id) : undefined;
        if (saved && saved.state.status !== 'pending') return { existing: { ...saved,operation_id:saved.id,status:saved.state.status,...(saved.state.result as object ?? {}) } };
        return { existing: old.response };
      }
      if (!(await tx.authorized(actor))) throw new ConnectionError(403,'FORBIDDEN','管理权限已失效。');
      const asset: ConnectionAsset = { id: randomUUID(), kind, environment, node_id, actor, created_at: new Date().toISOString(),
        state: { status: 'pending', reason, ...(target ? { target } : { action: b.action, servername: b.servername }) } };
      const pending = { ...asset, operation_id: asset.id, status: 'pending' };
      await tx.saveAsset(asset);
      await tx.record(actor, environment, requestKind, key, { fingerprint, response: pending });
      return { asset };
    });
    if ('existing' in reservation) return reservation.existing;
    const asset = reservation.asset!;
    try {
      // Network and signing run after the durable intent commits; never while holding the DB lock.
      const result = kind === 'diagnostic' ? await this.adapter.diagnose(target!) : await this.adapter.certificate({
        action: b.action as 'issue' | 'import', pem: b.pem as string, node_id, environment, servername: b.servername as string, address: b.address as string | undefined
      });
      asset.state = { ...asset.state, status: 'complete', result };
    } catch (error) {
      // A signing process may finish after its caller loses the result. This request is never blindly repeated.
      asset.state = { ...asset.state, status: error instanceof ConnectionError ? 'failed' : 'unknown', error: error instanceof ConnectionError ? error.message : '诊断或证书处理失败，请核实输入及服务配置。' };
    }
    const response = { ...asset, operation_id: asset.id, status: asset.state.status, ...(kind === 'diagnostic' && asset.state.result ? asset.state.result as object : {}), ...(kind === 'certificate' && asset.state.result ? asset.state.result as object : {}) };
    await this.db.transaction(async (tx) => {
      if (!(await tx.authorized(actor))) {
        asset.state = {...asset.state,status:'unknown',error:'处理期间管理权限已失效，结果保留待授权核实。'};
        Object.assign(response,{status:'unknown',state:asset.state});
      }
      await tx.saveAsset(asset);
      await tx.completeRequest(actor, environment, requestKind, key, { fingerprint, response });
    });
    return response;
  }
}
