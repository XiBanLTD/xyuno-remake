import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { legacyWorkspaceSource } from '../compat/legacy-workspace.mjs';

test('legacy configuration never silently creates or assumes an empty source', () => {
  const dir = mkdtempSync(join(tmpdir(), 'legacy-config-'));
  try {
    const path = join(dir, 'missing.sqlite');
    assert.throws(() => legacyWorkspaceSource({ legacyDatabase: path }));
    assert.equal(existsSync(path), false);
    assert.throws(() => legacyWorkspaceSource({ legacyDatabase: path, legacyMode: 'none' }));
    assert.equal(legacyWorkspaceSource({}).read, undefined);
    assert.equal(legacyWorkspaceSource({ legacyMode: 'none' }).absent, true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
