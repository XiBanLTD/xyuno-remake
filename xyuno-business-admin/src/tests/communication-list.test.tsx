// @vitest-environment jsdom
import { chooseSelect } from './ui-controls';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Manager, Editor, type Catalog, type Profile } from '@xinyuzhou/admin-ui/communication';
import { AdminClient } from '@xinyuzhou/admin-ui/communication/client';
import { ListToolbar } from '@/live/shared/lists/list-toolbar';

let react: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sessionStorage.clear();
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value), removeItem: (key: string) => stored.delete(key) });
  host = document.createElement('div'); document.body.append(host); react = createRoot(host);
});
afterEach(async () => {
  await act(async () => react.unmount()); host.remove(); vi.unstubAllGlobals();
});
async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find(b => b.textContent?.trim() === text)!;
  expect(button).toBeDefined(); await act(async () => button.click());
}
async function editName(value: string) {
  const input = [...document.querySelectorAll('[role="dialog"] label')].find(l => l.firstElementChild?.textContent === '连接名称')!.querySelector('input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const render = () => react.render(<Manager actor="test-admin" app="business" client={new AdminClient('/api', 'test')}
  renderToolbar={props => <ListToolbar embedded {...props} />} />);

const profile: Profile = { environment: 'dev', direction: 'business-to-client', profile_id: 'template-v1', label: '开发连接', endpoint_refs: ['endpoint-v1'], timeout_profile_ref: 'timeout-v1', bindings: [
  { node_id: 'business-a', role: 'caller', certificate_ref: 'business-cert-v1', trust_ref: 'trust-v1', credential_ref: 'bearer-v1' },
  { node_id: 'client-a', role: 'receiver', certificate_ref: 'client-cert-v1', trust_ref: 'trust-v1', credential_ref: 'bearer-v1' },
] };
const catalog: Catalog = { environments: ['dev'], profiles: [{ ...profile, node_ids: ['business-a', 'client-a'], executor_ready: true }] };
async function changeField(title: string, value: string) {
  const input = [...document.querySelectorAll('[role="dialog"] label')].find(label => label.firstElementChild?.textContent === title)!.querySelector('input, textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
it('submits only Client information while Admin identity and roles remain server controlled', async () => {
  const onSend = vi.fn();
  const assets = { endpoints: [{ref:'endpoint-v1',environment:'dev',direction:profile.direction}], timeouts: [{ref:'timeout-v1',environment:'dev',direction:profile.direction}], bindings: profile.bindings.map(binding => ({...binding,environment:'dev',direction:profile.direction})) };
  await act(async () => react.render(<Editor form={{kind:'create'}} catalog={{...catalog, assets}} busy={false} feedback={null} onClose={vi.fn()} onSend={onSend} />));
  await changeField('环境', 'dev'); await changeField('连接名称', '新的连接');
  await changeField('Client 名称', '客户节点');
  const fieldSelect = (title: string) => [...document.querySelectorAll('[role="dialog"] label')].find(l => l.firstElementChild?.textContent === title)!.querySelector('button')!;
  await chooseSelect(fieldSelect('Client 端点'),'endpoint-v1'); await chooseSelect(fieldSelect('连接策略'),'timeout-v1'); await chooseSelect(fieldSelect('选择 Client'),'0');
  await changeField('变更原因', '配置 Client');
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('节点角色');
  expect(document.querySelector('[role="dialog"]')?.textContent).not.toContain('配置标识');
  expect([...document.querySelectorAll('[role="dialog"] [data-slot="select-trigger"]')].every(select => select.classList.contains('w-full'))).toBe(true);
  await click('保存草稿');
  expect(onSend).toHaveBeenCalledWith(expect.objectContaining({kind:'create', body: expect.objectContaining({name:'新的连接', client_config: expect.objectContaining({label:'新的连接',endpoint_refs:['endpoint-v1'],clients:[{node_id:'client-a',name:'客户节点',certificate_ref:'client-cert-v1',trust_ref:'trust-v1',credential_ref:'bearer-v1'}]})})}));
  const body = onSend.mock.calls[0][0].body;
  expect(body).not.toHaveProperty('profile'); expect(body.client_config).not.toHaveProperty('bindings');
});
it('saves a Client draft without asking for Admin data when no execution catalog exists', async () => {
  const onSend = vi.fn();
  await act(async () => react.render(<Editor form={{kind:'create'}} catalog={{environments:[],profiles:[]}} catalogIssue="尚无可用节点" busy={false} feedback={null} onClose={vi.fn()} onSend={onSend} />));
  await changeField('环境','staging'); await changeField('连接名称','待接入连接'); await changeField('连接策略','timeouts-v1'); await changeField('变更原因','准备接入');
  const endpoint = document.querySelector<HTMLInputElement>('input[aria-label="Client 端点引用 1"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(endpoint,'target-v1'); endpoint.dispatchEvent(new Event('input',{bubbles:true})); });
  await changeField('Client 名称','先填的名称');
  await changeField('Client 标识','client-initial');
  await changeField('Client 标识','client-new');
  expect([...document.querySelectorAll('[role="dialog"] label')].find(label => label.firstElementChild?.textContent === 'Client 名称')?.querySelector('input')?.value).toBe('先填的名称');
  for (const [title,value] of [['Client 证书','certificate-v1'],['可信证书','trust-v1'],['通信凭据','credential-v1']]) await changeField(title,value);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('可保存草稿');
  await click('保存草稿');
  expect(onSend).toHaveBeenCalledWith(expect.objectContaining({body:expect.objectContaining({environment:'staging',client_config:expect.objectContaining({clients:[expect.objectContaining({node_id:'client-new',name:'先填的名称'})]})})}));
});
it('preserves all existing Client nodes and considers reverted submitted fields unchanged', async () => {
  const multiProfile = {...profile, client_names: {'client-a':'甲节点','client-b':'乙节点'}, bindings:[...profile.bindings,{...profile.bindings[1],node_id:'client-b'}]};
  const revision = {revision:1,profile_id:profile.profile_id,profile:multiProfile,digest:'digest',source_revision:null,created_at:'2026-11-24T00:00:00Z',reason:'初始配置'};
  const detail = {id:'connection-1',name:'开发连接',description:'',environment:'dev',direction:profile.direction,status:'draft',control_version:1,desired_revision:null,last_converged_revision:null,current_epoch:0,active_operation_id:null,revisions:[revision],operations:[]};
  const onClose = vi.fn(), onSend = vi.fn();
  await act(async () => react.render(<Editor form={{kind:'revision',detail,revision}} catalog={catalog} busy={false} feedback={null} onClose={onClose} onSend={onSend} />));
  expect(document.querySelectorAll('[aria-label^="Client 配置 "]')).toHaveLength(2);
  expect([...document.querySelectorAll('[role="dialog"] input')].some(input => (input as HTMLInputElement).value === 'business-a')).toBe(false);
  await changeField('Client 证书','changed-v1'); await changeField('Client 证书','client-cert-v1');
  await click('取消'); expect(onClose).toHaveBeenCalledOnce(); expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  await changeField('变更原因','更新 Client'); await click('保存草稿');
  expect(onSend.mock.calls[0][0].body.client_config.clients.map((client: {node_id: string}) => client.node_id)).toEqual(['client-a','client-b']);
  await changeField('Client 标识','client-b');
  expect([...document.querySelectorAll('[role="dialog"] label')].filter(label => label.firstElementChild?.textContent === 'Client 名称').map(label => label.querySelector('input')?.value)).toEqual(['甲节点','乙节点']);
  await changeField('Client 标识','client-renamed'); await click('保存草稿');
  expect(onSend.mock.calls.at(-1)![0].body.client_config.clients.map((client: {node_id: string; name: string}) => [client.node_id,client.name])).toEqual([['client-renamed','甲节点'],['client-b','乙节点']]);
  const remove = document.querySelector('[aria-label="Client 配置 1"] button')!;
  await act(async () => (remove as HTMLButtonElement).click()); await click('保存草稿');
  expect(onSend.mock.calls.at(-1)![0].body.client_config.clients).toEqual([expect.objectContaining({node_id:'client-b',name:'乙节点'})]);

});
