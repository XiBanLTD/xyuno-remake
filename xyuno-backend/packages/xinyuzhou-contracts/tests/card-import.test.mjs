import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { CardImportError, importCard, plainText, readCardSource } from '../runtime/card-import.mjs';

const png = (...chunks) => Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks.map(([type, data]) => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  return Buffer.concat([head, data, Buffer.alloc(4)]);
}), (() => { const end = Buffer.alloc(12); end.writeUInt32BE(0, 0); end.write('IEND', 4, 'ascii'); return end; })()]);
const text = (key, value) => ['tEXt', Buffer.concat([Buffer.from(key + '\0', 'latin1'), Buffer.from(Buffer.from(value, 'utf8').toString('base64'), 'latin1')])];
const card = (data, spec = 'chara_card_v2') => JSON.stringify({ spec, data });
const code = (fn) => { try { fn(); } catch (error) { return error instanceof CardImportError ? error.code : error.message; } return 'none'; };

test('a V2 JSON card maps its text fields and keeps the tier', () => {
  const source = readCardSource(Buffer.from(card({ name: '林夏', description: '二十岁的画师', personality: '安静', scenario: '雨夜的画室', first_mes: '你来了。', creator_notes: '作者说明',
    system_prompt: '保持角色', post_history_instructions: '结尾留白' })));
  const { work, report } = importCard(source, { tier: 'extended' });
  assert.equal(work.kind, 'character');
  assert.equal(work.name, '林夏');
  assert.deepEqual(work.content, { promptTier: 'extended', identity: '二十岁的画师', personality: '安静', scenario: '雨夜的画室', authorNote: '作者说明', prompt: '保持角色',
    postHistoryInstruction: '结尾留白', opening: '你来了。' });
  assert.equal(report.source, 'chara_card_v2');
});

test('PNG metadata (tEXt, base64) is read; a plain PNG says so; broken chunks are rejected', () => {
  const body = card({ name: 'PNG 卡', first_mes: '你好' }, 'chara_card_v3');
  assert.equal(importCard(readCardSource(png(text('chara', body)))).work.name, 'PNG 卡');
  assert.equal(importCard(readCardSource(png(text('ccv3', body)))).work.name, 'PNG 卡');
  assert.equal(code(() => readCardSource(png(['IDAT', Buffer.from('x')]))), 'PNG_WITHOUT_CARD_DATA');
  const truncated = png(text('chara', body)).subarray(0, 40);
  assert.equal(code(() => readCardSource(truncated)), 'invalid_card_source');
  assert.equal(code(() => readCardSource(png(['tEXt', Buffer.from('chara\0!!!notbase64', 'latin1')]))), 'invalid_card_source');
  const compressed = ['iTXt', Buffer.concat([Buffer.from('chara\0', 'latin1'), Buffer.from([1, 0, 0, 0]), deflateSync(Buffer.from(Buffer.from(body).toString('base64'), 'latin1'))])];
  assert.equal(importCard(readCardSource(png(compressed))).work.name, 'PNG 卡');
});

test('size limits are reported as card_too_large with the payload_too_large kind', () => {
  try { readCardSource(Buffer.from('{' + ' '.repeat(5 * 1024 * 1024 + 1))); assert.fail('accepted'); }
  catch (error) { assert.equal(error.code, 'card_too_large'); assert.equal(error.kind, 'payload_too_large'); }
  assert.equal(code(() => readCardSource(Buffer.alloc(10 * 1024 * 1024 + 1, 0x20))), 'card_too_large');
  assert.equal(code(() => readCardSource(Buffer.from('plain text'))), 'unsupported_card_format');
  assert.equal(code(() => readCardSource(Buffer.alloc(0))), 'invalid_card_source');
});

test('unsupported specs, missing names and bad JSON are invalid_card_source', () => {
  assert.equal(code(() => importCard('{"spec":"other","data":{"name":"x"}}')), 'invalid_card_source');
  assert.equal(code(() => importCard('{"spec":"chara_card_v2","data":{"name":"  "}}')), 'invalid_card_source');
  assert.equal(code(() => importCard('{not json')), 'invalid_card_source');
});

test('markup is reduced to text and reported; scripts and styles never survive', () => {
  const { work, report } = importCard(card({ name: '展示卡', first_mes: '<div class="x" onclick="steal()">你好<br>世界</div><script>alert(1)</script><style>p{}</style><p>第二段</p>' }));
  assert.equal(work.content.opening, '你好\n世界\n第二段');
  assert.doesNotMatch(JSON.stringify(work), /script|onclick|alert|<style/);
  assert.ok(report.warnings.some((item) => item.code === 'DISPLAY_NOT_IMPORTED' && item.field === 'opening'));
  assert.deepEqual(plainText('纯文字'), { text: '纯文字', markup: false });
});

