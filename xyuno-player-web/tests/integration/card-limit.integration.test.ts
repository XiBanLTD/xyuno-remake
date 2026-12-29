// 角色卡大小：V4 的 30000 额度 / 35000 保存上限 × 真实本地 v1 Client。
// 上限内保存成功；超出返回 character_card_too_large；大卡在灵芯路线开会话不再被拒（设定在发给灵芯时按 V4 的做法截取）。
import { beforeAll, describe, expect, test } from 'bun:test';
import { ApiError } from '../../packages/web-shared/src/services/api';
import { authorUnits } from '../../packages/contracts/runtime/story-lines.mjs';
import { createBrowser, registerPlayer, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startClient>>;
let business: Awaited<ReturnType<typeof registerPlayer>>['business'];
beforeAll(async () => {
  client = await startClient('player_card_limit', {
    // 与默认桩相同的窗口（12000 / 9100）。
    inference: { budget: async () => ({ budget: 12000, promptBudget: 9100, inputBudget: 2900, applicationCharacters: 0 }), generate: async () => { return { text: '测试回复', finish_reason: 'stop', request_id: crypto.randomUUID() }; }, cancel: async () => {} },
  });
  createBrowser(client.fixture.base).use();
  ({ business } = await registerPlayer(client, 'limit'));
}, 120_000);
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;
const sized = (units: number) => {
  const base = authorUnits({ identity: '角', opening: '你好。' });
  return { identity: '角'.repeat(1 + units - base), opening: '你好。' };
};
const save = (name: string, content: Record<string, unknown>) => business.write('/works', 'POST', { kind: 'character', name, content });
describe('角色卡大小上限', () => {
  test('35000 以内保存成功并原样读回，超过 8000 不再被拒', async () => {
    for (const units of [8001, 30001, 35000]) {
      const content = sized(units);
      expect(authorUnits(content)).toBe(units);
      const work = await save('大卡' + units, content);
      expect((await business.read('/works/' + work.id)).content.identity).toBe(content.identity);
    }
  }, 120_000);
  test('35001 返回 400 character_card_too_large，更新同样被拒且原内容保留', async () => {
    const error = await failure(() => save('过大', sized(35001)));
    expect(error?.status).toBe(400);
    expect(error?.code).toBe('character_card_too_large');
    expect(error?.message).toBe('Token 超出 1，请删减后再提交。');
    const work = await save('可更新', sized(30000));
    const update = await failure(() => business.write('/works/' + work.id, 'PATCH', { revision: work.revision, content: sized(36000) }));
    expect(update?.code).toBe('character_card_too_large');
    expect((await business.read('/works/' + work.id)).content.identity).toBe(sized(30000).identity);
  }, 120_000);
  test('世界线分别计数，超限的世界线在消息里标出序号', async () => {
    const line = (id: string, units: number) => ({ id, title: id, intro: '', opening: '你好', plotRules: '甲'.repeat(units) });
    expect((await save('两线', { identity: '角', stories: [line('story_a', 34000), line('story_b', 34000)] })).id).toBeTruthy();
    const error = await failure(() => save('超线', { identity: '角', stories: [line('story_a', 10), line('story_b', 35100)] }));
    expect(error?.code).toBe('character_card_too_large');
    expect(error?.message).toMatch(/^世界线2 /);
  }, 120_000);
  test('预览不按保存上限拒绝', async () => {
    const result = await business.write('/works/preview', 'POST', { kind: 'character', name: '预览', content: sized(36000) });
    expect(result.budget).toEqual({ characters: 36000, limit: 30000 });
  }, 120_000);
});
describe('大卡在灵芯路线（V4 的做法：截取设定，不拒绝）', () => {
  test('30000 单位的卡可以开会话，保存的作品与会话快照保持完整', async () => {
    const fits = await save('小卡', sized(3000));
    const small = await business.write('/conversations', 'POST', { work_id: fits.id, configuration_id: 'test' });
    expect(small.id).toBeTruthy();
    const large = await save('大卡', sized(30000));
    const room = await business.write('/conversations', 'POST', { work_id: large.id, configuration_id: 'test' });
    expect(room.id).toBeTruthy();
    expect(room.model).toBe('qwen3.7-plus');
    // 已保存的作品与会话里的卡快照仍是完整内容，只有发给灵芯的请求被截取。
    expect(String((await business.read('/works/' + large.id)).content.identity).length).toBeGreaterThan(29000);
    expect(String(room.work_snapshot.content.identity).length).toBeGreaterThan(29000);
  }, 120_000);
});
