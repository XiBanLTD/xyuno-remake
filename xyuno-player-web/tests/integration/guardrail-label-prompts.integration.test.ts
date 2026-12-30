// C3 输入风控提示 × 真实本地 v1 Client：玩家本轮输入的检测通过、但检测结果带了标签时，按标签把运营写好的提示追加到本轮请求的系统提示；
// 标签只来自服务端的检测结果；存下来的步骤请求不带这段提示；没有配置时请求与现在逐字节一致。
import { beforeAll, describe, expect, test } from 'bun:test';
import { createBrowser, registerPlayer } from './client-harness';
import { LINGXIN, startChatClient } from './chat-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
const root = { actor: 'root' };
let client: Awaited<ReturnType<typeof startChatClient>>;
let player: Awaited<ReturnType<typeof registerPlayer>>;
const NOTE = '【输入风控提示】';
const publish = (body: unknown) => client.fixture.call('POST', '/admin/v1/product/guardrail-label-prompts', body, root);
const lastSystem = () => client.provider.calls.at(-1)!.body.messages[0].content as string;
let sequence = 0;
async function start() {
  const { business } = await player.as();
  const work = await business.write('/works', 'POST', { kind: 'character', name: '陆时' + sequence++, content: { identity: '钟表匠', opening: '雨夜，店门被推开。', innerOs: false } });
  const conv = await business.write('/conversations', 'POST', { work_id: work.id, configuration_id: 'test', model: LINGXIN });
  return { business, id: conv.id as string };
}
async function turn(business: any, id: string, text: string) {
  const conv = await business.read(`/conversations/${id}`);
  const task = await business.task(`/conversations/${id}/turns`, { expected_revision: conv.revision, input: { text }, audio: false }, crypto.randomUUID());
  return business.wait(task);
}
beforeAll(async () => {
  client = await startChatClient('player_label_prompts');
  player = await registerPlayer(client, 'label-prompts', createBrowser(client.fixture.base));
}, 120_000);
describe('输入风控提示', () => {
  test('没有配置：命中标签也不改请求', async () => {
    const { business, id } = await start();
    client.labelled.set('没配置的一句', ['political_n']);
    const before = client.provider.calls.length;
    await turn(business, id, '没配置的一句');
    expect(client.provider.calls.length - before).toBeGreaterThan(0);
    expect(lastSystem()).not.toContain(NOTE);
  }, 120_000);
  test('配置后：命中并处理的标签追加自己的提示，没有单独提示的用通用提示，去重；未命中、关闭、未知标签不追加', async () => {
    expect(await publish({ revision: 0, general_prompt: '通用提示：按角色设定自然回应。', prompts: { political_n: '政治提示：不展开。', violent_weapons: '' }, intercept: { sexual_terms: false } })).toEqual({ revision: 1 });
    const { business, id } = await start();
    const send = async (text: string, labels: string[]) => { client.labelled.set(text, labels); await turn(business, id, text); return lastSystem(); };
    const own = await send('甲一句', ['political_n']);
    expect(own).toContain(NOTE + '\n政治提示：不展开。');
    expect(own).not.toContain('通用提示');
    const general = await send('乙一句', ['contraband_drug', 'contraband_gambling']);
    expect(general.split('通用提示：按角色设定自然回应。').length - 1).toBe(1);
    const both = await send('丙一句', ['political_n', 'contraband_drug']);
    expect(both).toContain('政治提示：不展开。\n通用提示：按角色设定自然回应。');
    expect(await send('丁一句', [])).not.toContain(NOTE);
    expect(await send('戊一句', ['sexual_terms'])).not.toContain(NOTE);
    expect(await send('己一句', ['violent_weapons'])).not.toContain(NOTE);
    expect(await send('庚一句', ['made_up_label'])).not.toContain(NOTE);
    expect(await send('辛一句', ['Bad-Label', ''])).not.toContain(NOTE);
    // 存下来的步骤请求不带这段提示；它只在这一次发给模型的请求里。
    const saved = (await client.fixture.db.query("SELECT request FROM generation_steps WHERE job_id IN (SELECT id FROM generation_jobs WHERE conversation_id=$1) AND name='answer'", [id])).rows;
    expect(saved.length).toBe(8);
    expect(JSON.stringify(saved)).not.toContain('输入风控提示');
  }, 240_000);
  test('运营改成处理某个自定义标签后按通用提示追加，一轮只追加一次', async () => {
    expect(await publish({ revision: 1, general_prompt: '通用提示：按角色设定自然回应。', prompts: {}, intercept: { made_up_label: true } })).toEqual({ revision: 2 });
    const { business, id } = await start();
    client.labelled.set('未知标签一句', ['made_up_label']);
    await turn(business, id, '未知标签一句');
    expect(lastSystem()).toContain(NOTE + '\n通用提示：按角色设定自然回应。');
    expect(lastSystem().split(NOTE).length - 1).toBe(1);
  }, 120_000);
});
