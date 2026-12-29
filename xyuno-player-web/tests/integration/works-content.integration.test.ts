// R1：玩家端生成的作品内容 × 真实本地 v1 Client（隔离库）的保存与读回。
// 字段集、故事线、SVG 视口属性、重复保存的稳定性，以及恶意展示载荷仍被拒绝。
import { beforeAll, describe, expect, test } from 'bun:test';
import { emailAuthRequest } from '../../packages/web-shared/src/services/email-auth';
import { ApiError, GatewayApi } from '../../packages/web-shared/src/services/api';
import { installBrowserSession, type BrowserSession } from '../../packages/web-shared/src/services/browser-session';
import { roleContent } from '../../packages/web-shared/src/services/role-content';
import { builtInStories } from '../../packages/web-shared/src/catalog';
import { registrationBody } from '../../apps/player-web/src/services/registration-body';
import { createBrowser, startClient } from './client-harness';
(globalThis as any).window = { isSecureContext: true, dispatchEvent: () => true, addEventListener() {}, removeEventListener() {} };
let client: Awaited<ReturnType<typeof startClient>>;
let business: NonNullable<GatewayApi['business']>;
beforeAll(async () => {
  client = await startClient('player_works');
  const browser = createBrowser(client.fixture.base);
  browser.use();
  const email = `works${Date.now()}@qq.com`;
  await emailAuthRequest('email-code', { email });
  const code = client.mails.findLast(mail => mail.email === email)!.code;
  const session = await emailAuthRequest<BrowserSession>('register', registrationBody({
    email, password: 'Player-Web-Password-1', code, identityMode: 'xiaohongshu_id', identity: '9' + String(Date.now()).slice(-9), legalVersion: client.emailAuth.legalVersion,
  }));
  const api = new GatewayApi(installBrowserSession(session));
  const consent = await api.request<{ accepted: boolean; version: string }>('webapp/consent');
  if (!consent.accepted) await api.request('webapp/consent', 'POST', { version: consent.version, accepted: true });
  await api.enableBusiness();
  business = api.business!;
}, 120_000);
const save = (name: string, content: Record<string, unknown>, kind = 'character') => business.write('/works', 'POST', { kind, name, content });
const failure = async (run: () => Promise<unknown>) => (await run().then(() => undefined, value => value)) as ApiError | undefined;

// 编辑器手动创建的卡：blankRole() 的字段，加上多角色、故事线与状态相关字段。
const manual = () => roleContent({
  id: 'blank', promptTier: 'standard', name: '陆时', characterName: '陆时', outputRules: '', storyTags: [], backgroundImageId: '', voiceConfigurationId: '',
  authorNote: '', cardType: 'single', source: 'original', player: { name: '', gender: 'unspecified', description: '' }, supportingRoles: [], storyTitle: '雨夜',
  plotRules: '', replyStyle: '', innerOs: true, pureChat: { enabled: false }, displayRules: [], commands: [], subtitle: '', introduction: '', tags: [], categories: [],
  cover: '', imageId: '', prompt: '', identity: '三十四岁的钟表匠', personality: '话短、克制', scenario: '', opening: '雨夜，店门被推开。', before: '', after: '',
  configurationId: '', allowStories: false, variables: {}, version: 0, storyIntro: '一个雨夜的相遇', postHistoryInstruction: '保持克制', stageEnabled: true,
} as never);
const showcase = '<svg viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet"><path d="M0 0L8 8" stroke="#fff"></path></svg><p>卡片</p>';

