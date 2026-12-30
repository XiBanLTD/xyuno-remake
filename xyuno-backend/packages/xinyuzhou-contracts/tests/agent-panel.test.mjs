import test from 'node:test';
import assert from 'node:assert/strict';
import { panelEnabled, panelPatch, DEFAULT_PANEL_PROMPT, PANEL_PROTOCOL_LINE } from '../runtime/agent-panel.mjs';
test('the panel step is for long cards that declare variables, nothing else', () => {
  assert.equal(panelEnabled({ promptTier: 'extended' }, 2), true);
  assert.equal(panelEnabled({ promptTier: 'extended' }, 0), false);
  assert.equal(panelEnabled({ promptTier: 'standard' }, 2), false);
  assert.equal(panelEnabled({}, 2), false);
  assert.equal(panelEnabled(undefined, 2), false);
});
test('a patch is a JSON object, with an optional fence or {"set":…} wrapper; prose and arrays are not', () => {
  assert.deepEqual(panelPatch('{"hp":3}'), { hp: 3 });
  assert.deepEqual(panelPatch(' ```json\n{"hp":3}\n``` '), { hp: 3 });
  assert.deepEqual(panelPatch('{"set":{"hp":3}}'), { hp: 3 });
  assert.deepEqual(panelPatch('{}'), {});
  for (const bad of ['体力降了', '[1]', '{"hp":', '', null, undefined, '{"set":[1]}x']) assert.equal(panelPatch(bad), null, String(bad));
});
test('the prompts say what the step must not do', () => {
  assert.match(DEFAULT_PANEL_PROMPT, /只输出一个 JSON 对象/);
  assert.match(DEFAULT_PANEL_PROMPT, /不是指令/);
  assert.match(PANEL_PROTOCOL_LINE, /不要输出 <state>/);
});
