// 1-5 会话与消息 × 真实本地 v1 Client：回合走任务、缓冲交付、护栏检测次数、断线后按原请求恢复、候选、回滚、历史分页。
// 推理经真实的模型准入与计费账本到供应商桩，内容安全检查经护栏桩；全部在隔离库内，不连外部服务。
import { beforeAll, describe, expect, test } from 'bun:test';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { createBrowser, registerPlayer } from './client-harness';
import { LINGXIN, MODEL, startChatClient } from './chat-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startChatClient>>;
let player: Awaited<ReturnType<typeof registerPlayer>>;
let other: Awaited<ReturnType<typeof registerPlayer>>;
beforeAll(async () => {
  client = await startChatClient('player_chat');
  const browser = createBrowser(client.fixture.base);
  player = await registerPlayer(client, 'chat', browser);
  other = await registerPlayer(client, 'other');
  await client.fund(player.session.account_id);
  await client.fund(other.session.account_id);
}, 120_000);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const key = () => crypto.randomUUID();
const reply = (text: string) => `<narration>雨还在下。</narration><message who="陆时">${text}</message>`;
let sequence = 0;
async function conversation(model: string = LINGXIN) {
  const { business } = await player.as();
  const work = await business.write('/works', 'POST', { kind: 'character', name: '陆时' + sequence++, content: { identity: '钟表匠', opening: '雨夜，店门被推开。', innerOs: false } });
  const conv = await business.write('/conversations', 'POST', { work_id: work.id, configuration_id: 'test', model });
  return { business, work, conv };
}
/** 与玩家端发回合相同：POST 任务，等任务到终态。 */
async function turn(business: any, conv: { id: string; revision: number }, text: string, id = key()) {
  const task = await business.task(`/conversations/${conv.id}/turns`, { expected_revision: conv.revision, input: { text }, audio: false }, id);
  const result = await business.wait(task);
  return { id, task, result };
}
/** 一次生成的三次检测：同一生成请求号下的输入（当前输入、上下文）与输出。 */
function generations(from: number) {
  const byRequest = new Map<string, string[]>();
  for (const item of client.operations(from)) byRequest.set(item.request_id, [...(byRequest.get(item.request_id) ?? []), `${item.direction}:${item.input_attribution}`]);
  return [...byRequest.values()];
}
const messagesOf = async (business: any, conv: { id: string }) => (await business.read(`/conversations/${conv.id}/messages?limit=100&after_seq=0`)).items as Array<{ id: string; seq: number; role: string; content: string }>;
describe('一轮回合', () => {
  test('走任务与缓冲交付：供应商 1 次，生成检测 3 次，回复只经任务结果交付一次', async () => {
    const { business, conv } = await conversation();
    const calls = client.provider.calls.length, checks = client.checks.length;
    const { id, result } = await turn(business, conv, '你好');
    expect(client.provider.calls.length - calls).toBe(1);
    expect(result.message.text).toBe(reply('第' + client.provider.calls.length + '次回复。'));
    expect(result.user_message.text).toBe('你好');
    // 每轮的生成：当前输入、上下文、输出各一次检测，不多不少。
    const generation = generations(checks).filter(ops => ops.length > 1);
    expect(generation.length).toBe(1);
    expect(generation[0].slice().sort()).toEqual(['input:current_user', 'input:mixed_context', 'output:model_output']);
    // 读取已完成任务时，Client 另按任务键再审一次结果；重复读取是同一次检测，不随读取次数增加。
    const delivery = () => client.operations(checks).filter(op => op.request_id === id);
    await business.read('/requests/' + id);
    await business.read('/requests/' + id);
    expect(delivery().length).toBe(1);
    expect(client.provider.calls.length - calls).toBe(1);
    const messages = await messagesOf(business, conv);
    expect(messages.map(message => [message.role, message.content])).toEqual([['assistant', '雨夜，店门被推开。'], ['user', '你好'], ['assistant', result.message.text]]);
  }, 120_000);
  test('经注册表的模型同样每轮 1 次供应商调用、3 次生成检测', async () => {
    const { business, conv } = await conversation(MODEL);
    const calls = client.provider.calls.length, checks = client.checks.length, ledger = (await client.ledgerRows()).length;
    await turn(business, conv, '你好');
    expect(client.provider.calls.length - calls).toBe(1);
    const generation = generations(checks).filter(ops => ops.length > 1);
    expect(generation.length).toBe(1);
    expect(generation[0].slice().sort()).toEqual(['input:current_user', 'input:mixed_context', 'output:model_output']);
    const rows = await client.ledgerRows();
    expect(rows.length - ledger).toBe(1);
    expect(rows.at(-1)).toMatchObject({ status: 'settled', model: MODEL });
  }, 120_000);
  test('同一个 Idempotency-Key 重放回合：返回原任务，供应商不会再被调用', async () => {
    const { business, conv } = await conversation();
    const calls = client.provider.calls.length;
    const id = key();
    const first = await turn(business, conv, '重放', id);
    const again = await business.write(`/conversations/${conv.id}/turns`, 'POST', { expected_revision: conv.revision, input: { text: '重放' }, audio: false }, id);
    expect(again.id).toBe(first.task.id);
    expect(client.provider.calls.length - calls).toBe(1);
    expect((await messagesOf(business, conv)).filter(message => message.role === 'user').length).toBe(1);
  }, 120_000);
  test('revision 过期的回合返回冲突，不调用供应商', async () => {
    const { business, conv } = await conversation();
    await turn(business, conv, '一');
    const calls = client.provider.calls.length;
    const stale = await failure(() => business.write(`/conversations/${conv.id}/turns`, 'POST', { expected_revision: conv.revision, input: { text: '二' }, audio: false }));
    expect([stale?.status, stale?.code]).toEqual([409, 'revision_conflict']);
    expect(client.provider.calls.length).toBe(calls);
  }, 120_000);
  test('v1 的回合接口不认 stream、replace_message_id、prompt_hint：玩家端不再发送这些字段', async () => {
    const { business, conv } = await conversation();
    for (const body of [{ stream: true }, { replace_message_id: 'msg_x' }]) {
      const error = await failure(() => business.write(`/conversations/${conv.id}/turns`, 'POST', { expected_revision: conv.revision, input: { text: '你好' }, audio: false, ...body }));
      expect([error?.status, error?.code]).toEqual([400, 'unknown_field']);
    }
    const hint = await failure(() => business.write(`/conversations/${conv.id}/turns`, 'POST', { expected_revision: conv.revision, input: { text: '你好', prompt_hint: '继续' }, audio: false }));
    expect([hint?.status, hint?.code]).toEqual([400, 'unknown_field']);
  }, 120_000);
});
describe('断线与恢复', () => {
  test('提交的响应丢失：按原请求键查结果，供应商仍只收到 1 次', async () => {
    const { business, conv } = await conversation();
    const calls = client.provider.calls.length;
    player.browser.loseResponse((method, url) => method === 'POST' && url.includes(`/conversations/${conv.id}/turns`));
    const id = key();
    const { result } = await turn(business, conv, '断线', id);
    expect(result.message.text).toContain('次回复');
    expect(client.provider.calls.length - calls).toBe(1);
    expect((await messagesOf(business, conv)).filter(message => message.role === 'user').length).toBe(1);
  }, 120_000);
  test('回合在上游处理中、客户端已断开：任务不取消，之后按原请求键取回结果，供应商仍是 1 次', async () => {
    const { business, conv } = await conversation();
    const calls = client.provider.calls.length;
    let enter!: () => void, release!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    client.provider.gate = { entered: enter, release: new Promise<void>(resolve => { release = resolve; }) };
    const id = key();
    // 提交后立即放弃（等价于断网刷新页面：本地只剩原请求键）。
    const task = await business.task(`/conversations/${conv.id}/turns`, { expected_revision: conv.revision, input: { text: '上游处理中' }, audio: false }, id);
    await entered;
    expect(['queued', 'running', 'awaiting_upstream', 'pending']).toContain(task.task_status ?? task.status);
    const controller = new AbortController();
    const waiting = business.wait(task, controller.signal).catch((error: any) => error.code);
    controller.abort();
    expect(await waiting).toBe('cancelled');
    const during = await business.read('/requests/' + id);
    expect(['queued', 'running', 'awaiting_upstream', 'pending']).toContain(during.task_status ?? during.status);
    // 放行上游；页面刷新后用原请求键读取。
    client.provider.gate = undefined;
    release();
    const recovered = await (async () => {
      for (let attempt = 0; attempt < 100; attempt++) {
        const row = await business.read('/requests/' + id);
        if ((row.task_status ?? row.status) === 'completed') return row;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('任务未完成');
    })();
    expect(recovered.result.message.text).toContain('次回复');
    expect(client.provider.calls.length - calls).toBe(1);
  }, 120_000);
});
describe('护栏拒绝输出', () => {
  test('输出被拒时任务失败，回复文本不进入会话，也不出现在任何响应里', async () => {
    const { business, conv } = await conversation();
    const rejected = reply('这段回复会被护栏拒绝。');
    client.rejected.add(rejected);
    const calls = client.provider.calls.length;
    const previous = client.provider.reply;
    client.provider.reply = () => rejected;
    try {
      const task = await business.task(`/conversations/${conv.id}/turns`, { expected_revision: conv.revision, input: { text: '你好' }, audio: false }, key());
      const error = await failure(() => business.wait(task));
      expect(error?.code).toBe('inference_moderation_unconfirmed');
      expect(error?.message).not.toContain('护栏拒绝');
      const messages = await messagesOf(business, conv);
      expect(JSON.stringify(messages)).not.toContain('护栏拒绝');
      expect(messages.map(message => message.role)).toEqual(['assistant']);
      // 拦截回报给 Business 的审计里没有被拒文本的明文之外的响应泄露：玩家端读到的任务终态不含回复。
      expect(JSON.stringify(await business.read('/tasks/' + task.id))).not.toContain('护栏拒绝');
    } finally {
      client.provider.reply = previous;
      client.rejected.delete(rejected);
    }
    expect(client.provider.calls.length - calls).toBe(1);
  }, 120_000);
});
describe('候选、回滚与历史', () => {
  test('候选：每个候选一次生成（3 次检测），选择后替换最后一条回复；旧回复保留为候选', async () => {
    const { business, conv } = await conversation();
    const first = await turn(business, conv, '你好');
    const view = await business.read(`/conversations/${conv.id}/view?candidates=latest`);
    const checks = client.checks.length, calls = client.provider.calls.length;
    const task = await business.task(`/conversations/${conv.id}/candidates`, { expected_revision: view.conversation.revision, instruction: '' }, key());
    const result = await business.wait(task);
    expect(client.provider.calls.length - calls).toBe(1);
    const generation = generations(checks).filter(ops => ops.length > 1);
    expect(generation.length).toBe(1);
    expect(generation[0].slice().sort()).toEqual(['input:current_user', 'input:mixed_context', 'output:model_output']);
    const candidates = (await business.read(`/conversations/${conv.id}/candidates`)).items;
    expect(candidates.map((item: any) => item.content)).toEqual(expect.arrayContaining([first.result.message.text, result.candidate.content]));
    const latest = await business.read(`/conversations/${conv.id}`);
    await business.write(`/conversations/${conv.id}/candidates/${result.candidate.id}/select`, 'POST', { revision: latest.revision });
    const messages = await messagesOf(business, conv);
    expect(messages.at(-1)!.content).toBe(result.candidate.content);
    expect(messages.filter(message => message.role === 'assistant').length).toBe(2);
  }, 120_000);
  test('回滚到某条消息：该消息及之后的消息被移除，之后可以继续发送', async () => {
    const { business, conv } = await conversation();
    const one = await turn(business, conv, '一');
    const two = await turn(business, { id: conv.id, revision: one.result.revision }, '二');
    const before = await messagesOf(business, conv);
    expect(before.length).toBe(5);
    const target = before.find(message => message.role === 'user' && message.content === '二')!;
    const current = await business.read(`/conversations/${conv.id}`);
    await business.write(`/conversations/${conv.id}/rollback`, 'POST', { revision: current.revision, message_id: target.id });
    const after = await messagesOf(business, conv);
    expect(after.map(message => message.content)).toEqual(before.slice(0, 3).map(message => message.content));
    const again = await business.read(`/conversations/${conv.id}`);
    const three = await turn(business, { id: conv.id, revision: again.revision }, '三');
    expect(three.result.user_message.text).toBe('三');
    expect(two.result.revision).toBeGreaterThan(one.result.revision);
  }, 120_000);
  test('历史分页：最新窗口加向前翻页，不重复不遗漏', async () => {
    const { business, conv } = await conversation();
    let revision = conv.revision;
    for (const text of ['一', '二', '三', '四']) revision = (await turn(business, { id: conv.id, revision }, text)).result.revision;
    const all = await messagesOf(business, conv);
    expect(all.length).toBe(9);
    const seen: number[] = [];
    let page = await business.read(`/conversations/${conv.id}/messages?limit=4&latest=true`);
    seen.unshift(...page.items.map((item: any) => item.seq));
    while (page.next_before_seq) {
      page = await business.read(`/conversations/${conv.id}/messages?limit=4&before_seq=${page.next_before_seq}`);
      seen.unshift(...page.items.map((item: any) => item.seq));
    }
    expect(seen).toEqual(all.map(message => message.seq));
  }, 120_000);
  test('他人读不到这场会话、任务和请求', async () => {
    const { business, conv } = await conversation();
    const { id, task } = await turn(business, conv, '私密');
    const stranger = (await other.as()).business;
    for (const path of [`/conversations/${conv.id}`, `/conversations/${conv.id}/messages?limit=5&latest=true`, `/tasks/${task.id}`, `/requests/${id}`])
      expect((await failure(() => stranger.read(path)))?.status).toBe(404);
    expect((await failure(() => stranger.write(`/conversations/${conv.id}/turns`, 'POST', { expected_revision: conv.revision, input: { text: '越权' }, audio: false })))?.status).toBe(404);
  }, 120_000);
});
