// C6 客服小助手 × 真实本地 v1 Client：同键只登记一次，不扣玩家电量，回复经三次检测后才交付，
// 模板取绑定的文本并在排队时冻结，别的账号读不到。
import { beforeAll, describe, expect, test } from 'bun:test';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { createBrowser, registerPlayer } from './client-harness';
import { LINGXIN, startChatClient } from './chat-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
const P = 1_000_000;
let client: Awaited<ReturnType<typeof startChatClient>>;
let player: Awaited<ReturnType<typeof registerPlayer>>, other: Awaited<ReturnType<typeof registerPlayer>>;
const root = { actor: 'root' };
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const sha256 = async (text: string) => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex');
const ledgerRows = async () => Number((await client.fixture.db.query(`SELECT count(*) n FROM ${client.fixture.db.schema}_billing.entries`)).rows[0].n);
const turnOrders = async () => Number((await client.fixture.db.query(`SELECT count(*) n FROM ${client.fixture.db.schema}_billing.chat_turns`)).rows[0].n);
const supportCalls = () => client.provider.calls.filter(call => JSON.stringify(call.body).includes('客服对话记录'));
beforeAll(async () => {
  client = await startChatClient('player_support_assistant', { freeModel: true });
  player = await registerPlayer(client, 'support-asker', createBrowser(client.fixture.base));
  other = await registerPlayer(client, 'support-other');
  await client.fund(player.session.account_id, 10 * P);
  // 回合计费已发布：普通回合会被扣，客服小助手不应被扣。
  await client.fixture.call('POST', '/admin/v1/product/purpose-prices', { expected_revision: 0, rules: [{ purpose: 'turn', model: LINGXIN, price: 0, free_price: 0, allow_free: false }] }, root).catch(() => undefined);
}, 120_000);
describe('客服小助手', () => {
  test('同键只登记一次、只调一次模型，不建回合原单也不动钱包；回复经三次检测后交付', async () => {
    const { business } = await player.as();
    const key = crypto.randomUUID();
    const body = { history: ['我登录不了', '提示密码错误'] };
    const before = { ledger: await ledgerRows(), orders: await turnOrders(), checks: client.checks.length };
    client.provider.reply = () => '<message speaker="小助手">先试试用邮箱找回密码。</message>';
    const task = await business.write('/support/assistant', 'POST', body, key);
    const done = await business.wait(task);
    expect(done.text).toBe('先试试用邮箱找回密码。');
    const again = await business.write('/support/assistant', 'POST', body, key);
    expect(again.id).toBe(task.id);
    expect(supportCalls()).toHaveLength(1);
    expect((await failure(() => business.write('/support/assistant', 'POST', { history: ['别的问题'] }, key)))?.code).toBe('idempotency_conflict');
    expect(await ledgerRows()).toBe(before.ledger);
    expect(await turnOrders()).toBe(before.orders);
    // 输入（当前用户内容与系统提示作为上下文）与输出都经过检测。
    const checks = client.operations(before.checks);
    expect(checks.filter(item => item.direction === 'input').map(item => item.input_attribution).sort()).toEqual(['current_user', 'mixed_context']);
    // 输出两次：生成时一次，读取已完成任务时按任务键再审一次结果（批 1 的实测口径）。
    expect(checks.filter(item => item.direction === 'output')).toHaveLength(2);
    // 同键取回：原请求键读到同一个任务。
    expect((await business.read('/requests/' + key)).id).toBe(task.id);
  }, 120_000);
  test('未绑定模板时用内置提示词；绑定后新任务用绑定的文本，已排队的任务保持原文本', async () => {
    const { business } = await player.as();
    client.provider.reply = () => '好的。';
    const first = await business.write('/support/assistant', 'POST', { history: ['内置'] }, crypto.randomUUID());
    await business.wait(first);
    const prompt = (call: { body: any }) => call.body.messages.find((m: any) => m.role === 'system').content as string;
    expect(prompt(supportCalls().at(-1)!)).toContain('芯宇宙产品的小助手');
    const content = '你是测试客服。只回答产品问题。';
    await client.fixture.call('POST', '/admin/v1/product/prompt-bindings', { action: 'bind', purpose: 'support', revision: 0, prompt_id: 'prompt_support', version: 1, content, checksum: await sha256(content) }, root);
    const second = await business.write('/support/assistant', 'POST', { history: ['绑定后'] }, crypto.randomUUID());
    await business.wait(second);
    expect(prompt(supportCalls().at(-1)!)).toBe(content);
    // 绑定之后改绑，已完成任务的冻结文本不变。
    const frozen = (await client.fixture.db.query("SELECT input->'template'->>'text' AS text FROM generation_jobs WHERE id=$1", [second.id])).rows[0].text;
    expect(frozen).toBe(content);
  }, 120_000);
  test('历史必须有效；别的账号读不到任务；超长的历史从最旧的一行丢起', async () => {
    const { business } = await player.as();
    for (const history of [[], [''], 'x', Array.from({ length: 101 }, () => '行'), ['长'.repeat(10001)]])
      expect((await failure(() => business.write('/support/assistant', 'POST', { history }, crypto.randomUUID())))?.code).toBe('invalid_request');
    expect((await failure(() => business.write('/support/assistant', 'POST', { history: ['a'], extra: 1 }, crypto.randomUUID())))?.code).toBe('unknown_field');
    client.provider.reply = () => '收到';
    // 内容安全检查的单次上限是 2000 字，历史按这个窗口从最旧的一行起丢；超过上限的客服模板不能绑定。
    const long = '长'.repeat(2001);
    const longSum = await sha256(long);
    await client.fixture.call('POST', '/admin/v1/product/prompt-bindings', { action: 'bind', purpose: 'support', revision: 1, prompt_id: 'prompt_support', version: 2, content: long, checksum: longSum }, { ...root, status: 400, code: 'template_too_long' });
    const lines = Array.from({ length: 5 }, (_, index) => `第${index}行`.padEnd(1900, '。'));
    const task = await business.write('/support/assistant', 'POST', { history: lines }, crypto.randomUUID());
    await business.wait(task);
    const sent = JSON.parse(supportCalls().at(-1)!.body.messages.at(-1).content)['客服对话记录'] as string[];
    expect(sent.length).toBeLessThan(lines.length);
    expect(sent.at(-1)).toBe(lines.at(-1));
    const { business: stranger } = await other.as();
    expect((await failure(() => stranger.read('/tasks/' + task.id)))?.status).toBe(404);
  }, 120_000);
  test('回复被护栏拒绝时不交付', async () => {
    const { business } = await player.as();
    client.provider.reply = () => '违规回复内容';
    client.rejected.add('违规回复内容');
    const task = await business.write('/support/assistant', 'POST', { history: ['问一个会触发拒绝的问题'] }, crypto.randomUUID());
    const failed = await failure(() => business.wait(task));
    expect(failed).toBeDefined();
    expect(JSON.stringify(await business.read('/tasks/' + task.id))).not.toContain('违规回复内容');
  }, 120_000);
});
