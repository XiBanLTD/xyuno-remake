import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { serviceApiById, type ServiceApiRule } from '@xinyuzhou/service-rules/service-apis';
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
  const raw = object(input, ['nodes', 'profiles', 'assets']);
  if (!Array.isArray(raw.nodes) || !Array.isArray(raw.profiles)) invalid('通信目录应包含节点和配置组合。');
  const nodes = raw.nodes.map((item) => {
    const n = object(item, ['node_id', 'environment', 'fingerprint256', 'label']);
    const fingerprint256 = string(n.fingerprint256).replaceAll(':', '').toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(fingerprint256)) invalid('控制通道证书指纹格式错误。');
    return { node_id: ref(n.node_id), environment: ref(n.environment), fingerprint256, ...(n.label === undefined ? {} : { label: string(n.label, 80) }) };
  });
  unique(nodes.map((n) => n.node_id));
  unique(nodes.map((n) => n.fingerprint256));
  const profiles: Profile[] = raw.profiles.map((item) => validateProfile(item, nodes));
  unique(profiles.map((p) => p.profile_id));
  const catalog: Catalog = { nodes, profiles };
  if (raw.assets !== undefined) {
    const a = object(raw.assets, ['endpoints', 'timeouts', 'bindings']);
    if (!Array.isArray(a.endpoints) || !Array.isArray(a.timeouts) || !Array.isArray(a.bindings)) invalid('通信资产清单格式错误。');
    const scoped = (value: unknown) => {
      const v = object(value, ['ref', 'environment', 'direction']);
      return { ref: immutableRef(v.ref), environment: ref(v.environment), direction: direction(v.direction) };
    };
    catalog.assets = {
      endpoints: a.endpoints.map((value) => {
        const v = object(value, ['ref', 'environment', 'direction', 'label', 'node_id', 'address', 'port', 'servername', 'candidate_port']);
        if (v.address !== undefined && (typeof v.address !== 'string' || !isIP(v.address))) invalid('端点地址必须是已登记IP。');
        if (v.port !== undefined && (typeof v.port !== 'number' || !Number.isInteger(v.port) || v.port < 1 || v.port > 65535)) invalid('端点端口错误。');
        return {
          ...scoped({ ref: v.ref, environment: v.environment, direction: v.direction }),
          ...(v.label === undefined ? {} : { label: string(v.label, 80) }),
          ...(v.node_id === undefined ? {} : { node_id: ref(v.node_id) }),
          ...(v.address === undefined ? {} : { address: v.address as string }),
          ...(v.port === undefined ? {} : { port: v.port as number }),
          ...(v.candidate_port === undefined ? {} : { candidate_port: integer(v.candidate_port) }),
          ...(v.servername === undefined ? {} : { servername: string(v.servername, 253) })
        };
      }),
      timeouts: a.timeouts.map(scoped),
      bindings: a.bindings.map((value) => {
        const v = object(value, ['environment', 'direction', 'node_id', 'role', 'certificate_ref', 'certificate', 'trust_ref', 'credential_ref']);
        const { environment, direction: d, ...binding } = v;
        const parsed = validateProfile({ environment, direction: d, profile_id: 'asset', label: 'asset', endpoint_refs: ['asset'], timeout_profile_ref: 'asset', bindings: [binding] }, nodes, false);
        return { ...parsed.bindings[0], environment: parsed.environment, direction: parsed.direction };
      })
    };
  }
  catalogAssets(catalog);
  return catalog;
}
function direction(value: unknown): Profile['direction'] {
  if (value !== 'business-to-client' && value !== 'client-to-business') invalid('通信方向错误。');
  return value;
}
export function validateProfile(item: unknown, nodes?: Catalog['nodes'], complete = true): Profile {
  const p = object(item, [
    'environment',
    'direction',
    'profile_id',
    'label',
    'endpoint_refs',
    'timeout_profile_ref',
    'bindings',
    'client_names',
    'endpoints',
    'api_authorization'
  ]);
  const environment = ref(p.environment);
  const d = direction(p.direction);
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
      (nodes !== undefined && !nodes.some((n) => n.node_id === node_id && n.environment === environment)) ||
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
  if (complete && (!bindings.some((b) => b.role === 'caller') || !bindings.some((b) => b.role === 'receiver')))
    invalid('配置需要调用节点和接收节点。');
  let endpoints: Profile['endpoints'];
  if (p.endpoints !== undefined) {
    if (!Array.isArray(p.endpoints)) invalid('端点配置格式错误。');
    endpoints = p.endpoints.map((input) => {
      const e = object(input, ['ref','node_id','address','port','servername','candidate_port','fingerprint','connect_timeout_ms','request_timeout_ms']);
      if (typeof e.address !== 'string' || !isIP(e.address)) invalid('端点必须为 IP 地址。');
      const port = integer(e.port); if (port > 65535) invalid('端点端口错误。');
      const candidate_port = e.candidate_port === undefined ? undefined : integer(e.candidate_port);
      if (candidate_port !== undefined && candidate_port > 65535) invalid('候选端口错误。');
      const fingerprint = e.fingerprint === undefined ? undefined : string(e.fingerprint);
      if (fingerprint && !/^[a-f0-9]{64}$/.test(fingerprint)) invalid('端点证书指纹错误。');
      return {ref:immutableRef(e.ref),node_id:ref(e.node_id),address:e.address,port,servername:string(e.servername,253),
        ...(candidate_port === undefined ? {} : {candidate_port}), ...(fingerprint ? {fingerprint} : {}),
        ...(e.connect_timeout_ms === undefined ? {} : {connect_timeout_ms:integer(e.connect_timeout_ms)}),
        ...(e.request_timeout_ms === undefined ? {} : {request_timeout_ms:integer(e.request_timeout_ms)})};
    });
  }
  let api_authorization: Profile['api_authorization'];
  if (p.api_authorization !== undefined) {
    const a = object(p.api_authorization, ['rules']);
    if (!Array.isArray(a.rules) || a.rules.length > 500) invalid('API 授权格式错误。');
    const seen = new Set<string>();
    const rules = a.rules.map((input): ServiceApiRule => {
      const r = object(input, ['id', 'methods', 'path', 'allowed']);
      const known = typeof r.id === 'string' ? serviceApiById.get(r.id) : undefined;
      // Rules always come from the catalog; a hand-written rule cannot widen or rename an API.
      if (!known || known.direction !== d || seen.has(known.id) || typeof r.allowed !== 'boolean' || r.path !== known.path ||
        JSON.stringify(r.methods) !== JSON.stringify(known.methods)) invalid('API 授权与目录不一致。');
      seen.add(known.id);
      return { id: known.id, methods: [...known.methods], path: known.path, allowed: r.allowed };
    });
    api_authorization = { rules };
  }
  let client_names: Record<string, string> | undefined;
  if (p.client_names !== undefined) {
    const names = object(p.client_names, bindings.map((b) => b.node_id));
    client_names = Object.fromEntries(Object.entries(names).map(([id, name]) => [id, string(name, 80)]));
  }
  return {
    environment,
    direction: d,
    profile_id: ref(p.profile_id),
    label: string(p.label, 80),
    endpoint_refs,
    timeout_profile_ref: immutableRef(p.timeout_profile_ref),
    ...(client_names ? { client_names } : {}),
    ...(endpoints ? { endpoints } : {}),
    ...(api_authorization ? { api_authorization } : {}),
    bindings: bindings.sort((a, b) => a.node_id.localeCompare(b.node_id))
  };
}

