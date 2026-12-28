import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { validateServiceApiIds } from '@xinyuzhou/service-rules/service-apis';
import type { ConnectionRepository, DirectAuthorizationSync } from '../ports/service-connections.js';

/** A local-only projection, never the source of authorization choices. */
export class LocalDirectAuthorizationSync implements DirectAuthorizationSync {
  constructor(private readonly repository: ConnectionRepository, private readonly file: string) {
    if (!isAbsolute(file)) throw Error('Local direct authorization snapshot requires an absolute path');
  }
  async sync(environment: string) {
    // This existing PostgreSQL advisory lock serializes saves and projections across processes.
    // Read after acquiring it, so a delayed older save cannot overwrite newer choices.
    // No database mutation here: file failure cannot undo a previously committed save.
    return this.repository.transaction(async tx => {
      const rows = await tx.authorizations(environment);
      const snapshot: Record<string, { allowed: string[]; revision: number }> = {};
      for (const row of rows) {
        if (row.environment !== environment || !validateServiceApiIds(row.direction, row.apis))
          throw Error('Invalid stored local direct authorization');
        snapshot[row.direction] = { allowed: row.apis, revision: row.revision };
      }
      // Missing directions remain absent, preserving the established defaults.
      const content = JSON.stringify(snapshot) + '\n';
      try { if (await readFile(this.file, 'utf8') === content) return rows; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      const directory = dirname(this.file);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const temporary = this.file + '.' + randomUUID() + '.tmp';
      try {
        const handle = await open(temporary, 'wx', 0o600);
        try { await handle.writeFile(content); await handle.sync(); }
        finally { await handle.close(); }
        await rename(temporary, this.file);
        const parent = await open(directory, 'r');
        try { await parent.sync(); } finally { await parent.close(); }
      } finally {
        await unlink(temporary).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
      }
      return rows;
    });
  }
}
