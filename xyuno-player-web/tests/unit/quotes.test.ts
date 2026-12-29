// 批 2：回合报价。玩家端从 /chat-turns/quotes 读报价，确认后随回合发 chat_quote；没有发布时不报价、不阻断。
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
const store = readFileSync(new URL('../../packages/web-shared/src/store.ts', import.meta.url), 'utf8');
describe('回合报价', () => {
  test('报价单独读取，默认模型不在 /models 里也有报价，失败不阻断', () => {
    expect(store).toContain("client.read('/chat-turns/quotes'");
    expect(store).toContain("ids.filter(id => id !== LINGXIN_MODEL)");
    expect(store).toContain('catch { /* Quotes are advisory');
    expect(store).toContain('await loadChatQuotes(client, result.items.map');
  });
  test('确认报价：没有报价时原样发送；有报价时带 chat_quote，价格版本变化则拒绝发送', () => {
    const start = store.indexOf('export function confirmedQuote');
    const body = store.slice(start, store.indexOf('function chargeText', start));
    expect(body).toContain('if (!chatQuotes.size) return selection;');
    expect(body).toContain("chat_quote: { model, revision: q.revision, max_charge: q.max_charge, rule_version: 2, purpose_revision: q.purpose_revision }");
    expect(body).toContain('模型报价已变化，本次未发送。请确认新价格后再试。');
    expect(body).toContain('当前模型暂不可用，请切换模型。');
  });
  test('回合与重说完成后刷新报价（余额与 FREE 次数已变化）', () => {
    expect(store).toContain('refreshChatQuotes(client)');
    expect(store).toMatch(/\(turns\|candidates\)\$\/\.test\(path\)/);
  });
  test('回合请求体仍只含 v1 认识的字段，并带 chat_quote', () => {
    expect(store).toMatch(/\.\.\.\(selection\.chat_quote && \{ chat_quote: selection\.chat_quote \}\)/);
    expect(store).not.toContain('stream:');
  });
});
