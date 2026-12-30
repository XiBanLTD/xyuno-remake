// C11 运营提示词测试 × 真实本地 v1 Client：运营经管理接口登记一次测试，由配置的测试账号作为持久任务执行，
// 回复与玩家回复走同样的三次内容安全检查，被拒的回复不出现在读取结果里；不建回合原单、不动任何钱包；同键只登记一次。
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBrowser, registerPlayer } from './client-harness';
import { LINGXIN, startChatClient } from './chat-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
const root = { actor: 'root' };
let client: Awaited<ReturnType<typeof startChatClient>>;
let tester: Awaited<ReturnType<typeof registerPlayer>>;
let directory: string;
const previous = process.env.PROMPT_TEST_SK_FILE;
const TEMPLATE = '你是提示词测试里的系统提示：只用一句话回答。';
const card = { name: '陆时', content: { identity: '一个沉默的侦探。', personality: '克制。', scenario: '雨夜的事务所。', opening: '<narration>雨还在下。</narration>' } };
const send = (extra: Record<string, unknown> = {}, key = crypto.randomUUID()) => client.fixture.call('POST', '/admin/v1/product/prompt-tests',
  { action: 'send', prompt_id: 'prompt_role', version: 3, template: TEMPLATE, ...card, history: [{ role: 'assistant', content: '你好。' }], text: '今晚下雨吗？', ...extra }, { ...root, key, status: 202 });
