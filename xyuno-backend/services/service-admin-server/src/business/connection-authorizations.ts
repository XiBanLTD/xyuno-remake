import { serviceApiDirections, serviceApis, serviceApisOf, validateServiceApiIds, directionNames, type ServiceApiDirection } from '@xinyuzhou/service-rules/service-apis';
import type { Connection, ConnectionRepository, DirectAuthorizationSync, SavedAuthorization } from '../ports/service-connections.js';
import { ConnectionError, invalid, object } from './connection-profiles.js';
export type AuthorizationState = 'default' | 'applied' | 'pending';
/**
 * Which catalogued APIs may cross the communication nodes, per environment and direction.
 * Saving only records the choice; the choice reaches the nodes with the next connection revision
 * (test, then activation), so it takes effect for every Client of the environment at once.
 * An explicitly injected local projection additionally updates the direct-development receivers.
 */
export class ConnectionAuthorizations {
  constructor(private readonly db: ConnectionRepository, readonly environment = 'default', private readonly directSync?: DirectAuthorizationSync) {}
  async syncLocal() {
    if (!this.directSync) return;
    try { return await this.directSync.sync(this.environment); }
    catch { throw new ConnectionError(503, 'DIRECT_AUTHORIZATION_SYNC_FAILED', '本地直连授权同步失败；数据库中已保存的选择不会回滚，请重新读取授权核实并重试同步。'); }
  }
  async read(synchronize = true) {
    let synced: SavedAuthorization[] | undefined;
    let syncStatus: 'synced' | 'failed' = 'synced';
    if (synchronize) {
      try { synced = await this.syncLocal(); } catch { syncStatus = 'failed'; }
    }
    const { saved, connections } = await this.db.transaction(async tx => ({ saved: synced ?? await tx.authorizations(this.environment), connections: await tx.environment(this.environment) }));
    return {
      environment: this.environment,
      ...(this.directSync ? { local_direct_sync: true, local_direct_sync_status: syncStatus } : {}),
      catalog: serviceApis.map(api => ({ ...api, methods: [...api.methods] })),
      directions: Object.fromEntries(serviceApiDirections.map(direction => [direction, this.direction(direction,
        saved.find(row => row.direction === direction), connections.find(connection => connection.direction === direction))])),
    };
  }
  async save(actor: string, direction: unknown, input: unknown) {
    if (!(serviceApiDirections as readonly unknown[]).includes(direction)) invalid('通信方向错误。');
    const body = object(input, ['apis', 'revision']);
    if (!validateServiceApiIds(direction as string, body.apis)) invalid('API 清单无效，请重新读取后选择。');
    const revision = body.revision;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) invalid('缺少授权版本。');
    const apis = (body.apis as string[]).slice().sort();
    const row = await this.db.transaction(tx => tx.saveAuthorization(this.environment, direction as ServiceApiDirection, apis, revision, actor));
    if (!row) throw new ConnectionError(409, 'REVISION_CONFLICT', 'API 授权已被其他管理员修改，请重新读取。');
    await this.syncLocal();
    return (await this.read(false)).directions[direction as ServiceApiDirection];
  }
  private direction(direction: ServiceApiDirection, row: SavedAuthorization | undefined, connection: Connection | undefined) {
    const all = serviceApisOf(direction).map(api => api.id);
    const allowed = row ? row.apis.filter(id => all.includes(id)) : all;
    const live = connection?.revisions.find(revision => revision.revision === connection.last_converged_revision)?.profile.api_authorization;
    const liveAllowed = live ? live.rules.filter(rule => rule.allowed).map(rule => rule.id).sort() : undefined;
    // `applied`: the nodes enforce exactly this choice; `pending`: saved but the nodes still run an older revision.
    const state: AuthorizationState = !row && !live ? 'default'
      : row && liveAllowed && JSON.stringify(liveAllowed) === JSON.stringify(allowed.slice().sort()) ? 'applied' : 'pending';
    return {
      direction, name: directionNames[direction], configured: !!row, state, revision: row?.revision ?? 0, allowed,
      updated_by: row?.updated_by ?? null, updated_at: row?.updated_at ?? null, connected: !!connection,
    };
  }
}
