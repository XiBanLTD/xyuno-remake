import { describe, expect, test } from 'bun:test';
import { failureDiagnostic } from '../../src/api/middleware/failure-diagnostic.js';

describe('safe HTTP failure diagnostics', () => {
  test('preserves SQLSTATE and source location without messages, SQL or personal data', () => {
    const cause = Object.assign(new Error('secret@example.com in query parameters'), { code: '42P01' });
    cause.stack = 'Error: secret@example.com\n    at query (/private/app/src/data/repository.ts:12:9)';
    const error = new Error('Failed query: SELECT password FROM accounts', { cause });
    error.name = 'DrizzleQueryError';
    error.stack = 'Error: SELECT password FROM accounts\n    at run (/private/app/node_modules/drizzle-orm/pg-core/session.js:22:8)';
    expect(failureDiagnostic(error)).toEqual([
      { category: 'DrizzleQueryError', locations: ['node_modules/drizzle-orm/pg-core/session.js:22:8'] },
      { category: 'Error', code: '42P01', locations: ['src/data/repository.ts:12:9'] },
    ]);
  });

  test('reports the missing migration version and stops cyclic causes', () => {
    const error = Object.assign(new Error('Missing migration product/11'), { code: 'MIGRATION_REQUIRED_PRODUCT_11' });
    error.cause = error;
    expect(failureDiagnostic(error)).toHaveLength(1);
    expect(failureDiagnostic(error)[0].code).toBe('MIGRATION_REQUIRED_PRODUCT_11');
  });
});
