import { createHash } from 'node:crypto';
import type { Binding, Catalog, Profile } from '../ports/service-connections.js';

export class ConnectionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly context: Record<string, unknown> = {}
  ) {
    super(message);
  }
}
export function invalid(message: string): never {
  throw new ConnectionError(400, 'INVALID_CONFIG', message);
}
export function conflict(code: string, message: string, context?: Record<string, unknown>): never {
  throw new ConnectionError(409, code, message, context);
}
export function notFound(): never {
  throw new ConnectionError(404, 'NOT_FOUND', '找不到指定记录。');
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}
export function digest(value: unknown) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}
export function object(value: unknown, keys: string[]) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    invalid('对象包含无效字段。');
  return value as Record<string, unknown>;
}
export function string(value: unknown, size = 128): string {
  if (typeof value !== 'string' || !value.trim() || value.length > size || /[\x00-\x1f]/.test(value))
    invalid('文字字段为空、过长或包含控制字符。');
  return value.trim();
}
export function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    invalid('版本或序号必须是正整数。');
  return value;
}
function ref(v: unknown): string {
  if (typeof v !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:@-]{0,127}$/.test(v)) invalid('登记标识格式错误。');
  return v;
}
function immutableRef(value: unknown) {
  const id = ref(value);
  if (/(?:^|[.@:_-])latest(?:$|[.@:_-])/i.test(id)) invalid('材料和端点必须使用已登记的不可变版本。');
  return id;
}
export function usable(profile: Profile, now = Date.now()) {
  return profile.bindings.every(
    (b) =>
      !b.certificate ||
      (!b.certificate.revoked &&
        Date.parse(b.certificate.not_before) <= now &&
        Date.parse(b.certificate.not_after) > now)
  );
}
function unique(values: string[]) {
  if (new Set(values).size !== values.length) invalid('目录存在重复标识。');
}
export function validateCatalog(input: unknown): Catalog {
  const raw = object(input, ['nodes', 'profiles']);
  if (!Array.isArray(raw.nodes) || !Array.isArray(raw.profiles)) invalid('通信目录应包含节点和配置组合。');
  const nodes = raw.nodes.map((item) => {
    const n = object(item, ['node_id', 'environment', 'fingerprint256']);
    const fingerprint256 = string(n.fingerprint256).replaceAll(':', '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(fingerprint256)) invalid('控制通道证书指纹格式错误。');
    return { node_id: ref(n.node_id), environment: ref(n.environment), fingerprint256 };
  });
  unique(nodes.map((n) => n.node_id));
  unique(nodes.map((n) => n.fingerprint256));
  const profiles: Profile[] = raw.profiles.map((item) => {
    const p = object(item, [
      'environment',
      'direction',
      'profile_id',
      'label',
      'endpoint_refs',
      'timeout_profile_ref',
      'bindings'
    ]);
    const environment = ref(p.environment);
    if (p.direction !== 'business-to-client' && p.direction !== 'client-to-business')
      invalid('通信方向错误。');
    if (!Array.isArray(p.endpoint_refs) || !p.endpoint_refs.length || !Array.isArray(p.bindings))
      invalid('缺少端点或节点。');
    const endpoint_refs = p.endpoint_refs.map(immutableRef).sort();
    unique(endpoint_refs);
    const bindings: Profile['bindings'] = p.bindings.map((item) => {
      const b = object(item, [
        'node_id',
        'role',
        'certificate_ref',
        'certificate',
        'trust_ref',
        'credential_ref'
      ]);
      const node_id = ref(b.node_id);
      if (
        !nodes.some((n) => n.node_id === node_id && n.environment === environment) ||
        (b.role !== 'caller' && b.role !== 'receiver')
      )
        invalid('节点与环境或角色不匹配。');
      let certificate: Binding['certificate'];
      if (b.certificate !== undefined) {
        const m = object(b.certificate, [
          'issuer',
          'serial',
          'fingerprint256',
          'not_before',
          'not_after',
          'revoked'
        ]);
        const fingerprint256 = string(m.fingerprint256).replaceAll(':', '').toLowerCase();
        const not_before = Date.parse(string(m.not_before)),
          not_after = Date.parse(string(m.not_after));
        if (
          !/^[0-9a-f]{64}$/.test(fingerprint256) ||
          !Number.isFinite(not_before) ||
          !Number.isFinite(not_after) ||
          not_before >= not_after ||
          typeof m.revoked !== 'boolean'
        )
          invalid('证书公开元数据无效。');
        certificate = {
          issuer: string(m.issuer, 160),
          serial: ref(m.serial),
          fingerprint256,
          not_before: new Date(not_before).toISOString(),
          not_after: new Date(not_after).toISOString(),
          revoked: m.revoked
        };
      }
      return {
        node_id,
        role: b.role,
        ...(certificate ? { certificate } : {}),
        certificate_ref: immutableRef(b.certificate_ref),
        trust_ref: immutableRef(b.trust_ref),
        credential_ref: immutableRef(b.credential_ref)
      };
    });
    unique(bindings.map((b) => b.node_id));
    if (!bindings.some((b) => b.role === 'caller') || !bindings.some((b) => b.role === 'receiver'))
      invalid('配置需要调用节点和接收节点。');
    return {
      environment,
      direction: p.direction,
      profile_id: ref(p.profile_id),
      label: string(p.label, 80),
      endpoint_refs,
      timeout_profile_ref: immutableRef(p.timeout_profile_ref),
      bindings: bindings.sort((a, b) => a.node_id.localeCompare(b.node_id))
    };
  });
  unique(profiles.map((p) => p.profile_id));
  return { nodes, profiles };
}
