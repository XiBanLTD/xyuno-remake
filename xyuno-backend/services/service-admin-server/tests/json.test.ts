import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLegacyJson } from '../src/infrastructure/legacy-json.js';
import { LegacyResponseCleaner } from '../src/infrastructure/credentials.js';
test('stored JSON integers retain Python precision while decimals remain floats', () => {
    const value = parseLegacyJson('{"integer":9007199254740993,"negative":-9007199254740993,"float":9007199254740993.0,"small":42,"nested":[9007199254740993],"token":"secret"}');
    const clean = new LegacyResponseCleaner([]).clean(value);
    assert.deepEqual(clean, { integer: 9007199254740993n, negative: -9007199254740993n, float: 9007199254740992, small: 42, nested: [9007199254740993n] });
    assert.throws(() => parseLegacyJson('broken'), SyntaxError);
});
