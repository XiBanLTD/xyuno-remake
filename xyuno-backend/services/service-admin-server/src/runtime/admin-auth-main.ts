import { readFileSync } from 'node:fs';
import pg from 'pg';
import { AdminAuthService } from '../business/admin-auth.js';
import { BootstrapService } from '../business/bootstrap.js';
import { PgAuthRepository } from '../data/admin-auth.js';
import { migrateAdminAuth } from '../data/admin-auth-migration.js';
import { PgBootstrapRepository } from '../data/bootstrap-repository.js';
import { AdminPasswords } from '../infrastructure/admin-passwords.js';
import { RootAndDigestCredentials } from '../infrastructure/credentials.js';
import type { ManagementServerOptions } from './server.js';
const filename = process.env.SERVICE_ADMIN_CONFIG;
if (!filename)
  throw Error(
    'Set SERVICE_ADMIN_CONFIG to the intended platform configuration',
  );
const config = JSON.parse(
  readFileSync(filename, 'utf8'),
) as ManagementServerOptions;
if (!config.postgres || !config.rootToken)
  throw Error('Incomplete platform configuration');
const [action, username] = process.argv.slice(2);
if (action !== 'migrate' && !(action === 'init-root' && username))
  throw Error('Usage: bun run admin-auth migrate | init-root <username>');
const pool = new pg.Pool(config.postgres);
try {
  if (action === 'migrate') await migrateAdminAuth(pool);
  else {
    const legacy = new BootstrapService(
      new PgBootstrapRepository(pool),
      new RootAndDigestCredentials(config.rootToken),
      config.bootstrap,
    );
    await new AdminAuthService(
      new PgAuthRepository(pool),
      legacy,
      new AdminPasswords(),
      config.rootToken,
    ).initializeRoot(username!);
  }
  console.log(
    action === 'migrate'
      ? '管理认证数据库已就绪。'
      : '已绑定 root 用户名，请使用原管理口令登录后签发一次性密码设置凭据。',
  );
} finally {
  await pool.end();
}
