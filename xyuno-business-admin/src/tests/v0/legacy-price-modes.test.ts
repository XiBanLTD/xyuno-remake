import { expect, test } from 'vitest';
import { legacyConfigForm } from '../../live/compat/v0/legacy-forms';
import { visibleFields } from '../../live/shared/forms/fields';

test.each([
  ['free', ['model', 'mode', 'enabled']],
  ['per_success', ['model', 'mode', 'unit', 'maximum', 'enabled']],
  ['characters', ['model', 'mode', 'input', 'output', 'maximum', 'enabled']],
  ['tokens', ['model', 'mode', 'input', 'output', 'maximum', 'enabled']],
] as const)('%s pricing exposes only applicable fields after switching modes', (mode, keys) => {
  const form = legacyConfigForm('prices', '编辑计价', { mode: 'tokens', revision: 7 });
  const values = { ...form.initial, mode };
  const fields = visibleFields(form, values);
  expect(fields.map(field => field.key)).toEqual(keys);
  if (mode === 'characters' || mode === 'tokens') {
    const unit = mode === 'tokens' ? 'Token' : '字符';
    expect(fields.find(field => field.key === 'input')?.label).toBe(`每千输入${unit}（积分）`);
    expect(fields.find(field => field.key === 'output')?.label).toBe(`每千输出${unit}（积分）`);
  }
});

test.each(['per_success', 'characters', 'tokens'])('switching %s pricing to free clears paid fields and keeps revision', mode => {
  const form = legacyConfigForm('prices', '编辑计价', {
    model: 'model1', mode, revision: 7, unit_price: 1250000,
    input_price: 2500000, output_price: 3000000, max_charge: 100000000, enabled: true,
  });
  expect(form.body({ ...form.initial, mode: 'free' })).toEqual({
    model: 'model1', mode: 'free', enabled: true, revision: 7,
    unit_price: 0, input_price: 0, output_price: 0, max_charge: 0,
  });
});

test.each(['characters', 'tokens'])('%s pricing preserves input/output amounts and cap', mode => {
  const form = legacyConfigForm('prices', '设置计价');
  expect(form.body({ ...form.initial, model: 'model1', mode, unit: '8', input: '1.25', output: '2.5', maximum: '10' }))
    .toMatchObject({ unit_price: 0, input_price: 1250000, output_price: 2500000, max_charge: 10000000 });
});

test('per-success pricing clears inactive character/token amounts', () => {
  const form = legacyConfigForm('prices', '设置计价');
  expect(form.body({ ...form.initial, model: 'model1', mode: 'per_success', unit: '2', input: '3', output: '4', maximum: '10' }))
    .toMatchObject({ unit_price: 2000000, input_price: 0, output_price: 0, max_charge: 10000000 });
});
