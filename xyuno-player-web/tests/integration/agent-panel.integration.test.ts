// C5 Agent 状态栏 × 真实本地 v1 Client：长卡（promptTier extended）的状态栏由每轮最多一次的独立步骤生成，
// 步骤失败、被护栏拒绝或结果不可用时主答照常交付、状态不变；标准卡沿用主答内的状态协议。
import { beforeAll, describe, expect, test } from 'bun:test';
import { createBrowser, registerPlayer } from './client-harness';
import { LINGXIN, startChatClient } from './chat-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startChatClient>>;
let player: Awaited<ReturnType<typeof registerPlayer>>;
const variables = { hp: { label: '体力', type: 'integer', description: '当前体力', default: 80, min: 0, max: 100, mutable: true }, mood: { label: '心情', type: 'string', default: '平静', mutable: true } };
const MAIN = '<narration>雨还在下。</narration><message who="陆时">第一轮回复。</message>';
const isPanel = (body: any) => body.messages?.[0]?.content?.includes('会话状态栏的更新器');
const panelCalls = () => client.provider.calls.filter(call => isPanel(call.body));
const mainCalls = () => client.provider.calls.filter(call => !isPanel(call.body));
let panelReplies: string[] = [];
beforeAll(async () => {
  client = await startChatClient('player_agent_panel');
  player = await registerPlayer(client, 'panel', createBrowser(client.fixture.base));
  client.provider.reply = (n: number) => {
    const body = client.provider.calls[n - 1].body;
    return isPanel(body) ? (panelReplies.shift() ?? '{}') : MAIN;
  };
}, 120_000);
async function start(content: Record<string, unknown>) {
  const { business } = await player.as();
  const work = await business.write('/works', 'POST', { kind: 'character', name: '陆时' + Math.random(), content: { identity: '钟表匠', opening: '雨夜，店门被推开。', innerOs: false, variables, ...content } });
  const conv = await business.write('/conversations', 'POST', { work_id: work.id, configuration_id: 'test', model: LINGXIN });
  return { business, conv };
}
async function turn(business: any, conv: { id: string; revision: number }, text = '你好') {
  const task = await business.task(`/conversations/${conv.id}/turns`, { expected_revision: conv.revision, input: { text }, audio: false }, crypto.randomUUID());
  return business.wait(task);
}
const stateOf = async (business: any, conv: { id: string }) => (await business.read(`/conversations/${conv.id}/state`)).data.variables;
describe('长卡的状态栏', () => {
  test('主答不再带状态协议，独立步骤按声明更新变量；一轮两次生成、各三次检测', async () => {
    const { business, conv } = await start({ promptTier: 'extended' });
    panelReplies = ['{"hp":72,"mood":"警觉"}'];
    const calls = client.provider.calls.length, checks = client.checks.length;
    const result = await turn(business, conv);
    expect(result.message.text).toContain('第一轮回复');
    expect(result.state_updated).toBe(true);
    expect(result.maintenance_errors).toEqual([]);
    expect(await stateOf(business, conv)).toEqual({ hp: 72, mood: '警觉' });
    expect(client.provider.calls.length - calls).toBe(2);
    const main = mainCalls().at(-1)!.body.messages[0].content as string;
    expect(main).toContain('状态栏由独立步骤根据本轮回复更新');
    expect(main).not.toContain('有变化才在末尾输出一次');
    const panel = panelCalls().at(-1)!.body;
    expect(panel.messages[0].content).toContain('变量声明');
    expect(JSON.parse(panel.messages[1].content)).toMatchObject({ 当前状态: expect.anything(), 玩家输入: '你好' });
    const byRequest = new Map<string, string[]>();
    for (const item of client.operations(checks)) byRequest.set(item.request_id, [...(byRequest.get(item.request_id) ?? []), `${item.direction}:${item.input_attribution}`]);
    const generations = [...byRequest.values()].filter(list => list.length >= 3);
    expect(generations.length).toBeGreaterThanOrEqual(2);
  }, 120_000);
  test('标准卡沿用主答内的状态协议，不多调一次模型', async () => {
    const { business, conv } = await start({ promptTier: 'standard' });
    const calls = client.provider.calls.length;
    await turn(business, conv);
    expect(client.provider.calls.length - calls).toBe(1);
    expect(mainCalls().at(-1)!.body.messages[0].content).toContain('有变化才在末尾输出一次');
  }, 120_000);
  test('没有变量声明的长卡没有状态栏步骤', async () => {
    const { business, conv } = await start({ promptTier: 'extended', variables: undefined });
    const calls = client.provider.calls.length;
    await turn(business, conv);
    expect(client.provider.calls.length - calls).toBe(1);
  }, 120_000);
  test('不可用的结果补写一次：第一次不是 JSON，第二次可用', async () => {
    const { business, conv } = await start({ promptTier: 'extended' });
    panelReplies = ['体力降到了 60', '{"hp":60}'];
    const result = await turn(business, conv);
    expect(result.maintenance_errors).toEqual([]);
    expect((await stateOf(business, conv)).hp).toBe(60);
    const repair = panelCalls().at(-1)!.body.messages;
    expect(repair.at(-2)).toMatchObject({ role: 'assistant', content: '体力降到了 60' });
  }, 120_000);
  test('两次都不可用：主答照常交付，状态不变，记为维护错误，没有第三次请求', async () => {
    const { business, conv } = await start({ promptTier: 'extended' });
    panelReplies = ['不是 JSON', '{"hp":999}'];
    const calls = client.provider.calls.length;
    const result = await turn(business, conv);
    expect(result.message.text).toContain('第一轮回复');
    expect(result.state_updated).toBe(false);
    expect(result.maintenance_errors).toEqual([{ part: 'panel', code: 'invalid_variable_value' }]);
    expect(client.provider.calls.length - calls).toBe(3);
    expect((await stateOf(business, conv)).hp).toBe(80);
  }, 120_000);
  test('步骤被护栏拒绝：不再补写，主答照常，被拒文本不进入响应', async () => {
    const { business, conv } = await start({ promptTier: 'extended' });
    panelReplies = ['{"mood":"违规内容"}'];
    client.rejected.add('{"mood":"违规内容"}');
    const calls = client.provider.calls.length;
    const result = await turn(business, conv);
    expect(result.message.text).toContain('第一轮回复');
    expect(result.maintenance_errors).toEqual([{ part: 'panel', code: 'inference_moderation_unconfirmed' }]);
    expect(client.provider.calls.length - calls).toBe(2);
    expect(JSON.stringify(result)).not.toContain('违规内容');
    expect((await stateOf(business, conv)).mood).toBe('平静');
  }, 120_000);
  test('同一回合重放不再调用模型', async () => {
    const { business, conv } = await start({ promptTier: 'extended' });
    panelReplies = ['{"hp":50}'];
    const id = crypto.randomUUID();
    const body = { expected_revision: conv.revision, input: { text: '重放' }, audio: false };
    await business.wait(await business.task(`/conversations/${conv.id}/turns`, body, id));
    const calls = client.provider.calls.length;
    await business.wait(await business.task(`/conversations/${conv.id}/turns`, body, id));
    expect(client.provider.calls.length).toBe(calls);
  }, 120_000);
});
