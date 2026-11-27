// Isolated PostgreSQL verification of the real legacy report transaction methods.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url)).replace(/\/$/, '');
const legacy = fileURLToPath(new URL('../xyuno/', pathToFileURL(root + '/'))).replace(/\/$/, '');
const deps = createRequire(`${root}/xyuno-backend/services/xinyuzhou-api/package.json`);
const exports = JSON.parse(readFileSync(`${legacy}/packages/xinyuzhou-contracts/package.json`)).exports;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === '@xinyuzhou/contracts' || specifier.startsWith('@xinyuzhou/contracts/')) {
    const key = specifier === '@xinyuzhou/contracts' ? '.' : `.${specifier.slice('@xinyuzhou/contracts'.length)}`;
    return { url: pathToFileURL(`${legacy}/packages/xinyuzhou-contracts/${exports[key]}`).href, shortCircuit: true };
  }
  if (context.parentURL?.startsWith(pathToFileURL(legacy + '/').href) && !specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('node:'))
    return next(specifier, { ...context, parentURL: pathToFileURL(`${root}/xyuno-backend/${['parse5','css-tree'].includes(specifier) ? 'packages/xinyuzhou-contracts/index.mjs' : 'services/xinyuzhou-api/server.mjs'}`).href });
  return next(specifier, context);
} });
const { Database } = await import(`${legacy}/services/xinyuzhou-api/backend/db/database.mjs`);
const { AssetsService } = await import(`${legacy}/services/xinyuzhou-api/backend/assets/service.mjs`);
const { ProductService } = await import(`${legacy}/services/xinyuzhou-api/backend/product/service.mjs`);
const meta = JSON.parse(readFileSync(`${root}/.runtime/business-v0-local/metadata.json`));
const dsn = new URL(JSON.parse(readFileSync(`${root}/.runtime/dev-admin/environment.json`)).WEBAPP2_DATABASE_URL);
assert.equal(dsn.hostname, 'localhost');
assert.match(dsn.searchParams.get('host'), /^\/private\/tmp\/xyuno-admin-pg-/);
assert.match(meta.database, /^xyuno_v0_readonly_[a-f0-9]{12}$/);
dsn.pathname = '/' + meta.database;
const {localAssetStorage}=await import('../../xyuno-backend/services/xinyuzhou-api/backend/assets/local-storage.mjs');
const {verifySupport}=await import('./support-flow.mjs');
const db=new Database(dsn.href,'webapp2',3);
const storage=localAssetStorage({directory:`${root}/.runtime/business-v0-local/private-assets`,origin:meta.api,secret:readFileSync(`${root}/.runtime/business-v0-local/service.token`,'utf8').trim()});
const assets=new AssetsService(db,storage,'http://127.0.0.1:19998');
const product=new ProductService(db,{works:{assets}});assets.product=product;
try {await verifySupport({root,version:'v0',db,product,assets,storage,token:readFileSync(`${root}/.runtime/business-v0-local/admin.token`,'utf8').trim(),base:meta.api});}
finally {clearInterval(product.dashboardSampler);await db.close();}
