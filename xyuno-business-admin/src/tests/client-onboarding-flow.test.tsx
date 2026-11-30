// @vitest-environment jsdom
// 全流程 mock：用有状态的假 Service Admin API 模拟 Client 节点，从「添加服务」选择类别后走完后续四步，
// 只验证管理端自身的请求、幂等、结果未知恢复、步骤门槛与帮助指引，不代表真实 Client 已接入。
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminClient } from '@xinyuzhou/admin-ui/communication/client';
import { Manager, type ManagedClient } from '@xinyuzhou/admin-ui/communication';

const toastErrors = vi.hoisted(() => vi.fn());
vi.mock('sonner', async importOriginal => { const actual = await importOriginal<typeof import('sonner')>(); return { ...actual, toast: { ...actual.toast, error: toastErrors } }; });

const base = '/api/service-connections';
const privateMarker = 'mock-only-private-key-material';
type Kind = 'create' | 'generate' | 'test' | 'activate' | 'diagnostic';
type Call = { method: string; path: string; key: string | null; auth: string | null; body: unknown };

class MockServiceAdmin {
  client?: ManagedClient;
  online = false;
  calls: Call[] = [];
  unknownOnce = new Set<Kind>();
  private results = new Map<string, { kind: Kind; body: unknown }>();
  private effects = 0;
  get effectCount() { return this.effects; }
  clientOnline() { this.online = true; }
  private view(): ManagedClient {
    const client = this.client!;
    const ready = this.online && !!client.data_certificate_id && !!client.control_certificate_id;
    return { ...client, installation: { ready, reason: ready ? '当前控制节点已联机' : '尚未收到当前控制证书心跳', observed_at: ready ? new Date().toISOString() : null, control_version: client.control_version, verification: 'current-control-identity', data_plane_verified: false } };
  }
  private conflict(message: string) { return Response.json({ error: { message } }, { status: 409 }); }
  private apply(kind: Kind, body: Record<string, unknown>): ManagedClient | Response {
    const now = new Date().toISOString();
    const links = (status: string, converged: number | null) => (['business-to-client', 'client-to-business'] as const).map(direction => ({ direction, connection_id: direction, status, desired_revision: 1, last_converged_revision: converged, active_operation_id: null }));
    if (kind === 'create') {
      this.client = { id: 'client-1', node_id: 'client-node-1', address: String(body.address), description: String(body.description), port: Number(body.port), servername: String(body.servername), candidate_port: Number(body.port) + 1, connect_timeout_ms: Number(body.connect_timeout_ms), request_timeout_ms: Number(body.request_timeout_ms), control_version: 1, updated_at: now, status: 'draft', certificate_generation: { allowed: true }, authentication: { status: 'pending', message: '请先准备证书。' }, diagnostics: [], certificates: [], links: [], runs: [] };
    } else if (kind === 'generate') {
      const certificate = (fingerprint: string) => ({ issuer: 'Mock CA', serial: fingerprint, fingerprint256: fingerprint, not_before: '2020-01-01T00:00:00Z', not_after: '2099-01-01T00:00:00Z', revoked: false });
      this.client = { ...this.client!, status: 'pending_identity', data_certificate_id: 'data-cert', control_certificate_id: 'control-cert', certificate_generation: { allowed: false, reason: '已生成身份，请在维护流程轮换' }, certificate_delivery: { id: 'delivery-1', status: 'ready', download_available: true, expires_at: '2099-01-01T00:00:00Z' }, authentication: { status: 'pending', message: '等待 Client 控制节点联机。' },
        certificates: [{ id: 'data-cert', created_at: now, purpose: 'data', status: 'complete', certificate_ref: 'data-v1', trust_ref: 'data-ca-v1', certificate: certificate('data-fp') }, { id: 'control-cert', created_at: now, purpose: 'control', status: 'complete', certificate_ref: 'control-v1', trust_ref: 'control-ca-v1', certificate: certificate('control-fp') }] };
    } else if (kind === 'test') {
      if (!this.view().installation!.ready) return this.conflict('Client 控制节点尚未联机。');
      this.client = { ...this.client!, status: 'tested', links: links('tested', null), runs: [{ id: 'run-test', kind: 'test', created_at: now, children: [{ direction: 'business-to-client', revision: 1 }, { direction: 'client-to-business', revision: 1 }] }, ...this.client!.runs] };
    } else if (kind === 'diagnostic') {
      this.client = { ...this.client!, status: 'diagnosed', diagnostics: [{ id: 'diagnostic-' + this.effects, created_at: now, layers: Object.fromEntries(['icmp', 'tcp', 'tls', 'application'].map(layer => [layer, { status: 'passed', code: 'ok', message: '通过' }])) as NonNullable<ManagedClient['diagnostics'][number]['layers']> }, ...this.client!.diagnostics] };
    } else {
      if (this.client!.status !== 'tested') return this.conflict('请先完成通信测试。');
      this.client = { ...this.client!, status: 'converged', links: links('converged', 1), runs: [{ id: 'run-activate', kind: 'activate', created_at: now, children: [{ direction: 'business-to-client', revision: 1 }, { direction: 'client-to-business', revision: 1 }] }, ...this.client!.runs] };
    }
    this.effects++;
    return this.view();
  }
  fetch = async (url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers), method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const path = url.slice(base.length);
    this.calls.push({ method, path, key: headers.get('Idempotency-Key'), auth: headers.get('Authorization'), body });
    if (method === 'GET') {
      if (path === '/capabilities') return Response.json({ diagnostics: true, certificate_issuing: true, certificate_import: true, certificate_generation: true });
      if (path.startsWith('/clients?')) return Response.json({ items: this.client ? [this.view()] : [], total: this.client ? 1 : 0, page: 1, page_size: 20 });
      if (path.startsWith('/clients/requests/lookup')) {
        const stored = this.results.get(headers.get('Idempotency-Key') ?? '');
        return stored ? Response.json(stored.body) : Response.json({ error: { message: '找不到原请求。' } }, { status: 404 });
      }
      if (path.includes('/download?') && path.includes('file=generated')) return new Response(new Blob([`-----BEGIN PRIVATE KEY-----\n${privateMarker}\n-----END PRIVATE KEY-----`], { type: 'application/gzip' }));
      if (path === '/clients/' + this.client?.id) return Response.json(this.view());
      return Response.json({ error: { message: '找不到指定记录。' } }, { status: 404 });
    }
    const key = headers.get('Idempotency-Key');
    if (!key) return Response.json({ error: { message: '需要有效的 Idempotency-Key。' } }, { status: 400 });
    const replay = this.results.get(key);
    if (replay) return Response.json(replay.body);
    const kind: Kind | undefined = path === '/clients' ? 'create' : path.endsWith('/certificates/generate') ? 'generate' : path.endsWith('/tests') ? 'test' : path.endsWith('/activations') ? 'activate' : path.endsWith('/diagnostics') ? 'diagnostic' : undefined;
    if (!kind) return Response.json({ error: { message: '未模拟的操作。' } }, { status: 404 });
    const result = this.apply(kind, body ?? {});
    if (result instanceof Response) return result;
    this.results.set(key, { kind, body: result });
    if (this.unknownOnce.delete(kind)) return Response.json({ ...result, request_status: 'unknown', message: '原请求结果尚未确认' });
    return Response.json(result);
  };
}

