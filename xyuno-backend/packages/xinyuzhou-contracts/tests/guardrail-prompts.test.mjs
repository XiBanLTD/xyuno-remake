import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLabelPrompts, promptForLabels, emptyLabelPrompts, intercepts, validLabel, KNOWN_LABELS } from '../runtime/guardrail-prompts.mjs';
const config = (value = {}) => ({ ...emptyLabelPrompts(), ...value });
test('nothing is added without a configuration, or when no label was hit', () => {
  assert.equal(promptForLabels(emptyLabelPrompts(), ['political_n']), '');
  assert.equal(promptForLabels(config({ general_prompt: '通用' }), []), '');
  assert.equal(promptForLabels(null, ['political_n']), '');
  assert.equal(promptForLabels(config({ general_prompt: '通用' }), 'political_n'), '');
});
test('a handled label takes its own prompt, else the general one; an empty own prompt adds nothing; duplicates are joined once', () => {
  const c = config({ general_prompt: '通用提示', prompts: { political_n: '政治提示', violent_weapons: '' }, intercept: { sexual_terms: false } });
  assert.equal(promptForLabels(c, ['political_n']), '政治提示');
  assert.equal(promptForLabels(c, ['violent_weapons']), '', 'written as empty: this label uses no prompt');
  assert.equal(promptForLabels(c, ['contraband_drug']), '通用提示', 'handled by default, no own prompt');
  assert.equal(promptForLabels(c, ['contraband_drug', 'contraband_gambling', 'political_n']), '通用提示\n政治提示');
  assert.equal(promptForLabels(c, ['sexual_terms']), '', 'switched off by the operator');
});
test('a label is handled when the operator says so, else by the V4 default for known labels; an unknown label is not', () => {
  assert.equal(intercepts(config(), 'political_n'), true);
  assert.equal(intercepts(config(), 'political_figure'), false);
  assert.equal(intercepts(config(), 'made_up'), false);
  assert.equal(intercepts(config({ intercept: { made_up: true, political_n: false } }), 'made_up'), true);
  assert.equal(intercepts(config({ intercept: { political_n: false } }), 'political_n'), false);
});
test('labels that are not label-shaped are ignored, not an error', () => {
  const c = config({ general_prompt: '通用', intercept: { a1: true } });
  assert.equal(promptForLabels(c, ['A1', '1a', '', null, 42, 'nonLabel', 'a1']), '通用');
  assert.ok(KNOWN_LABELS.every(validLabel));
});
test('a configuration is checked as a whole', () => {
  assert.deepEqual(checkLabelPrompts({ general_prompt: ' 通用 ', prompts: { political_n: ' 提示 ' }, intercept: { political_n: true } }).value, { general_prompt: '通用', prompts: { political_n: '提示' }, intercept: { political_n: true } });
  assert.deepEqual(checkLabelPrompts({}).value, { general_prompt: '', prompts: {}, intercept: {} });
  for (const bad of [null, [], { general_prompt: 'x'.repeat(401) }, { general_prompt: 1 }, { prompts: [] }, { prompts: { 'Bad-Label': 'x' } }, { prompts: { political_n: 'x'.repeat(401) } },
    { prompts: { political_n: 'a\0b' } }, { intercept: { political_n: 'yes' } }, { intercept: { nonLabel: true } }, { prompts: Object.fromEntries(Array.from({ length: 201 }, (_, i) => ['l' + i, 'x'])) }])
    assert.ok(checkLabelPrompts(bad).error, JSON.stringify(bad)?.slice(0, 60));
});