test('alternate greetings become story lines, capped at five, with the extras reported as dropped', () => {
  const { work, report } = importCard(card({ name: '多开场', first_mes: '一', alternate_greetings: ['二', '三', '四', '五', '六', '  '] }));
  assert.equal(work.content.stories.length, 5);
  assert.deepEqual(work.content.stories.map((story) => story.opening), ['一', '二', '三', '四', '五']);
  assert.equal(work.content.stories[0].id, 'legacy');
  assert.equal(report.stats.dropped, 1);
  assert.equal(report.dropped[0].code, 'STORY_LIMIT');
  assert.equal(importCard(card({ name: '单开场', first_mes: '一' })).work.content.stories, undefined);
  const shared = importCard(card({ name: '共用', first_mes: '一', alternate_greetings: ['二'], post_history_instructions: '留白', system_prompt: '主提示' })).work.content;
  assert.deepEqual(shared.stories.map((story) => story.postHistoryInstruction), ['留白', '留白']);
  assert.equal(shared.postHistoryInstruction, '留白');
});

test('a Lumeow card with several leads becomes a multi-character card; unsupported parts are listed', () => {
  const { work, report } = importCard(card({ name: '双主角', description: '共同背景', first_mes: '开场', character_book: { entries: [1] },
    extensions: { lumeow: { character_settings: [{ characterName: '甲', characterPersona: '甲的人设', characterAge: 20 }, { characterName: '乙', characterPersona: '乙的人设' }], scenarios: [{ title: 'x' }] }, regex_scripts: [{ a: 1 }] } }));
  assert.equal(work.content.cardType, 'multi');
  assert.deepEqual(work.content.protagonists, [{ name: '甲', persona: '甲的人设', age: 20 }, { name: '乙', persona: '乙的人设' }]);
  assert.equal(work.content.characterName, '甲');
  assert.equal(work.content.prompt, '共同背景');
  assert.equal(work.content.identity, undefined);
  const codes = report.warnings.map((item) => item.code);
  assert.ok(codes.includes('LUMEOW_UNSUPPORTED') && codes.includes('UNSUPPORTED_PANEL_REGEX'));
});

const XML = `<?xml version="1.0"?><mufy-character><元信息><名称>雾岛</名称><封面图>https://example.invalid/c.png</封面图></元信息><人设>港口的守灯人 &amp; 向导</人设>
<情节设定>夜航</情节设定><作者的话><![CDATA[感谢 <b>阅读</b>]]></作者的话><招呼语>欢迎登岛</招呼语><逆境处理>先安抚</逆境处理><输出设定>用第三人称<div class="panel">面板</div></输出设定>
<小剧场>${Buffer.from(JSON.stringify({ salt: 'a', iv: 'b', ciphertext: 'c' })).toString('base64')}</小剧场><美化><样式代码>.a{}</样式代码></美化><其他>未映射</其他></mufy-character>`;

test('a mufy-character XML card maps its fields; encrypted showcase, images and styles are warned about', () => {
  const { work, report } = importCard(readCardSource(Buffer.from(XML)));
  assert.equal(work.name, '雾岛');
  assert.equal(work.content.identity, '港口的守灯人 & 向导');
  assert.equal(work.content.authorNote, '感谢 阅读');
  assert.equal(work.content.opening, '欢迎登岛');
  assert.equal(work.content.plotRules, '先安抚');
  assert.match(work.content.outputRules, /^用第三人称/);
  assert.doesNotMatch(JSON.stringify(work), /<div/);
  const codes = report.warnings.map((item) => item.code);
  for (const expected of ['ENCRYPTED_SECTION', 'IMAGE_NOT_IMPORTED', 'UNMAPPED_SOURCE', 'DISPLAY_NOT_IMPORTED']) assert.ok(codes.includes(expected), expected);
});

test('XML structure attacks are refused: DOCTYPE, entities, wrong root, mismatched tags, depth', () => {
  for (const bad of [
    '<!DOCTYPE x [<!ENTITY a "b">]><mufy-character><元信息><名称>x</名称></元信息></mufy-character>',
    '<other><元信息><名称>x</名称></元信息></other>',
    '<mufy-character><元信息><名称>x</元信息></名称></mufy-character>',
    '<mufy-character>' + '<a>'.repeat(40) + '</a>'.repeat(40) + '</mufy-character>',
    '<mufy-character><a>未闭合</mufy-character>',
  ]) assert.equal(code(() => importCard(bad)), 'invalid_card_source', bad.slice(0, 40));
});
