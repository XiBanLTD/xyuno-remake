import { Database } from '../../src/data/database.js';
import { ProductService } from '../../backend/product/service.mjs';
import { temporaryPostgres } from './postgres.mjs';
export async function domainFixture(t, schema = 'domain_migration') {
  const pg = temporaryPostgres();
  const db = new Database(pg.config, schema);
  t.after(async () => { await db.close(); pg.close(); });
  await db.migrate();
  const product = new ProductService(db);
  await product.migrate();
  // Existing production timer behavior is not changed by this fixture.
  clearInterval(product.dashboardSampler);
  t.after(async () => { await product.events.close(); });
  return {db,pg,schema};
}
