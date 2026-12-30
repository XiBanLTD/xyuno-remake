import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SUPPORT_PROMPT, supportReplyText } from '../runtime/support-assistant.mjs';
test('plain replies pass through trimmed; literal markup inside a plain reply stays readable', () => {
  assert.equal(supportReplyText('  请先试试重新登录。 '), '请先试试重新登录。');
  assert.equal(supportReplyText('你可以写 <message> 标签试试'), '你可以写 <message> 标签试试');
  assert.equal(supportReplyText(undefined), '');
});
test('role-play protocol blocks are unwrapped and private blocks dropped', () => {
  assert.equal(supportReplyText('<message speaker="小助手">你好</message><narration>点头</narration><think>内心</think><status>x</status>'), '你好\n点头');
});
test('the built-in prompt states v1 facts only: no QQ mailbox rule, no device backup, no promise to hand over to a person', () => {
  assert.doesNotMatch(DEFAULT_SUPPORT_PROMPT, /QQ|设备|备份|导出我的数据/);
  assert.match(DEFAULT_SUPPORT_PROMPT, /小红书号或内测邀请码/);
  assert.match(DEFAULT_SUPPORT_PROMPT, /不许承诺赔偿、处理时限或转人工/);
  assert.ok(DEFAULT_SUPPORT_PROMPT.length < 3000);
});
