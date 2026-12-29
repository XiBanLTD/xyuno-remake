// R1 样例生成：用玩家端前端自己的代码生成 POST /works 的 content，写成 JSON。
// 快速创建依赖 DOM，在 Chromium 页面里执行；其余在 Node 里执行。不联网，不写库。
// 用法：bun run tests/r1/make-samples.mjs <输出文件>
import { writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const output = process.argv[2];
if (!output) throw new Error('缺少输出文件参数');

const port = 18599;
const origin = `http://127.0.0.1:${port}`;
// 另起开发服务器，页面里按真实项目配置（base /webapp2/）加载前端模块。
const dev = spawn('bunx', ['vite', 'apps/player-web', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  cwd: new URL('../../', import.meta.url).pathname,
  stdio: 'ignore',
  detached: true,
  env: { ...process.env, PLAYER_WEB_CLIENT_ORIGIN: 'http://127.0.0.1:9' },
});
let browser;
try {
  for (let i = 0; ; i++) {
    if (await fetch(origin + '/webapp2/').then(r => r.ok, () => false)) break;
    if (i > 100) throw new Error('开发服务器未启动');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  const { roleContent } = await import('../../packages/web-shared/src/services/role-content.ts');
  const { builtInStories } = await import('../../packages/web-shared/src/catalog.ts');
  const { previewDrafts } = await import('../fixtures/v4/preview-drafts.mjs');

  const polished = [
    { type: 'narration', text: '深夜，便利店的灯光映着玻璃上的雨痕。' },
    { type: 'narration', text: '沈聿把湿伞靠在门外，没有进来，目光停在柜台边。' },
    { type: 'dialogue', speaker: '沈聿', text: '这么晚了，你还过来？' },
  ];
  const drafts = [
    ['quick-plain', { name: '沈聿', characterName: '沈聿', identity: '现代便利店夜班店员', personality: '话少，细心', scenario: '雨夜的便利店', opening: '他把湿伞靠在门外，没有进来。这么晚还来？', tags: ['日常'], variables: {} }],
    ['quick-cat', { name: '小满', characterName: '小满', identity: '屋檐下的猫', personality: '傲娇', scenario: '雨后的老街', opening: '喵。', tags: ['猫'], variables: {} }],
    ['quick-mechanical', { name: '零号', characterName: '零号', identity: '记忆修补师，仿生人', personality: '安静', scenario: '废弃的维修站', opening: '', tags: ['科幻'], variables: {} }],
  ].map(([id, draft]) => ({ id, draft: { id, version: 1, source: 'original', allowStories: true, cover: '', ...draft } }));

  browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(origin + '/webapp2/favicon.ico');
  const quick = await page.evaluate(async ({ drafts, polished }) => {
    const { finalizeQuickRole } = await import('/webapp2/src/services/finalize-quick-role.ts');
    const result = [];
    for (const { id, draft } of drafts) {
      result.push({ id: id + '-no-ai', card: finalizeQuickRole(structuredClone(draft), {}) });
      result.push({ id: id + '-polished', card: finalizeQuickRole(structuredClone(draft), { text: { opening: polished, storyline: '围绕玩家与角色的相遇推进。' } }) });
    }
    return result;
  }, { drafts, polished });

  const samples = [];
  for (const { id, card } of quick) samples.push({ name: id, kind: 'character', title: card.name, content: roleContent(card) });
  // 手动创建：blankRole()（StudioView.vue:81-128）填入名称与身份后保存的内容；
  // 编辑器载入时另会补 storyIntro（StudioView.vue:507）。
  const blankRole = {
    id: 'blank', promptTier: 'standard', sourcePublicationId: undefined, artwork: undefined, name: '陆时',
    characterName: '', age: undefined, outputRules: '', storyTags: [], backgroundImageId: '', voiceConfigurationId: '',
    statusBarMode: undefined, authorNote: '', cardType: 'single', protagonists: undefined, source: 'original',
    player: { name: '', gender: 'unspecified', description: '' }, supportingRoles: [], storyTitle: '', plotRules: '',
    replyStyle: '', innerOs: true, pureChat: { enabled: false }, displayRules: [], commands: [], subtitle: '',
    introduction: '', tags: [], categories: [], cover: '', imageId: '', prompt: '', identity: '三十四岁的钟表匠',
    personality: '话短、克制', scenario: '', opening: '', before: '', after: '', presentation: undefined,
    configurationId: '', allowStories: false, variables: {}, contextPolicy: undefined, version: 0,
    storyIntro: '',
  };
  samples.push({ name: 'manual-blank-role', kind: 'character', title: blankRole.name, content: roleContent(blankRole) });
  // V4 测试夹具：旧钟表店，含正文样式、海报、外壳、小头像四种展示模板。
  for (const card of await previewDrafts()) samples.push({ name: 'v4-fixture-' + card.id, kind: 'character', title: card.name, content: roleContent(card) });
  // 内置作品（剧本），字段取自 BusinessWorkspace 的 storyFields。
  const storyFields = ['subtitle', 'introduction', 'tags', 'cover', 'imageId', 'opening', 'prompt', 'castIds', 'chapters'];
  for (const story of builtInStories) {
    const content = {};
    for (const key of storyFields) if (story[key] !== undefined) content[key] = structuredClone(story[key]);
    samples.push({ name: 'builtin-' + story.id, kind: 'story', title: story.name, content });
  }
  await writeFile(output, JSON.stringify(samples, null, 1));
  console.log(`写入 ${samples.length} 个样例到 ${output}`);
} finally {
  await browser?.close();
  process.kill(-dev.pid);
}
