import test from 'node:test';
import assert from 'node:assert/strict';
import {accountHistoryAdmin} from '../../src/api/ingest/account-history.js';
import {userSummaryAdmin, accountsLocalAdmin} from '../../src/api/ingest/user-summaries.js';
import {promptsAdmin} from '../../src/api/prompts.js';
import {workflowAdmin} from '../../src/api/cases/workflows.js';
import type {AdminRequest} from '../../src/api/router.js';
import type {AccountHistory} from '../../src/business/ingest/account-history.js';
import type {UserSummaries} from '../../src/business/ingest/user-summaries.js';
import type {PromptsService} from '../../src/business/prompts/service.js';
import type {WorkflowService} from '../../src/business/cases/workflows.js';
/**
 * D3（用户 2026-12-28 授权）：路径段里的非法百分号编码（如 %ZZ）是客户端错误，返回 400，
 * 且在调用任何业务服务（读写、转发、外部调用）之前。原先 decodeURIComponent 抛 URIError，变成通用 500。
 * 与 2e85086f（voices）、f58d1e0b（model-prices）、d2f5e76f（账号命令）同风格。
 */
const calls: string[] = [];
const spy = (name: string) => async (...args: unknown[]) => { calls.push(name + ':' + JSON.stringify(args.slice(1))); return {ok: true}; };
const request = (method: string, path: string): AdminRequest => ({
 actor: {id: 'root', role: 'superadmin', tenant_id: null}, method, path, url: new URL(path, 'http://internal'), body: {}, requestId: undefined,
} as unknown as AdminRequest);
async function rejects400(run: () => unknown, code: string) {
 const before = calls.length;
 await assert.rejects(async () => run(), (error: {status?: number; code?: string}) => error.status === 400 && error.code === code, code);
 assert.equal(calls.length, before, code + '：失败前不得调用业务服务');
}
test('账号历史、账号列表详情、提示词、工作量详情的非法路径编码返回 400 且不触达业务', async () => {
 const history = {list: spy('history')} as unknown as AccountHistory;
 const summaries = {detail: spy('detail'), list: spy('list'), export: spy('export')} as unknown as UserSummaries;
 const prompts = {read: spy('read'), write: spy('write')} as unknown as PromptsService;
 const workflows = {workloadDetail: spy('workloadDetail'), workload: spy('workload')} as unknown as WorkflowService;
 await rejects400(() => accountHistoryAdmin(history, request('GET', '/admin/v1/product/accounts/%ZZ/history')), 'invalid_account');
 await rejects400(() => userSummaryAdmin(summaries, request('GET', '/admin/v1/product/user-summaries/%E0%A4%A')), 'invalid_account');
 await rejects400(() => accountsLocalAdmin(summaries, request('GET', '/admin/v1/product/accounts/%ZZ')), 'invalid_account');
 await rejects400(() => promptsAdmin(prompts, request('GET', '/admin/v1/product/prompts/%ZZ')), 'invalid_prompt_id');
 await rejects400(() => promptsAdmin(prompts, request('POST', '/admin/v1/product/prompts/ok/%'), undefined, undefined), 'invalid_prompt_id');
 await rejects400(() => workflowAdmin(workflows, {} as never, undefined, request('GET', '/admin/v1/product/work-orders/workload/%ZZ'), {} as never), 'invalid_workload');
 // 合法编码照常解码并调用服务。
 await accountHistoryAdmin(history, request('GET', '/admin/v1/product/accounts/a%2Fb/history'));
 assert.match(calls.at(-1)!, /^history:\["a\/b"/);
 await promptsAdmin(prompts, request('GET', '/admin/v1/product/prompts/%E4%BD%A0'));
 assert.match(calls.at(-1)!, /^read:\[\["你"\]/);
});
