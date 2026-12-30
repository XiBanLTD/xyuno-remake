// 对话用的 v1 Client：真实的模型准入与计费账本（隔离库）、受控的供应商桩、护栏桩（内容安全检查）。
// 在 client-harness 的基础上按 xinyuzhou-api 的 tests/split/model-admission-ledger.test.mjs 搭建，
// 回合的推理走 HttpProviderInference → 供应商桩，三次内容安全检查走护栏桩并逐次记录。
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanups } from '../cleanup';
import { ModerationService } from '../../../xyuno-backend/services/xinyuzhou-api/src/business/moderation/service.js';
import { synchronizeModels } from '../../../xyuno-backend/services/xinyuzhou-api/src/business/model-sync.js';
import { snapshotStore } from '../../../xyuno-backend/services/xinyuzhou-api/src/data/model-sync.js';
import { startClient } from './client-harness';
export type ProviderCall = { body: any; at: number; headers?: IncomingMessage['headers'] };
export type GuardCheck = { operation_id: string; request_id: string; direction: 'input' | 'output'; input_attribution: string; text: string };
export const MODEL = 'qwen-plus-direct';
/** 平台默认模型（V4 叫 bluecatfree）：经网关的灵芯路线，不走供应商注册表。 */
export const LINGXIN = 'qwen3.7-plus';
const read = async (req: IncomingMessage) => { let raw = ''; for await (const chunk of req) raw += chunk; return JSON.parse(raw); };
const json = (res: ServerResponse, value: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); return true; };
export async function startChatClient(name: string, options: { cardAccepted?: (text: string) => boolean; freeModel?: boolean; imageModel?: boolean; visual?: unknown } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'player-chat-'));
  const bindingFile = join(directory, 'bindings.json');
  const previousBindings = process.env.MODEL_PROVIDER_BINDINGS_FILE;
  process.env.MODEL_PROVIDER_BINDINGS_FILE = bindingFile;
  writeFileSync(bindingFile, '[]');
  cleanups.push(() => {
    if (previousBindings === undefined) delete process.env.MODEL_PROVIDER_BINDINGS_FILE; else process.env.MODEL_PROVIDER_BINDINGS_FILE = previousBindings;
    rmSync(directory, { recursive: true, force: true });
  });
  // 供应商桩：reply 决定正文，gate 可让回复停在上游，直到测试放行。
  const provider = {
    calls: [] as ProviderCall[],
    reply: (n: number): string | Promise<string> => `<narration>雨还在下。</narration><message who="陆时">第${n}次回复。</message>`,
    gate: undefined as undefined | { entered: () => void; release: Promise<void> },
  };
  // 护栏桩：与 Client 的 /internal/v1/inference-moderation 同协议，复用 Client 自己的 ModerationService。
  const checks: GuardCheck[] = [];
  const rejected = new Set<string>();
  /** 检测结果里带的标签：按被检文本给出（只有测试能设）。 */
  const labelled = new Map<string, string[]>();
  const moderationService = new ModerationService(
    [{ ref: 'test', mode: 'enforce', version: 'player-chat-1' }],
    { check: async (input: any) => ({ suggestion: rejected.has(input.text) ? 'block' : 'pass', request_id: input.operation_id, labels: labelled.get(input.text) ?? [], risk_level: 'R0' }) } as any,
    { save: async () => {} } as any,
  );
  // 被护栏拦截或检测不可用时，Client 另向同一个 peer 回报审计（204）。
  const audits: Array<{ path: string; body: any }> = [];
  const moderation = createServer(async (req, res) => {
    const body = await read(req);
    if (req.url !== '/internal/v1/inference-moderation') { audits.push({ path: req.url || '', body }); res.writeHead(204); res.end(); return; }
    checks.push({ operation_id: body.operation_id, request_id: body.request_id, direction: body.direction, input_attribution: body.input_attribution, text: body.text });
    json(res, { code: 'ok', data: await moderationService.check(body) });
  });
  await new Promise<void>(resolve => moderation.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => new Promise(resolve => { moderation.close(() => resolve(undefined)); moderation.closeAllConnections(); }));
  const client = await startClient(name, {
    ...(options.visual ? { visual: options.visual } : {}),
    inferenceModerationPeer: { origin: `http://127.0.0.1:${(moderation.address() as any).port}`, token: 'fixture-moderation-token-123456789012345', timeoutMs: 2000 },
    useRuntimeInference: true,
    modelSync: { target: { tenant_id: 'tenant-a', node_id: 'player' }, start: () => async () => {} },
    async upstreamHandler(req: IncomingMessage, res: ServerResponse) {
      if (req.url === '/qwen/v1/chat/completions') {
        const body = await read(req);
        provider.calls.push({ body, at: Date.now() });
        const n = provider.calls.length;
        if (provider.gate) { provider.gate.entered(); await provider.gate.release; }
        const text = await provider.reply(n);
        return json(res, { choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 } });
      }
      if (req.url === '/internal/v1/inference') {
        const body = await read(req);
        provider.calls.push({ body, at: Date.now(), headers: req.headers });
        const n = provider.calls.length;
        if (provider.gate) { provider.gate.entered(); await provider.gate.release; }
        const text = await provider.reply(n);
        return json(res, { choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 20, completion_tokens: 6, total_tokens: 26 } });
      }
      if (!['/internal/v1/external/reserve', '/internal/v1/external/finish'].includes(req.url || '')) return false;
      const body = await read(req);
      // 代网关：对同一份 PostgreSQL 账本函数记账。
      const owner = client.fixture.identities.get((req.headers.authorization || '').slice(7));
      const key = [owner.tenant_id, owner.user_id, req.headers['idempotency-key']];
      const ledger = client.fixture.db.schema + '_billing';
      if (req.url!.endsWith('/reserve')) {
        const { rows } = await client.fixture.db.query(`SELECT ${ledger}.reserve($1,$2,$3,$4,$5,$6) AS result`,
          [...key, JSON.stringify(body.model), body.model, body.messages.map((m: any) => m.content.length).reduce((a: number, b: number) => a + b, 0)]);
        const reservation = rows[0].result;
        if (!reservation.ok) return json(res, { error: { code: reservation.code } }, reservation.http);
        return json(res, { request: { status: 'running' } });
      }
      const { rows } = await client.fixture.db.query(`SELECT ${ledger}.finish($1,$2,$3,$4,$5,$6,NULL,$7) AS result`,
        [...key, body.error_code === 'provider_result_unknown' ? 'unknown' : body.error_code ? 'failed' : 'success', body.text?.length ?? null, body.usage ? JSON.stringify(body.usage) : null, body.error_code || '']);
      if (!rows[0].result.ok) throw new Error('账本 finish 失败');
      return json(res, { status: 'completed' });
    },
  });
  const { call, db, upstream } = client.fixture;
  const root = { actor: 'root' };
  const registered = await call('POST', '/admin/v1/providers', { name: 'qwen', base_url: upstream + '/qwen/v1', api_key: 'fixture-qwen', concurrency_limit: 4 }, root);
  const model = await call('POST', '/admin/v1/models', {
    id: MODEL, provider_id: registered.id, upstream_model: 'fixture-qwen-plus', context_tokens: 128000, output_tokens: 1024, output_parameter: 'max_tokens',
    allowed_tenants: ['tenant-a'], allowed_configurations: ['test'], enabled: false,
  }, root);
  // 批 2：回合原单计费的模型，网关账本不再按模型另收（否则一轮被收两次）。
  await call('POST', '/admin/v1/product/prices', options.freeModel ? { model: MODEL, mode: 'free', revision: 0, enabled: true } : { model: MODEL, mode: 'tokens', revision: 0, enabled: true, input_price: 1000, output_price: 2000, max_charge: 100 }, root);
  await call('POST', '/admin/v1/product/prices', { model: LINGXIN, mode: 'free', revision: 0, enabled: true }, root);
  await call('PATCH', '/admin/v1/models/' + MODEL, { revision: model.revision, enabled: true }, root);
  const credentialRef = 'fixture-ref-qwen';
  writeFileSync(bindingFile, JSON.stringify([{
    provider_id: registered.id, credential_ref: credentialRef,
    provider_revision: Number((await db.query('SELECT revision FROM model_providers WHERE id=$1', [registered.id])).rows[0].revision), base_url: upstream + '/qwen/v1',
  }]));
  const published = [{
    binding_digest: createHash('sha256').update(JSON.stringify([registered.id, credentialRef])).digest('hex'), id: MODEL, provider_id: registered.id,
    upstream_model: 'fixture-qwen-plus', display_name: MODEL, version: 1, context_tokens: 128000, output_tokens: 1024, thinking_levels: [],
    pricing_ref: `price:${MODEL}:1`, guardrail_policy_ref: 'test', permissions: [{ configuration_ids: ['test'], capabilities: ['text'] }],
  }, {
    id: LINGXIN, provider_id: 'lingxin', upstream_model: LINGXIN, display_name: LINGXIN, version: 1, context_tokens: 12000, output_tokens: 1000, thinking_levels: [],
    pricing_ref: `price:${LINGXIN}:1`, guardrail_policy_ref: 'test',
    permissions: [{ configuration_ids: ['test'], capabilities: ['text'] }],
  }];
  // 图片用途（批 6 的 C7）：下发给图片的是已绑定本地供应商的外部模型（快照准入只留下网关内置路线与已绑定的供应商模型），所以沿用 MODEL，另授 image 能力。
  if (options.imageModel) published[0].permissions = [{ configuration_ids: ['test'], capabilities: ['text', 'image'] }];
  const target = { tenant_id: 'tenant-a', node_id: 'player' };
  const store = await snapshotStore(db.pool, db.schema, target);
  const payload = JSON.stringify({ ...target, sequence: '1', models: published, ...(options.imageModel ? { purposes: [{ purpose: 'image', model: MODEL }] } : {}) });
  const event = { event_id: randomUUID(), sequence: '1', digest: createHash('sha256').update(payload).digest('hex'), emergency: false };
  // 模型准入的租约最长 30 秒：隔一段时间用同一版快照续一次，与 Client 里的同步循环等价。
  const renew = () => synchronizeModels(target, {
    latest: async () => ({ event }),
    snapshot: async () => ({ payload }),
    acknowledge: async () => ({ ok: true, lease_expires_at: new Date(Date.now() + 30_000).toISOString() }),
  } as any, store);
  await renew();
  const timer = setInterval(() => { void renew().catch(() => {}); }, 8_000);
  cleanups.push(() => clearInterval(timer));
  /** 给一个账号充值，使它能发起回合。 */
  async function fund(accountId: string, amount = 100000) {
    const user = (await db.query('SELECT tenant_id, upstream_user_id FROM accounts WHERE id=$1', [accountId])).rows[0];
    await db.query(`SELECT ${db.schema}_billing.adjust($1,$2,'pilot-credit',$3,'test')`, [user.tenant_id, user.upstream_user_id, amount]);
  }
  /** 护栏的检查按 operation_id 去重（同一结果在回放时会被再审一次，属同一次检测）。 */
  const operations = (from = 0) => [...new Map(checks.slice(from).map(item => [item.operation_id, item])).values()];
  return { ...client, provider, checks, audits, operations, rejected, labelled, fund, model: MODEL, ledgerRows: async () => (await db.query(`SELECT * FROM ${db.schema}_billing.executions ORDER BY request_id`)).rows };
}