describe('作品字段集', () => {
  test('手动创建的角色卡保存并原样读回', async () => {
    const content = manual();
    expect(Object.keys(content)).toEqual(expect.arrayContaining(['promptTier', 'storyIntro', 'postHistoryInstruction', 'stageEnabled']));
    const work = await save('陆时', content);
    const read = await business.read('/works/' + work.id);
    expect(read.content).toMatchObject({ promptTier: 'standard', storyIntro: '一个雨夜的相遇', postHistoryInstruction: '保持克制', stageEnabled: true });
  }, 60_000);
  test('多角色卡的主角名单与故事线原样往返，并回填根字段', async () => {
    const protagonists = [{ name: '天禄', persona: '书屋馆员', age: 30 }, { name: '玄微', persona: '守门人' }];
    const stories = [
      { id: 'story_a', title: '雨夜', intro: '第一条', opening: '开场一', plotRules: '走向一' },
      { id: 'story_b', title: '晴天', intro: '第二条', opening: '开场二' },
    ];
    const work = await save('多世界线', { ...manual(), cardType: 'multi', protagonists, stories, opening: '会被故事线替换' });
    const content = (await business.read('/works/' + work.id)).content;
    expect(content.protagonists.map((lead: { name: string }) => lead.name)).toEqual(['天禄', '玄微']);
    expect(content.stories.map((story: { id: string }) => story.id)).toEqual(['story_a', 'story_b']);
    expect(content.opening).toBe('开场一');
    expect(content.storyTitle).toBe('雨夜');
    expect(content.plotRules).toBe('走向一');
  }, 60_000);
  test('字段超出 V4 的类型与数量上限时被拒绝', async () => {
    for (const patch of [{ promptTier: 'premium' }, { stageEnabled: 'yes' }, { storyIntro: 'x'.repeat(301) }, { cardType: 'multi', protagonists: [] }, { stories: [] }]) {
      expect((await failure(() => save('无效', { ...manual(), ...patch })))?.status).toBe(400);
    }
    expect((await failure(() => save('剧本', { opening: 'x', promptTier: 'standard' }, 'story')))?.code).toBe('unknown_field');
  }, 60_000);
  test('内置剧本全部可保存', async () => {
    const fields = ['subtitle', 'introduction', 'tags', 'cover', 'imageId', 'opening', 'prompt', 'castIds', 'chapters'];
    for (const story of builtInStories) {
      const content = Object.fromEntries(fields.filter(key => (story as never)[key] !== undefined).map(key => [key, structuredClone((story as never)[key])]));
      expect((await save(story.name, content, 'story')).id).toBeTruthy();
    }
  }, 60_000);
});
describe('展示内容', () => {
  test('SVG 的 viewBox 与 preserveAspectRatio 保存后保留，再次保存内容不变', async () => {
    const content = { ...manual(), presentation: { version: 2, runtime: 'isolated', shell: 'none', showcase } };
    const work = await save('带海报', content);
    const saved = (await business.read('/works/' + work.id)).content.presentation.showcase as string;
    expect(saved).toContain('viewBox="0 0 24 24"');
    expect(saved).toContain('preserveAspectRatio="xMidYMid meet"');
    // 玩家端以“服务端内容与本地是否相同”判断是否需要 PATCH：清洗结果必须是稳定的。
    const again = await business.write('/works/' + work.id, 'PATCH', { content: { ...content, presentation: { ...content.presentation, showcase: saved } }, revision: work.revision });
    expect(again.content.presentation.showcase).toBe(saved);
  }, 60_000);
  test('恶意展示载荷仍被拒绝或清洗', async () => {
    const rejected: Array<[string, Record<string, unknown>]> = [
      ['svg 事件属性', { version: 2, before: '<svg viewBox="0 0 8 8" onload="alert(1)"><path d="M0 0L8 8"></path></svg>' }],
      ['svg foreignObject', { version: 2, after: '<svg><foreignObject><iframe src="https://evil.example"></iframe></foreignObject></svg>' }],
      ['javascript 链接', { version: 2, before: '<a href="javascript:alert(1)">x</a>' }],
      ['脚本', { version: 2, before: '<script>alert(1)</script>' }],
      ['外部样式', { version: 2, css: '@import url(https://evil.example/x.css);' }],
    ];
    for (const [name, presentation] of rejected) {
      const error = await failure(() => save('恶意:' + name, { ...manual(), presentation }));
      expect(error?.status, name).toBe(400);
    }
    // 沙盒内的 svg：事件属性被丢弃，不会出现在读回的内容里。
    const work = await save('沙盒清洗', { ...manual(), presentation: { version: 2, runtime: 'isolated', showcase: '<svg viewBox="0 0 8 8" onload="alert(1)"><path d="M0 0"></path></svg>' } });
    const saved = (await business.read('/works/' + work.id)).content.presentation.showcase as string;
    expect(saved).toContain('viewBox="0 0 8 8"');
    expect(saved).not.toContain('onload');
  }, 60_000);
});
