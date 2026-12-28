import { directoryPreferences, mergeDraftChanges } from './workspace-directory.js';
import type { AccountsRepository, ProfileFact } from '../ports/accounts.js';
import { forwardPage, type BoundedPaging } from '../pagination.js';
import { factBounds } from './page-bounds.js';
export class AccountError extends Error {
  constructor(readonly code: string, message: string, readonly details: Record<string, unknown> = {}) { super(message); }
}
function requireValue(ok: unknown, code: string, message: string): asserts ok {
  if (!ok) throw new AccountError(code, message);
}
function fields(body: unknown, allowed: string[]): asserts body is Record<string, unknown> {
  requireValue(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', 'Expected a JSON object');
  for (const key of Object.keys(body)) requireValue(allowed.includes(key), 'unknown_field', `Unsupported field: ${key}`);
}
function text(value: unknown, name: string, max: number, required = false): string {
  requireValue(typeof value === 'string' && value.length <= max && !value.includes('\0') && (!required || value.trim()),
    'invalid_field', `${name} must be ${required ? 'nonempty ' : ''}text of at most ${max} characters`);
  return value;
}
function revision(body: Record<string, unknown>, actual: number) {
  requireValue(typeof body.revision === 'number' && Number.isSafeInteger(body.revision) && body.revision >= 0, 'revision_required', 'revision is required');
  if (body.revision !== Number(actual)) throw new AccountError('revision_conflict', '内容已在其他操作中修改，请刷新后重试。', { revision: Number(actual) });
}
export class AccountsService {
  constructor(private readonly repository: AccountsRepository) {}
  async profile(accountId: string, settings: unknown, revision: number, paging: BoundedPaging = { limit: factBounds.limit, cursor: null }) {
    const page = forwardPage(await this.repository.listFactPage(accountId, paging.cursor, paging.limit + 1), paging.limit);
    return { settings, revision, facts: page.items, facts_has_more: page.has_more, facts_next_cursor: page.next_cursor };
  }
  async preferences(accountId: string, body: unknown) {
    fields(body, ['revision', 'preferences', 'display', 'phone', 'draft_changes']);
    const fresh = await this.repository.lockAccount(accountId);
    revision(body, fresh.revision);
    const preferences = body.draft_changes === undefined ? body.preferences ?? fresh.preferences
      : mergeDraftChanges(body.preferences, fresh.preferences, body.draft_changes);
    const display = body.display ?? fresh.display;
    fields(display, ['name', 'bio', 'avatar']);
    for (const k of Object.keys(display)) text(display[k], k, k === 'bio' ? 2000 : k === 'avatar' ? 300000 : 200);
    requireValue(preferences && typeof preferences === 'object' && !Array.isArray(preferences) && JSON.stringify(preferences).length < 1000000,
      'invalid_preferences', 'Invalid preferences');
    // Runtime JSON objects are narrowed here, not coerced or stripped.
    const values = preferences as Record<string, unknown>;
    if (values.player !== undefined) {
      fields(values.player, ['name', 'gender', 'description']);
      if (values.player.name !== undefined) text(values.player.name, 'player.name', 20);
      if (values.player.description !== undefined) text(values.player.description, 'player.description', 300);
      requireValue(values.player.gender === undefined || ['unspecified', 'female', 'male', 'other'].includes(values.player.gender as string), 'invalid_player', '玩家性别无效。');
    }
    if (Object.hasOwn(body, 'phone')) {
      const phone = body.phone;
      requireValue(phone === null || (typeof phone === 'string' && /^[+]?[0-9]{7,15}$/.test(phone)),
        'invalid_phone', '请输入 7 至 15 位数字的联系电话，可带 + 国家区号。');
      await this.repository.setContactPhone(accountId, phone);
    }
    const result = await this.repository.updatePreferences(accountId, values, display);
    return body.draft_changes === undefined || !result ? result : { ...result, preferences: directoryPreferences(result.preferences) };
  }
  async settings(accountId: string, body: unknown) {
    fields(body, ['revision', 'extraction_enabled', 'injection_enabled']);
    const row = await this.repository.lockAccount(accountId);
    revision(body, row.revision);
    const settings = { ...row.profile_settings };
    for (const k of ['extraction_enabled', 'injection_enabled']) {
      if (k in body) {
        requireValue(typeof body[k] === 'boolean', 'invalid_field', `${k} must be boolean`);
        settings[k] = body[k];
      }
    }
    return this.repository.updateSettings(accountId, settings);
  }
  async changeFact(accountId: string, id: string, method: string, body: unknown): Promise<ProfileFact | undefined> {
    fields(body, method === 'DELETE' ? ['revision'] : ['revision', 'fact', 'status']);
    const fact = await this.repository.lockFact(accountId, id);
    if (!fact) throw new AccountError('not_found', '内容不存在或无权访问。');
    revision(body, fact.revision);
    const status = method === 'DELETE' ? 'deleted' : (body.status ?? 'confirmed');
    requireValue(['confirmed', 'disabled', 'deleted'].includes(status as string), 'invalid_status', 'Invalid fact status');
    const value = text(body.fact ?? fact.fact, 'fact', 1000, true);
    if (method === 'PATCH' || method === 'DELETE') return this.repository.updateFact(fact.id, value, status as string);
    return undefined;
  }
}