export function catalogAssets(catalog: Catalog): Required<Catalog>['assets'] {
  const assets: Required<Catalog>['assets'] = { endpoints: [], timeouts: [], bindings: [] };
  for (const p of catalog.profiles) {
    const scope = { environment: p.environment, direction: p.direction };
    assets.endpoints.push(...p.endpoint_refs.map((ref) => ({ ...scope, ref })));
    assets.timeouts.push({ ...scope, ref: p.timeout_profile_ref });
    assets.bindings.push(...p.bindings.map((b) => ({ ...b, ...scope })));
  }
  const distinct = <T>(items: T[]): T[] => [...new Map(items.map((a) => [canonical(a), a])).values()];
  assets.endpoints = [...new Map(
    [...assets.endpoints, ...(catalog.assets?.endpoints ?? [])].map((a) =>
      [canonical([a.environment, a.direction, a.ref]), a] as const)
  ).values()];
  assets.timeouts = distinct([...assets.timeouts, ...(catalog.assets?.timeouts ?? [])]);
  assets.bindings = distinct([...assets.bindings, ...(catalog.assets?.bindings ?? [])]);
  const materials = new Map<string, string>();
  for (const binding of assets.bindings) {
    const { certificate, ...identity } = binding;
    const key = canonical(identity), metadata = canonical(certificate ?? null);
    if (materials.has(key) && materials.get(key) !== metadata) invalid('同一不可变材料引用包含不一致的证书元数据。');
    materials.set(key, metadata);
  }
  return assets;
}
export function readiness(catalog: Catalog, p: Profile): string | null {
  const assets = catalogAssets(catalog);
  const scope = (a: { environment: string; direction: string }) => a.environment === p.environment && a.direction === p.direction;
  if (!p.endpoint_refs.every((ref) => p.endpoints?.some((e) => e.ref === ref) || assets.endpoints.some((a) => scope(a) && a.ref === ref))) return '端点尚未登记到当前环境与方向。';
  if (!assets.timeouts.some((a) => scope(a) && a.ref === p.timeout_profile_ref)) return '超时配置尚未登记。';
  for (const b of p.bindings) {
    if (!catalog.nodes.some((n) => n.node_id === b.node_id && n.environment === p.environment)) return '节点尚未完成身份信任登记。';
    const enrolled = assets.bindings.some((a) => {
      const { environment, direction, ...binding } = a;
      return scope(a) && canonical(binding) === canonical(b);
    });
    if (!enrolled) return '节点角色或安全材料尚未登记。';
  }
  return usable(p) ? null : '登记证书已撤销或不在有效期。';
}