const read = (id: string) => client.fixture.call('GET', '/admin/v1/product/prompt-tests?task=' + id, undefined, root);
async function finished(id: string) {
  for (let attempt = 0; attempt < 240; attempt++) {
    const view = await read(id);
    if (view.finished) return view;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('测试任务没有结束');
}
const testCalls = () => client.provider.calls.filter(call => JSON.stringify(call.body).includes('提示词测试里的系统提示'));
const ledgerRows = async () => Number((await client.fixture.db.query(`SELECT count(*) n FROM ${client.fixture.db.schema}_billing.entries`)).rows[0].n);
const turnOrders = async () => Number((await client.fixture.db.query(`SELECT count(*) n FROM ${client.fixture.db.schema}_billing.chat_turns`)).rows[0].n);
beforeAll(async () => {
  client = await startChatClient('player_prompt_tests', { freeModel: true });
  tester = await registerPlayer(client, 'prompt-tester', createBrowser(client.fixture.base));
  const device = (await client.fixture.db.query('SELECT upstream_user_id FROM accounts WHERE id=$1', [tester.session.account_id])).rows[0].upstream_user_id;
  const sk = [...client.allocations.values()].find(value => value.device_id === device)!.issued_sk;
  directory = mkdtempSync(join(tmpdir(), 'prompt-test-sk-'));
  writeFileSync(join(directory, 'sk'), sk + '\n');
  process.env.PROMPT_TEST_SK_FILE = join(directory, 'sk');
}, 120_000);
afterAll(() => {
  if (previous === undefined) delete process.env.PROMPT_TEST_SK_FILE; else process.env.PROMPT_TEST_SK_FILE = previous;
  rmSync(directory, { recursive: true, force: true });
});
describe('运营提示词测试', () => {
  test('同键只登记一次、只调一次模型；回复经三次检测后才可读，不建回合原单也不动钱包', async () => {
    const key = crypto.randomUUID();
    const before = { ledger: await ledgerRows(), orders: await turnOrders(), checks: client.checks.length, calls: testCalls().length };
    client.provider.reply = () => '今晚有雨，带伞。';
    const task = await send({}, key);
    expect(task.status).toBe('pending');
    const early = await read(task.id);
    expect('text' in early && early.status === 'pending').toBe(false);
    const done = await finished(task.id);
    expect(done).toMatchObject({ status: 'completed', text: '今晚有雨，带伞。', prompt_id: 'prompt_role', version: 3, model: LINGXIN });
    expect((await send({}, key)).id).toBe(task.id);
    expect(testCalls().length - before.calls).toBe(1);
    // 同一个键换内容：冲突，仍然没有第二个任务。
    await client.fixture.call('POST', '/admin/v1/product/prompt-tests', { action: 'send', prompt_id: 'prompt_role', version: 3, template: TEMPLATE, ...card, text: '换一句' }, { ...root, key, status: 409, code: 'idempotency_conflict' });
    expect(Number((await client.fixture.db.query("SELECT count(*) n FROM generation_jobs WHERE kind='prompt_test'")).rows[0].n)).toBe(1);
    // 请求：模板在最前，其后是角色卡、对话记录和被测的一句。
    const messages = testCalls().at(-1)!.body.messages as { role: string; content: string }[];
    expect(messages[0]).toEqual({ role: 'system', content: TEMPLATE });
    expect(messages[1].content).toContain('一个沉默的侦探。');
    expect(messages.at(-1)).toEqual({ role: 'user', content: '今晚下雨吗？' });
    expect(messages.some(message => message.role === 'assistant' && message.content === '你好。')).toBe(true);
    // 输入（被测的一句与其余上下文）和输出都经过检测。
    const checks = client.operations(before.checks);
    expect(checks.filter(item => item.direction === 'input').map(item => item.input_attribution).sort()).toEqual(['current_user', 'mixed_context']);
    expect(checks.filter(item => item.direction === 'output').length).toBeGreaterThanOrEqual(1);
    // 不进玩家账：没有回合原单，账本没有新分录。
    expect(await ledgerRows()).toBe(before.ledger);
    expect(await turnOrders()).toBe(before.orders);
    // 任务属于测试账号，网关记账用途是 system_preview 而不是 user。
    expect(testCalls().at(-1)!.headers?.['x-xinban-billing-purpose']).toBe('system_preview');
    const job = (await client.fixture.db.query('SELECT account_id,kind FROM generation_jobs WHERE id=$1', [task.id])).rows[0];
    expect(job).toEqual({ account_id: tester.session.account_id, kind: 'prompt_test' });
  }, 120_000);
  test('回复被护栏拒绝时：任务失败，读到的结果里没有被拒的文本', async () => {
    client.provider.reply = () => '违规的测试回复内容';
    client.rejected.add('违规的测试回复内容');
    const done = await finished((await send({ text: '会被拒绝的一句测试' })).id);
    expect(done.status).toBe('failed');
    expect(JSON.stringify(done)).not.toContain('违规的测试回复内容');
    expect('text' in done).toBe(false);
  }, 120_000);
  test('被测的一句被护栏拒绝时：不调用模型', async () => {
    client.provider.reply = () => '不应该出现';
    client.rejected.add('被拒的输入测试');
    const calls = testCalls().length;
    const done = await finished((await send({ text: '被拒的输入测试' })).id);
    expect(done.status).toBe('failed');
    expect(testCalls().length).toBe(calls);
  }, 120_000);
  test('没有配置测试账号时返回 503，不登记任务', async () => {
    const file = process.env.PROMPT_TEST_SK_FILE;
    delete process.env.PROMPT_TEST_SK_FILE;
    try {
      const before = Number((await client.fixture.db.query("SELECT count(*) n FROM generation_jobs WHERE kind='prompt_test'")).rows[0].n);
      await client.fixture.call('POST', '/admin/v1/product/prompt-tests', { action: 'send', prompt_id: 'p', version: 1, template: TEMPLATE, ...card, text: '一句' }, { ...root, status: 503, code: 'prompt_test_account_unconfigured' });
      expect(Number((await client.fixture.db.query("SELECT count(*) n FROM generation_jobs WHERE kind='prompt_test'")).rows[0].n)).toBe(before);
    } finally { process.env.PROMPT_TEST_SK_FILE = file; }
  }, 60_000);
});