let react: Root, host: HTMLDivElement, api: MockServiceAdmin, createObjectURL: ReturnType<typeof vi.fn<(obj: Blob | MediaSource) => string>>;
beforeEach(() => {
  toastErrors.mockClear(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); sessionStorage.clear();
  const stored = new Map<string, string>(); vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key) });
  const NativeURL = URL; createObjectURL = vi.fn((_obj: Blob | MediaSource) => 'blob:mock-package');
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = createObjectURL; static revokeObjectURL = vi.fn(); });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  api = new MockServiceAdmin(); vi.stubGlobal('fetch', vi.fn(api.fetch));
  host = document.createElement('div'); document.body.append(host); react = createRoot(host);
});
afterEach(async () => { vi.restoreAllMocks(); await act(async () => react.unmount()); host.remove(); vi.unstubAllGlobals(); });

const dialog = () => document.querySelector('[role="dialog"]');
const button = (text: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === text);
async function click(text: string) { const target = button(text); expect(target, `找不到按钮「${text}」`).toBeDefined(); expect(target!.disabled, `按钮「${text}」不可用`).toBe(false); await act(async () => target!.click()); }
async function settle() { await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); }); }
async function fill(label: string, value: string) {
  const element = [...document.querySelectorAll('label')].find(field => field.firstElementChild?.textContent === label)!.querySelector('input,textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
}
const currentStep = () => document.querySelector('[aria-label="Client 接入步骤"] [aria-current="step"]')?.textContent ?? '';
const completedSteps = () => [...document.querySelectorAll('[aria-label="Client 接入步骤"] li')].filter(item => item.getAttribute('data-complete') === 'true').length;
async function expectStepHelp(text: string) {
  const help = document.querySelector('[aria-label="本步骤帮助"]')!;
  expect(help).not.toBeNull(); expect(help.textContent).not.toContain(text);
  await click('查看操作说明'); expect(help.textContent).toContain(text); await click('收起');
}
const render = () => act(async () => react.render(<Manager actor="mock-admin" client={new AdminClient('/api', 'mock-token')}/>));

it('walks the five Client onboarding steps against a simulated Client and Service Admin', async () => {
  await render();
  expect(host.textContent).toContain('尚未添加服务');

  // 1 服务配置
  await click('添加服务'); await click('下一步');
  expect(currentStep()).toContain('服务配置');
  await expectStepHelp('TLS 服务名称须与证书中的名称一致');
  await fill('IP 地址', '10.20.30.40'); await fill('说明', 'mock Client'); await click('保存并下一步');
  const create = api.calls.find(call => call.method === 'POST' && call.path === '/clients')!;
  expect(create.body).toEqual({ address: '10.20.30.40', description: 'mock Client', port: 18443, servername: 'xyuno-client', connect_timeout_ms: 3000, request_timeout_ms: 10000 });

  // 2 证书准备：后台生成并下载部署包
  expect(dialog()?.textContent).toContain('证书 · 10.20.30.40');
  await expectStepHelp('通过受保护通道传到 Client');
  await click('生成并下载部署包'); await settle();
  expect(api.calls.some(call => call.path === '/clients/client-1/download?file=generated&delivery_id=delivery-1' && call.auth === 'Bearer mock-token')).toBe(true);
  expect(createObjectURL).toHaveBeenCalledOnce();
  expect(document.body.textContent).not.toContain(privateMarker);
  expect(currentStep()).toContain('证书准备'); expect(completedSteps()).toBe(3);
  await click('下一步');

  // 3 安装联机：Client 未上线前不能进入下一步
  expect(currentStep()).toContain('安装联机');
  await expectStepHelp('sh ./configure.sh');
  expect(document.querySelector('[aria-label="安装配置"]')?.textContent).toContain('尚未收到当前控制证书心跳');
  expect(button('下一步')!.disabled).toBe(true);
  api.clientOnline(); await click('检查控制节点联机'); await settle();
  expect(document.querySelector('[aria-label="安装配置"]')?.textContent).toContain('当前控制节点已联机');
  await click('下一步');

  // 4 测试与启用
  expect(currentStep()).toContain('测试与启用');
  expect(button('重新检测')).toBeUndefined();
  expect(document.querySelector('[aria-label="连通检测步骤"]')).toBeNull();
  await expectStepHelp('两个方向都显示「已启用」');
  expect(button('启用')!.disabled).toBe(true);
  await click('测试通信'); await settle();
  expect(dialog()?.textContent).toContain('通信测试通过');
  await click('启用'); await settle();
  expect(document.querySelector('[aria-label="Client 接入步骤"]')).toBeNull();
  const links = document.querySelector('[aria-label="通信状态"]')!.textContent!;
  expect(links).toContain('下发'); expect(links).toContain('回传'); expect(links.match(/已启用/g)).toHaveLength(2);
  expect(document.querySelector('[aria-label="执行记录"]')?.textContent).toContain('启用配置');

  // 管理端自身约束：每个写请求都带新幂等键，所有请求都带管理凭据，待确认请求已清理，无报错
  const writes = api.calls.filter(call => call.method === 'POST');
  expect(writes.map(call => call.path)).toEqual(['/clients', '/clients/client-1/certificates/generate', '/clients/client-1/tests', '/clients/client-1/activations']);
  expect(new Set(writes.map(call => call.key)).size).toBe(4);
  expect(api.calls.every(call => call.auth === 'Bearer mock-token')).toBe(true);
  expect(api.effectCount).toBe(4);
  expect(sessionStorage.getItem('client-onboarding:request:mock-admin')).toBeNull();
  expect(toastErrors).not.toHaveBeenCalled();
});

it('recovers an unknown test result by looking up the original request instead of resending it', async () => {
  api.unknownOnce.add('test');
  await render();
  await click('添加服务'); await click('下一步'); await fill('IP 地址', '10.20.30.40'); await click('保存并下一步');
  await click('生成并下载部署包'); await settle(); await click('下一步');
  api.clientOnline(); await click('检查控制节点联机'); await settle(); await click('下一步');

  await click('测试通信'); await settle();
  const pending = JSON.parse(sessionStorage.getItem('client-onboarding:request:mock-admin')!);
  expect(pending).toMatchObject({ kind: 'test' });
  expect(toastErrors).toHaveBeenCalledWith('测试通信失败', expect.objectContaining({ description: '原请求结果尚未确认' }));
  expect(button('启用')!.disabled).toBe(true);
  const closeButton = document.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!; await act(async () => closeButton.click());
  expect(dialog()).not.toBeNull();

  await click('查询原请求'); await settle();
  const lookup = api.calls.find(call => call.path === '/clients/requests/lookup?kind=test')!;
  expect(lookup.key).toBe(pending.key);
  expect(api.calls.filter(call => call.method === 'POST' && call.path.endsWith('/tests'))).toHaveLength(1);
  expect(api.effectCount).toBe(3);
  expect(sessionStorage.getItem('client-onboarding:request:mock-admin')).toBeNull();
  expect(dialog()?.textContent).toContain('通信测试通过');
  await click('启用'); await settle();
  expect(document.querySelector('[aria-label="Client 接入步骤"]')).toBeNull();
});

it('opens the read-only onboarding guide from the list and closes it without an unsaved prompt', async () => {
  await render();
  await click('接入指引');
  const guide = document.querySelector('[aria-label="Client 接入指引"]')!;
  expect([...guide.querySelectorAll('h3')].map(item => item.textContent)).toEqual(['1. 服务类别', '2. 服务配置', '3. 证书准备', '4. 安装联机', '5. 测试与启用']);
  expect(guide.textContent).toContain('CLIENT_INTERNAL_PORT');
  expect(guide.textContent).toContain('不含 CA 私钥和应用凭据');
  await click('取消');
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(dialog()).toBeNull();
  expect(api.calls.filter(call => call.method === 'POST')).toHaveLength(0);
});

async function seedEnabled() {
  const write = (path: string, body = {}) => api.fetch(base + path, { method: 'POST', headers: { 'Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(body) });
  await write('/clients', { address: '10.20.30.40', description: '已启用 Client', port: 18443, servername: 'xyuno-client', connect_timeout_ms: 3000, request_timeout_ms: 10000 });
  await write('/clients/client-1/certificates/generate');
  api.clientOnline();
  await write('/clients/client-1/tests');
  await write('/clients/client-1/activations');
  api.calls = [];
}

it('shows a single diagnostic flow for an enabled Client and rechecks without running onboarding operations', async () => {
  await seedEnabled(); await render(); await click('接入配置');
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(document.querySelector('[aria-label="Client 接入步骤"]')).toBeNull();
  expect(document.querySelectorAll('[aria-label="连通检测步骤"]')).toHaveLength(1);
  for (const title of ['上一步', '下一步', '取消', '测试通信', '启用']) expect(button(title)).toBeUndefined();
  await click('重新检测'); await settle();
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(document.querySelector('[aria-label="Client 接入步骤"]')).toBeNull();
  expect(document.querySelectorAll('[aria-label="连通检测步骤"]')).toHaveLength(1);
  expect(api.calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual(['/clients/client-1/diagnostics']);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!.click());
  expect(dialog()).toBeNull(); expect(document.querySelector('[role="alertdialog"]')).toBeNull();
});

it('keeps maintenance available after the enabled Client heartbeat expires without returning to onboarding', async () => {
  await seedEnabled(); api.online = false; await render(); await click('接入配置');
  expect(document.querySelector('[aria-label="Client 接入步骤"]')).toBeNull();
  await click('维护接入配置');
  for (const title of ['编辑服务配置', '生成或上传证书', '检查控制节点联机', '下载安装脚本', '下载接入配置']) expect(button(title)?.disabled).toBe(false);
  expect(document.querySelector('[aria-label="Client 证书"]')?.textContent).toContain('数据证书');
  expect(document.querySelector('[aria-label="安装配置"]')?.textContent).toContain('尚未收到当前控制证书心跳');
  expect(document.querySelector('[aria-label="Client 接入步骤"]')).toBeNull();
  await click('编辑服务配置');
  expect(dialog()?.textContent).toContain('编辑服务配置');
  await click('取消');
  expect(button('收起维护配置')).toBeDefined();
  await click('收起维护配置');
  expect(button('重新检测')).toBeDefined();
  await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(dialog()).toBeNull(); expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await click('接入配置');
  expect(button('维护接入配置')).toBeDefined();
  expect(button('收起维护配置')).toBeUndefined();
});

it('keeps list diagnostics in one dialog after the result returns', async () => {
  await seedEnabled(); await render(); await click('检测'); await settle();
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(dialog()?.textContent).toContain('连通性检测');
  expect(document.querySelectorAll('[aria-label="连通检测步骤"]')).toHaveLength(1);
  expect(document.querySelector('[aria-label="Client 服务配置"]')).toBeNull();
  await click('重新检测'); await settle();
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(api.calls.filter(call => call.method === 'POST').map(call => call.path)).toEqual(['/clients/client-1/diagnostics', '/clients/client-1/diagnostics']);
});

it('keeps an uncertain list diagnostic in its own dialog and recovers the original request', async () => {
  await seedEnabled(); api.unknownOnce.add('diagnostic'); await render(); await click('检测'); await settle();
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(dialog()?.textContent).toContain('请求结果尚未确认');
  expect(button('重新检测')!.disabled).toBe(true);
  const pending = JSON.parse(sessionStorage.getItem('client-onboarding:request:mock-admin')!);
  await act(async () => document.querySelector<HTMLButtonElement>('[data-slot="dialog-close"]')!.click());
  expect(dialog()).not.toBeNull();
  await click('查询原请求'); await settle();
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  expect(sessionStorage.getItem('client-onboarding:request:mock-admin')).toBeNull();
  expect(api.calls.find(call => call.path === '/clients/requests/lookup?kind=diagnostic')?.key).toBe(pending.key);
  expect(api.calls.filter(call => call.method === 'POST')).toHaveLength(1);
});
