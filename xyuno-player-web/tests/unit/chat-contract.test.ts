import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { LINGXIN_MODEL } from '../../packages/web-shared/src/services/models';
const source = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
describe('回合与候选的请求体符合 v1', () => {
  const store = source('packages/web-shared/src/store.ts');
  test('回合请求只有 expected_revision、input（text 或 audio）、audio；不带 v1 不认的字段', () => {
    const start = store.indexOf('s.pendingSubmission = {');
    const body = store.slice(start, store.indexOf('};', start)).split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
    expect(body).toContain('expected_revision: conv.revision');
    expect(body).toContain('{ text }');
    for (const field of ['stream', 'replace_message_id', 'prompt_hint', 'moderated']) expect(body).not.toContain(field);
  });
  test('候选请求只有 expected_revision 与 instruction', () => {
    const start = store.indexOf('/candidates`, {');
    const body = store.slice(start, store.indexOf('},requestId)', start));
    expect(body).toContain('instruction');
    expect(body).not.toContain('moderated');
  });
  test('平台默认模型用 v1 的路线标识，不再使用 V4 的产品代号', () => {
    expect(LINGXIN_MODEL).toBe('qwen3.7-plus');
    for (const path of ['packages/web-shared/src/store.ts', 'packages/web-shared/src/services/business.ts', 'apps/player-web/src/components/ModelPicker.vue', 'apps/player-web/src/components/ConversationPanel.vue'])
      expect(source(path)).not.toContain('bluecatfree');
  });
});
