import { randomUUID } from 'node:crypto';
import type { Persona, PersonaAssets, PersonaRepository } from '../ports/personas.js';
export class PersonaError extends Error {
  constructor(readonly code: string, message: string, readonly details: Record<string, unknown> = {}) { super(message); }
}
function requireValue(ok: unknown, code: string, message: string): asserts ok {
  if (!ok) throw new PersonaError(code, message);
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
export class PersonasService {
  constructor(private readonly repository: PersonaRepository, private readonly assets: PersonaAssets) {}
  async list(accountId: string, limit: number, cursor: string) {
    const rows = await this.repository.list(accountId, cursor, limit + 1);
    const items = rows.slice(0, limit);
    return { items, next_cursor: rows.length > limit ? items.at(-1)?.id : null };
  }
  async get(accountId: string, id: string, lock = false): Promise<Persona> {
    const row = await this.repository.findOwned(accountId, id, lock);
    if (!row) throw new PersonaError('not_found', '内容不存在或无权访问。');
    return row;
  }
  async create(accountId: string, body: unknown): Promise<Persona> {
    fields(body, ['name', 'description', 'client_id', 'avatar_asset_id']);
    const avatar = text(body.avatar_asset_id ?? '', 'avatar_asset_id', 100) || null;
    if (avatar) await this.assets.requirePrivateAccess(avatar);
    const persona = await this.repository.create({
      id: `persona_${randomUUID()}`, account_id: accountId,
      name: text(body.name, 'name', 100, true),
      description: text(body.description ?? '', 'description', 10000),
      client_ref: body.client_id === undefined ? null : text(body.client_id, 'client_id', 100, true),
      avatar_asset_id: avatar,
    });
    await this.assets.replaceReferences(persona.id, avatar ? [avatar] : []);
    return persona;
  }
  async change(accountId: string, id: string, method: string, body: unknown) {
    fields(body, method === 'DELETE' ? ['revision'] : ['revision', 'name', 'description', 'avatar_asset_id']);
    const persona = await this.get(accountId, id, true);
    requireValue(typeof body.revision === 'number' && Number.isSafeInteger(body.revision) && body.revision >= 0,
      'revision_required', 'revision is required');
    if (body.revision !== Number(persona.revision))
      throw new PersonaError('revision_conflict', '内容已在其他操作中修改，请刷新后重试。', { revision: Number(persona.revision) });
    if (method === 'DELETE') {
      await this.repository.removeReferences(accountId, persona.id);
      await this.repository.remove(persona.id);
      return { id: persona.id, deleted: true };
    }
    if (method === 'PATCH') {
      const avatar = body.avatar_asset_id === undefined ? persona.avatar_asset_id : text(body.avatar_asset_id ?? '', 'avatar_asset_id', 100) || null;
      if (avatar) await this.assets.requirePrivateAccess(avatar);
      await this.assets.replaceReferences(persona.id, avatar ? [avatar] : []);
      return this.repository.update(persona.id, {
        name: text(body.name ?? persona.name, 'name', 100, true),
        description: text(body.description ?? persona.description, 'description', 10000), avatar_asset_id: avatar,
      });
    }
    return undefined;
  }
}
