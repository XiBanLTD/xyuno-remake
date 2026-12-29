import test from 'node:test';
import assert from 'node:assert/strict';
import { validateContent, validateCardBudget } from '../src/business/works/service.ts';
import { frozenItems } from '../src/business/cases/frozen-moderation.ts';
import { imageIds } from '../src/business/assets/images.ts';

const rejects = (run: () => unknown, code: string) => assert.throws(run, (error: { code?: string }) => error.code === code);
const asset = (n: number) => `asset_${String(n).padStart(8, '0')}-0000-0000-0000-000000000000`;
const line = (patch: Record<string, unknown> = {}) => ({ id: 'story_a', title: '雨夜', intro: '开始', opening: '你好', ...patch });

test('the six fields written by the player client are saved unchanged', () => {
  const content = {
    identity: '馆员', opening: '你好', promptTier: 'extended', storyIntro: '雨夜开始', stageEnabled: true,
    postHistoryInstruction: '保持克制', cardType: 'multi',
    protagonists: [{ name: '天禄', persona: '书屋馆员', age: 30 }, { name: '玄微', persona: '守门人' }],
  };
  assert.deepEqual(validateContent('character', structuredClone(content), '多角色'), content);
});

test('the fields keep their V4 type and length limits', () => {
  for (const content of [
    { promptTier: 'premium' }, { stageEnabled: 1 }, { storyIntro: 'x'.repeat(301) }, { postHistoryInstruction: 1 },
    { cardType: 'multi', protagonists: [] }, { cardType: 'multi', protagonists: [{ name: '甲', persona: '', admin: true }] },
  ]) rejects(() => validateContent('character', content, '角色'), 'invalid_character');
  rejects(() => validateContent('story', { promptTier: 'standard' }, '剧本'), 'unknown_field');
  rejects(() => validateContent('character', { promptTier: 'standard', unexpected: 1 }, '角色'), 'unknown_field');
});

test('postHistoryInstruction counts toward the card budget', () => {
  rejects(() => validateContent('character', { postHistoryInstruction: '长'.repeat(35001) }, '角色'), 'character_card_too_large');
});

test('story lines are validated like cards and mirrored into the root fields', () => {
  const saved = validateContent('character', {
    identity: '馆员', opening: '被替换', stories: [line({ plotRules: '走向一' }), line({ id: 'story_b', title: '晴天', opening: '早安', plotRules: '走向二' })],
  }, '多世界线');
  assert.equal(saved.opening, '你好');
  assert.equal(saved.storyTitle, '雨夜');
  assert.equal(saved.storyIntro, '开始');
  assert.equal(saved.plotRules, '走向一');
  assert.equal(saved.identity, '馆员');
  assert.deepEqual((saved.stories as { id: string }[]).map(story => story.id), ['story_a', 'story_b']);
});

test('story line limits: count, keys, ids, title, intro, opening', () => {
  const run = (stories: unknown) => () => validateContent('character', { stories }, '角色');
  rejects(run([]), 'invalid_character');
  rejects(run('x'), 'invalid_character');
  rejects(run(Array.from({ length: 6 }, (_, i) => line({ id: `story_${i}` }))), 'invalid_character');
  rejects(run([line({ admin: true })]), 'invalid_character');
  rejects(run([line({ id: 'bad id' })]), 'invalid_character');
  rejects(run([line(), line()]), 'invalid_character');
  rejects(run([line({ title: ' ' })]), 'invalid_character');
  rejects(run([line({ title: '长'.repeat(16) })]), 'invalid_character');
  rejects(run([line({ intro: '长'.repeat(301) })]), 'invalid_field');
  rejects(run([line({ opening: '' })]), 'invalid_character');
  rejects(run([line({ presentation: [] })]), 'invalid_presentation');
  rejects(run([line({ presentation: { statusSource: { before: '', after: '', unified: 'yes' } } })]), 'invalid_character');
  rejects(run([line({ presentation: { statusSource: { before: '', after: '', unified: false, extra: 1 } } })]), 'unknown_field');
  rejects(run([line({ postHistoryInstruction: '长'.repeat(35001) })]), 'character_card_too_large');
  rejects(() => validateContent('story', { stories: [line()] }, '剧本'), 'unknown_field');
});

test('each story line passes the presentation sanitizer', () => {
  // Scripts and event handlers in a status panel stop at the authoring-style check, CSS and tags at the presentation sanitizer.
  rejects(() => validateContent('character', { stories: [line({ presentation: { version: 2, before: '<script>alert(1)</script>' } })] }, '角色'), 'style_placement');
  rejects(() => validateContent('character', { stories: [line({ presentation: { before: '<p onclick="x()">x</p>' } })] }, '角色'), 'style_placement');
  rejects(() => validateContent('character', { stories: [line({ presentation: { css: '.a{background:url(https://evil.example/x.png)}' } })] }, '角色'), 'invalid_presentation');
  rejects(() => validateContent('character', { stories: [line({ presentation: { after: '<iframe src="https://evil.example"></iframe>' } })] }, '角色'), 'invalid_presentation');
});

test('assets used only by a story line are still referenced', () => {
  const ids = imageIds({ stories: [{ backgroundImageId: asset(1), opening: '', presentation: undefined }] });
  assert.deepEqual(ids, [asset(1)]);
});

test('moderation covers the new fields and every story line', () => {
  const content = {
    postHistoryInstruction: '后置A', storyIntro: '简介B', protagonists: [{ name: '甲', persona: '设定C' }],
    stories: [{ id: 'story_a', title: '标题D', intro: '简介E', opening: '开场F', plotRules: '走向G', presentation: { version: 2, css: '.x{}' } }],
  };
  const items = frozenItems({ source: 'publication', snapshot: { kind: 'character', name: '作品', content } } as never);
  const text = items.map(item => item.value).join('\n');
  for (const needle of ['后置A', '简介B', '设定C', '标题D', '简介E', '开场F', '走向G', '.x{}']) assert.ok(text.includes(needle), needle);
});
test('status-bar scripts: the authoring gate still rejects them, snapshot revalidation strips them and keeps the rest', () => {
  const presentation = { version: 2, runtime: 'isolated', before: '<div class="bar"><script>alert(1)</script><b>第三幕</b></div>', after: '<p>体力</p><script>window.x=1</script>', showcase: '<div id="s"></div><script>window.show=1</script>' };
  // Typed or imported through the API, a script in before/after never reaches storage.
  rejects(() => validateContent('character', { identity: '馆员', presentation }, '角色'), 'style_placement');
  // A snapshot stored before the rule is cleaned when it is revalidated (publication, conversation start, cast).
  const snapshot = validateCardBudget({ kind: 'character', name: '角色', content: { identity: '馆员', presentation } });
  const result = snapshot.content.presentation as Record<string, string>;
  assert.equal(result.before, '<div class="bar"><b>第三幕</b></div>');
  assert.equal(result.after, '<p>体力</p>');
  assert.match(result.showcase, /<script>window\.show=1<\/script>/);
  assert.deepEqual(validateCardBudget(structuredClone(snapshot)), snapshot);
});
