import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const result = await build({ entryPoints: ['src/services/authoring-budget.ts'], bundle: true, write: false, format: 'esm', platform: 'node' });
const { authoringCharacters, authoringBreakdown } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].text).toString('base64'));
test('author content starts at zero, includes display copy, retains explicit ages and excludes generated presentation', () => {
  const card = { name: '', identity: '', introduction: '', authorNote: '', presentation: { version: 2, runtime: 'isolated', css: '.template {}', showcase: '<p>固定模板</p>' } };
  assert.equal(authoringCharacters(card), 0);
  card.name = '四字作品'; assert.equal(authoringCharacters(card), 4);
  card.authorNote = '作者的话'; assert.equal(authoringCharacters(card), 8);
  card.age = 18; assert.equal(authoringBreakdown(card).age, 2);
  assert.equal(authoringCharacters(card), 10);
  card.identity = '🙂'; assert.equal(authoringCharacters(card), 12);
  card.identity = '字'.repeat(7990); assert.equal(authoringCharacters(card), 8000);
  card.identity += '字'; assert.equal(authoringCharacters(card), 8001);
});
