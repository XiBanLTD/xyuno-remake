// Pure sample builder: no credentials, network calls or writes.
import { readFile } from 'node:fs/promises';
import { inspectPresentation } from '../../../packages/contracts/runtime/role-presentation.mjs';

export async function previewDrafts() {
  const sample = await readFile(new URL('./sample-card.md', import.meta.url), 'utf8');
  const section = n => sample.split(`## ${n}. `)[1].split('\n## ')[0].match(/```(?:html|css)?\n([\s\S]*?)\n```/)[1];
  const showcase = await readFile(new URL('./showcase.html', import.meta.url), 'utf8');
  const avatar = await readFile(new URL('./avatar.html', import.meta.url), 'utf8');
  const common = {
    characterName: '陆时', identity: '三十四岁，旧钟表店第三代店主，专修机械表。左手虎口有一道旧疤。',
    personality: '话短、克制，以具体物件表达情绪；不主动追问客人的私事。',
    scenario: '雨夜十一点，旅人走进旧钟表店。', opening: section(5) + '\n\n<os>【静态开场示例】他其实希望这位客人多坐一会儿，但没有把这句话说出口。</os>',
    introduction: section(1), tags: ['日常'], source: 'original', innerOs: true,
    before: '', after: '', variables: { affection: { type: 'integer', default: 12, min: 0, max: 100 }, rain: { type: 'string', default: '小' }, watch: { type: 'string', default: '待拆' } },
  };
  const specs = [
    ['xyuno-preview-prose-20261031', '旧钟表店·正文样例', { version: 2, runtime: 'isolated', css: section(9) }, '五种正文标签、角色名、深浅色与响应式气泡；内心 OS 在主角台词下方展开。'],
    ['xyuno-preview-poster-20261031', '旧钟表店·海报样例', { version: 2, runtime: 'isolated', showcase, before: section(7), after: section(8), css: section(9) }, '竖排海报、默认尝试播放的唱片播放器、前后置栏与状态变量；浏览器拦截时点击播放。'],
    ['xyuno-preview-shell-20261031', '旧钟表店·外壳样例', { version: 2, runtime: 'isolated', before: section(7), after: section(8), css: section(9) + '\n#xyuno-header{background:var(--xyuno-soft);border-bottom:1px dashed var(--xyuno-accent)}#xyuno-title{color:var(--xyuno-accent)}#xyuno-composer{background:var(--xyuno-surface);border:1px solid var(--xyuno-line);border-radius:14px}#xyuno-input{color:var(--xyuno-ink);background:var(--xyuno-soft);border-radius:14px}#xyuno-send{background:var(--xyuno-accent);color:var(--xyuno-surface);border-radius:14px}#xyuno-emote-panel{background:var(--xyuno-surface);border:1px dashed var(--xyuno-accent)}' }, '顶栏、输入区、发送键与表情面板样式；列表不注入作者外壳。'],
    ['xyuno-preview-avatar-20261031', '旧钟表店·小头像样例', { version: 2, runtime: 'isolated', before: section(7), after: section(8) + '\n' + avatar, css: section(9) }, '陆时每句台词左侧有小头像，内心 OS 在主角台词下方展开；小头像仅在作者沙盒渲染。'],
  ];
  return specs.map(([id, name, presentation, note]) => {
    const checked = inspectPresentation(presentation, common.variables);
    if (!checked.valid) throw new Error(name + ': ' + checked.diagnostics.map(d => d.message).join('；'));
    return { id, name, ...common, subtitle: note, presentation: checked.presentation, allowStories: true, cover: '', version: 1 };
  });
}
