import { randomBytes, randomUUID, randomInt, createHash } from 'node:crypto';
import type { AdminSms } from '../ports/admin-sms.js';
import type { BootstrapService } from './bootstrap.js';
import type { Principal } from '../ports/bootstrap.js';
import type {
  AuthRepository,
  SessionRecord,
  AdminAuthStore,
  AdminUser,
} from '../ports/admin-auth.js';
import { ManagementFailure } from './errors.js';
import { listValues } from './list-filters.js';
import { listSort } from './list-sort.js';
import { adminSortFields, type AdminOrder } from '../ports/admin-auth.js';

function adminOrder(q: URLSearchParams): AdminOrder | undefined {
  const order = listSort(q.get('sort'), adminSortFields);
  const cursor = q.get('cursor');
  if (!order || !cursor) return order;
  try {
    const tuple = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    if (!Array.isArray(tuple) || tuple.length !== 3) throw Error();
    const [sort, value, id] = tuple;
    if (sort !== q.get('sort') || typeof id !== 'string' || !id || id.includes('\0') ||
        (value !== null && (typeof value !== 'string' || value.includes('\0'))))
      throw Error();
    return { ...order, after: { value, id } };
  } catch {
    throw new ManagementFailure('invalid', '分页游标与当前排序不匹配。');
  }
}
interface Passwords {
  hash(value: string): Promise<string>;
  verify(value: string, encoded?: string): Promise<boolean>;
}
const sessionListLimit = 100;
const digest = (v: string) => createHash('sha256').update(v).digest('hex');
const invalid = () => new ManagementFailure('unauthorized', '登录凭据无效。');
const denied = () => new ManagementFailure('forbidden', '没有权限执行此操作。');
const uuid = (s: unknown) =>
  typeof s === 'string' &&
  /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(s);
const principal = (p: Principal) => ({
  id: p.id,
  name: p.name,
  role: p.role,
  tenant_id: p.role === 'dealer' ? p.id : null,
});
const username = (v: unknown) => {
  const name = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!/^[a-z0-9._-]{3,64}$/.test(name))
    throw new ManagementFailure(
      'invalid',
      '用户名须为 3–64 位字母、数字、点、下划线或短横线。',
    );
  return name;
};
const displayName = (value: unknown) => {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || [...name].length > 80)
    throw new ManagementFailure('invalid', '显示名称需要 1–80 个字。');
  return name;
};
const profileEmail = (value: unknown) => {
  if (typeof value !== 'string') throw new ManagementFailure('invalid', '请输入有效的电子邮箱。');
  const email = value.trim();
  if (email && (email.length > 254 || !/^[^\s@\x00-\x1f]+@[^\s@\x00-\x1f]+\.[^\s@\x00-\x1f]+$/u.test(email)))
    throw new ManagementFailure('invalid', '请输入有效的电子邮箱。');
  return email || null;
};
const normalizedPhone = (value: unknown) => {
  const match = typeof value === 'string' && /^(?:\+86)?(1[3-9]\d{9})$/.exec(value.trim());
  return match ? '+86' + match[1] : undefined;
};
const maskedPhone = (phone: string) => '+86 ' + phone.slice(3, 6) + '****' + phone.slice(-4);
const profilePhone = (value: unknown) => {
  if (value === null || (typeof value === 'string' && !value.trim())) return null;
  const phone = normalizedPhone(value);
  if (!phone) throw new ManagementFailure('invalid', '请填写有效的中国大陆手机号。');
  return phone;
};
const profileAvatar = (value: unknown) => {
  if (value === '') return null;
  const prefix = 'data:image/webp;base64,';
  const error = () => new ManagementFailure('invalid', '请选择有效的 WebP 头像（最多 256 KiB）。');
  if (typeof value !== 'string' || !value.startsWith(prefix)) throw error();
  const encoded = value.slice(prefix.length);
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length < 20 || bytes.length > 256 * 1024 || bytes.toString('base64') !== encoded ||
      bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.readUInt32LE(4) !== bytes.length - 8 ||
      bytes.toString('latin1', 8, 12) !== 'WEBP' || !['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('latin1', 12, 16)))
    throw error();
  return value;
};
const password = (v: unknown, min: number) => {
  if (typeof v !== 'string' || v.length < min || Buffer.byteLength(v) > 256)
    throw new ManagementFailure(
      'invalid',
      '密码长度不符合要求（设置时至少 12 个字符，最多 256 字节）。',
    );
  return v;
};
const smsUnavailable = () => new ManagementFailure('unavailable', '短信验证码服务暂不可用。');
const validCode = (value: unknown): value is string => typeof value === 'string' && /^\d{6}$/.test(value);
const dto = (u: AdminUser) => u;
export class AdminAuthService {
  private readonly rootDigest: string;
  constructor(
    private readonly repo: AuthRepository,
    private readonly legacy: Pick<BootstrapService, 'authenticate'>,
    private readonly passwords: Passwords,
    root: string,
    private readonly sms?: AdminSms,
  ) {
    this.rootDigest = digest(root);
  }
  async requireSession(auth: string, store: AdminAuthStore = this.repo) {
    if (!/^Bearer ams-[\w-]{43}$/.test(auth)) throw invalid();
    const s = await store.session(digest(auth.slice(7)), this.rootDigest);
    if (!s) throw invalid();
    return s;
  }
  async throttle(scope: string, key: string, max: number) {
    if (!(await this.repo.limit(scope + ':' + digest(key), max)))
      throw new ManagementFailure('busy', '请求过多，请稍后重试。');
  }
  async login(
    method: 'token' | 'password',
    b: Record<string, unknown>,
    ip: string,
  ) {
    await this.throttle('login-ip', ip, 30);
    try {
      return await this.exchange(method, b);
    } catch (error) {
      if (error instanceof ManagementFailure && error.kind === 'unauthorized') {
        await this.repo.audit(
          'anonymous',
          'admin_login_' + method + '_denied',
          'login',
        );
        throw invalid();
      }
      throw error;
    }
  }
  private async exchange(
    method: 'token' | 'password',
    b: Record<string, unknown>,
  ) {
    let id: string,
      source: string | null = null,
      credential: { account_id: string; password_hash: string } | undefined,
      name: string | null = null, phone: string | undefined, lookup: string | undefined;
    if (method === 'token') {
      if (
        typeof b.token !== 'string' ||
        b.token.startsWith('ams-') ||
        !b.token ||
        b.token.length > 4096
      )
        throw invalid();
      id = (await this.legacy.authenticate('Bearer ' + b.token)).id;
      source = digest(b.token);
    } else {
      if ('phone' in b) {
        phone = normalizedPhone(b.phone);
        if (!phone || 'username' in b) throw invalid();
      } else {
        name = typeof b.username === 'string' ? b.username.trim().toLowerCase() : '';
        if (!/^[a-z0-9._-]{3,64}$/.test(name)) throw invalid();
        phone = normalizedPhone(name);
      }
      lookup = phone && this.sms?.phoneHash(phone);
      const value = password(b.password, 1);
      await this.throttle('login-user', phone ?? name!, 10);
      credential = await this.repo.password(name, phone, lookup);
      if (
        !(await this.passwords.verify(value, credential?.password_hash)) ||
        !credential
      )
        throw invalid();
      id = credential.account_id;
    }
    return this.repo.transaction(async (tx) => {
      const actor = await tx.user(id, true);
      if (!actor || actor.disabled) throw invalid();
      if (method === 'password') {
        const live = await tx.password(name, phone, lookup);
        if (live?.account_id !== id || live.password_hash !== credential?.password_hash) throw invalid();
      }
      return this.issue(tx, actor, method, source);
    });
  }
  private async issue(tx: AdminAuthStore, actor: AdminUser, method: string, source: string | null) {
    const token = 'ams-' + randomBytes(32).toString('base64url');
    const expiry = await tx.issueSession(randomUUID(), digest(token), actor.id, method, source, source === this.rootDigest);
    await tx.audit(actor.id, 'admin_login_' + method, actor.id);
    return { session_token: token, expires_at: expiry, principal: principal(actor), login_method: method };
  }
  config() {
    return { methods: { token: true, password: true, sms: !!this.sms },
      supported_regions: this.sms ? ['+86'] : [], code_length: 6 };
  }
  private async bindingTarget(tx: AdminAuthStore, auth: string, id: string, revision: unknown) {
    const session = await this.requireSession(auth, tx);
    this.allow(session, id);
    const user = await tx.user(id, true);
    const actor = await this.requireSession(auth, tx);
    this.recent(actor);
    if (!user || user.disabled || (user.role === 'superadmin' && user.id !== actor.id)) throw denied();
    if (revision !== user.revision) throw new ManagementFailure('conflict', '资料已更新，请刷新后确认。');
    return { actor, user };
  }
  async sendSms(b: Record<string, unknown>, ip: string, binding?: {auth: string; id: string}) {
    if (binding) await this.detail(binding.auth, binding.id);
    const sms = this.sms;
    if (!sms) throw smsUnavailable();
    const phone = normalizedPhone(b.phone);
    if (!phone || !uuid(b.request_id))
      throw new ManagementFailure('invalid', '请填写中国大陆手机号及有效请求 ID。');
    const purpose = b.purpose;
    if (binding ? purpose !== 'bind-old' && purpose !== 'bind-new' : purpose !== 'login')
      throw new ManagementFailure('invalid', '验证码用途无效。');
    const phoneMasked = maskedPhone(phone);
    const id = randomUUID(), code = randomInt(1000000).toString().padStart(6, '0');
    const reserved = await this.repo.transaction(async tx => {
      const bound = binding ? await this.bindingTarget(tx, binding.auth, binding.id, b.revision) : undefined;
      const lookup = sms.phoneHash(phone);
      let owner = await tx.phoneOwner(lookup);
      if (!bound && owner) {
        const user = await tx.user(owner, true);
        if (!user || user.disabled || await tx.phoneOwner(lookup) !== user.id) owner = undefined;
      }
      if (bound && purpose === 'bind-old' && owner !== bound.user.id) throw new ManagementFailure('invalid', '原手机号与当前绑定不符。');
      if (bound && purpose === 'bind-new' && owner) throw new ManagementFailure('conflict', '该手机号已绑定管理员。');
      const target = bound?.user.id ?? owner ?? null;
      const challenge = await tx.reserveSms({ id, requestId: b.request_id as string, phoneLookup: lookup,
        phoneMasked, codeHash: sms.codeHash(id, code), purpose: purpose as string, actor: bound?.actor.id ?? null,
        sessionId: bound?.actor.session_id ?? null, target, revision: bound?.user.revision ?? null,
        ipBucket: digest(ip), budget: sms.budget });
      return { challenge, send: !!target };
    });
    const { challenge } = reserved;
    let state = challenge.state;
    if (challenge.fresh) {
      const delivery = reserved.send ? await sms.send(phone, code, id) : 'suppressed';
      state = delivery === 'rejected' ? 'failed' : delivery;
      await this.repo.finishSms(id, state);
    }
    return { challenge_id: challenge.id, retry_after: challenge.retry_after, expires_at: challenge.expires_at,
      ...(binding ? { delivery: state } : {}) };
  }
  async smsLogin(b: Record<string, unknown>, ip: string) {
    const sms = this.sms;
    if (!sms) throw smsUnavailable();
    await this.throttle('login-ip', ip, 30);
    if (!uuid(b.challenge_id) || !validCode(b.code)) throw invalid();
    const id = b.challenge_id as string, hash = sms.codeHash(id, b.code);
    const result = await this.repo.transaction(async tx => {
      const challenge = await tx.smsChallenge(id);
      if (challenge?.purpose !== 'login' || !challenge.account_id) return;
      const actor = await tx.user(challenge.account_id, true);
      if (!actor || actor.disabled || await tx.phoneOwner(challenge.phone_lookup) !== actor.id) return;
      if (await tx.consumeSms(id, hash)) return this.issue(tx, actor, 'sms', null);
    });
    if (!result) {
      await this.repo.audit('anonymous', 'admin_login_sms_denied', 'login');
      throw invalid();
    }
    return result;
  }
  async confirmPhone(auth: string, target: string, b: Record<string, unknown>) {
    await this.detail(auth, target);
    const sms = this.sms;
    if (!sms) throw smsUnavailable();
    const result = await this.repo.transaction(async tx => {
      const {actor,user} = await this.bindingTarget(tx, auth, target, b.revision);
      const proof = async (id: unknown, code: unknown, purpose: string) => {
        if (!uuid(id) || !validCode(code)) return;
        const challenge = await tx.smsChallenge(id as string);
        if (!challenge || challenge.purpose !== purpose || challenge.actor_id !== actor.id ||
          challenge.account_id !== target || challenge.session_id !== actor.session_id || challenge.revision !== user.revision) return;
        if (purpose === 'bind-old' && await tx.phoneOwner(challenge.phone_lookup) !== target) return;
        return { challenge, id: challenge.id, codeHash: sms.codeHash(challenge.id, code) };
      };
      const next = await proof(b.challenge_id, b.code, 'bind-new');
      if (!next) return;
      const phone = normalizedPhone(b.phone);
      if ('phone' in b && (!phone || sms.phoneHash(phone) !== next.challenge.phone_lookup)) return;
      if (user.phone_verified) {
        const old = await proof(b.old_challenge_id, b.old_code, 'bind-old');
        if (!old || !await tx.consumeSmsPair(old, next)) return;
      } else if (!await tx.consumeSms(next.id, next.codeHash)) return;
      await tx.bindPhone(target, phone ?? null, next.challenge.phone_lookup, next.challenge.phone_masked, next.id);
      await tx.revoke(target);
      await tx.audit(actor.id, 'admin_bind_phone', target);
      return dto((await tx.user(target))!);
    });
    if (!result) throw new ManagementFailure('invalid', '验证码无效或已过期。');
    return result;
  }
  async phoneStatus(auth: string, target: string, id: string) {
    const session = await this.requireSession(auth);
    this.allow(session, target);
    if (!uuid(id)) throw new ManagementFailure('invalid', '验证码请求 ID 无效。');
    const status = await this.repo.smsBindingStatus(id, session.id, target);
    if (!status) throw new ManagementFailure('not_found', '未找到这次绑定请求。');
    return status;
  }
  private async ownProfile(id: string, store: AdminAuthStore = this.repo, lock = false) {
    const profile = await store.profile(id, lock);
    if (!profile) throw invalid();
    return profile;
  }
  async profile(auth: string) {
    return this.ownProfile((await this.requireSession(auth)).id);
  }
  async updateProfile(auth: string, b: Record<string, unknown>, ip: string) {
    const passwordChange = 'new_password' in b;
    const allowed = ['revision', 'name', 'username', 'email', 'phone', 'avatar'];
    if (passwordChange) allowed.push('new_password', 'current_password', 'current_token');
    if (Object.keys(b).some(k => !allowed.includes(k)))
      throw new ManagementFailure('invalid', '不支持的个人资料字段。');
    let newHash: string | undefined;
    if (passwordChange) {
      const session = await this.requireSession(auth);
      const value = password(b.new_password, 12);
      if (('current_token' in b) === ('current_password' in b))
        throw new ManagementFailure('invalid', '请提供当前密码或本账号的管理 Token。');
      try {
        await this.checkCredential(session.id, { token: b.current_token, password: b.current_password }, ip);
      } catch (error) {
        if (error instanceof ManagementFailure && error.kind === 'unauthorized')
          throw new ManagementFailure('forbidden', '当前密码或管理 Token 不正确。');
        throw error;
      }
      newHash = await this.passwords.hash(value);
    }
    return this.repo.transaction(async tx => {
      const session = await this.requireSession(auth, tx);
      const current = await this.ownProfile(session.id, tx, true);
      const actor = await this.requireSession(auth, tx);
      if (current.revision !== b.revision) throw new ManagementFailure('conflict', '资料已更新，请刷新后确认。');
      const name = 'name' in b ? displayName(b.name) : current.name;
      const next = {
        username: 'username' in b ? username(b.username) : current.username,
        email: 'email' in b ? profileEmail(b.email) : current.email,
        avatar: 'avatar' in b ? profileAvatar(b.avatar) : current.avatar,
      };
      const phone = 'phone' in b ? profilePhone(b.phone) : current.phone;
      const phoneChanged = 'phone' in b && (phone !== current.phone || (!phone && !!current.phone_masked));
      if (!passwordChange && (phoneChanged || next.username !== current.username)) this.recent(actor);
      if (phoneChanged && !passwordChange && !actor.credential_verified)
        throw new ManagementFailure('forbidden', '请使用密码或管理 Token 重新认证后修改手机号。');
      if (next.username !== current.username && actor.id === 'root' && !current.username && !passwordChange)
        throw new ManagementFailure('forbidden', '首次设置用户名时请同时设置登录密码。');
      if (passwordChange && !next.username && !phone)
        throw new ManagementFailure('invalid', '请填写用于密码登录的用户名或手机号。');
      if (!passwordChange && !phoneChanged && name === current.name && next.username === current.username && next.email === current.email && next.avatar === current.avatar)
        return current;
      await tx.saveProfile(actor.id, next, name === current.name ? undefined : name, newHash);
      if (phoneChanged) {
        const lookup = phone && this.sms?.phoneHash(phone) || null;
        await tx.setPhone(actor.id, phone, lookup, phone && maskedPhone(phone), !!this.sms);
        await tx.revokeAfterPhoneChange(actor.id, actor.session_id);
      }
      if (passwordChange) {
        await tx.revoke(actor.id);
        await tx.audit(actor.id, 'admin_password_set', actor.id);
      }
      await tx.audit(actor.id, 'admin_update_profile', actor.id);
      const profile = await this.ownProfile(actor.id, tx);
      return passwordChange ? { ...profile, requires_login: true } : profile;
    });
  }
  async me(auth: string) {
    const s = await this.requireSession(auth);
    return {
      principal: principal(s),
      profile: await this.ownProfile(s.id),
      session_id: s.session_id,
      expires_at: s.expires_at,
      login_method: s.login_method,
    };
  }
  async logout(auth: string) {
    if (auth.startsWith('Bearer ams-'))
      await this.repo.logout(digest(auth.slice(7)));
    return { ok: true };
  }
  private allow(actor: SessionRecord, id: string) {
    if (actor.id !== id && actor.role !== 'superadmin') throw denied();
  }
  private recent(s: SessionRecord) {
    if (new Date(s.verified_at).getTime() < Date.now() - 5 * 60_000)
      throw new ManagementFailure('forbidden', '请重新认证后再操作。', 'reauth_required');
  }
  private async checkCredential(owner: string, b: Record<string, unknown>, ip: string) {
    await this.throttle('reauth', owner, 10);
    await this.throttle('reauth-ip', ip, 30);
    if (b.token !== undefined) {
      if (typeof b.token !== 'string' || !b.token || b.token.startsWith('ams-') || b.token.length > 4096 ||
        (await this.legacy.authenticate('Bearer ' + b.token)).id !== owner)
        throw invalid();
    } else {
      const hash = await this.repo.passwordHash(owner);
      if (
        !(await this.passwords.verify(
          password(b.password, 1),
          hash,
        ))
      )
        throw invalid();
    }
  }
  async reauth(auth: string, b: Record<string, unknown>, ip: string) {
    const s = await this.requireSession(auth);
    await this.checkCredential(s.id, b, ip);
    await this.repo.verifySession(s.session_id);
    return { ok: true };
  }
  async list(auth: string, q: URLSearchParams) {
    const s = await this.requireSession(auth);
    const limit = Number(q.get('limit') ?? 30),
      status = q.get('status') ?? '';
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100 ||
      !['', 'enabled', 'disabled'].includes(status)
    )
      throw new ManagementFailure('invalid', '分页或状态无效。');
    const page = q.has('page') ? Number(q.get('page')) : undefined;
    const offset = page === undefined ? undefined : (page - 1) * limit;
    if (page !== undefined && (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(offset) || q.get('cursor')))
      throw new ManagementFailure('invalid', '页码无效或与游标冲突。');
    const statuses = listValues(q.get('statuses'), ['enabled','disabled']);
    const roles = listValues(q.get('roles'), ['superadmin','dealer']);
    const methods = listValues(q.get('methods'), ['password','token','sms','none']);
    const scope = statuses.length || roles.length || methods.length ? JSON.stringify([statuses,roles,methods]) : '';
    const paging = new URLSearchParams(q);
    const cursor = q.get('cursor');
    if (cursor && (scope || cursor.startsWith('filters.'))) {
      try {
        if (!cursor.startsWith('filters.')) throw Error();
        const [savedScope, inner] = JSON.parse(Buffer.from(cursor.slice(8),'base64url').toString());
        if (savedScope !== scope || typeof inner !== 'string' || !inner) throw Error();
        paging.set('cursor', inner);
      } catch { throw new ManagementFailure('invalid', '分页游标与当前筛选不匹配。'); }
    }
    const order = adminOrder(paging);
    const { rows, total } = await this.repo.list(
      q.get('q') ?? '',
      statuses.length ? statuses.length === 1 ? statuses[0]! : '' : status,
      paging.get('cursor') ?? '',
      limit + 1,
      s,
      q.get('reviewer_tenant') ?? undefined,
      order,
      {roles, methods},
      offset,
    );
    const last = rows[limit - 1];
    const next = rows.length > limit && last ? (order
      ? Buffer.from(JSON.stringify([q.get('sort'), last.sort_value, last.id])).toString('base64url')
      : last.id) : null;
    return {
      total,
      can_create: s.role === 'superadmin',
      items: rows.slice(0, limit).map(({sort_value, ...user}) => dto(user)),
      next_cursor: next && scope ? 'filters.' + Buffer.from(JSON.stringify([scope,next])).toString('base64url') : next,
    };
  }
  async create(auth: string, b: Record<string, unknown>) {
    const authorize = async (store: AdminAuthStore) => {
      const actor = await this.requireSession(auth, store);
      if (actor.role !== 'superadmin') throw denied();
      this.recent(actor);
      return actor;
    };
    const actor = await authorize(this.repo);
    if (Object.keys(b).some(key => !['name', 'username', 'password', 'request_id'].includes(key)))
      throw new ManagementFailure('invalid', '不支持的管理员创建字段。');
    const display = displayName(b.name);
    if (!uuid(b.request_id))
      throw new ManagementFailure('invalid', '需要有效请求 ID。');
    const login = username(b.username);
    const id = 'dealer_' + String(b.request_id).replaceAll('-', '').toLowerCase();
    const hash = await this.passwords.hash(password(b.password, 12));
    return this.repo.transaction(async tx => {
      await tx.user(actor.id, true);
      await authorize(tx);
      await tx.createDealer(id, display);
      await tx.rename(id, login);
      await tx.setPassword(id, hash);
      await tx.audit(actor.id, 'admin_create_password_account', id);
      return dto((await tx.user(id))!);
    });
  }
  async detail(auth: string, id: string) {
    return dto(await this.target(await this.requireSession(auth), id));
  }
  private async target(s: SessionRecord, id: string) {
    this.allow(s, id);
    const u = await this.repo.user(id);
    if (!u) throw new ManagementFailure('not_found', '管理员账号不存在。');
    if (u.role === 'superadmin' && u.id !== s.id) throw denied();
    return u;
  }
  async sessions(auth: string, id?: string) {
    const s = await this.requireSession(auth);
    if (id && id !== s.id) await this.target(s, id);
    // 只返回最近 100 个会话；多取 1 个判断是否被截断（PG14）。
    const rows = await this.repo.sessions(id ?? s.id, sessionListLimit + 1);
    return { items: rows.slice(0, sessionListLimit), has_more: rows.length > sessionListLimit };
  }
  async update(
    auth: string,
    id: string,
    action: 'rename' | 'setup' | 'revoke',
    b: Record<string, unknown>,
  ) {
    return this.repo.transaction(async (tx) => {
      const actor = await this.requireSession(auth, tx);
      this.allow(actor, id);
      this.recent(actor);
      const u = await tx.user(id, true);
      if (!u) throw new ManagementFailure('not_found', '管理员账号不存在。');
      await this.requireSession(auth, tx);
      if (u.role === 'superadmin' && u.id !== actor.id) throw denied();
      if (action === 'revoke') {
        await tx.revoke(id);
        await tx.audit(actor.id, 'admin_revoke_sessions', id);
        return { ok: true };
      }
      if (u.revision !== b.revision)
        throw new ManagementFailure('conflict', '资料已更新，请刷新后确认。');
      if (action === 'rename') {
        if (id === 'root' && !u.username)
          throw new ManagementFailure(
            'forbidden',
            '首次绑定 root 用户名请使用受控初始化命令。',
          );
        await tx.rename(id, username(b.username));
        await tx.audit(actor.id, 'admin_set_username', id);
        return dto((await tx.user(id))!);
      }
      if (u.disabled || !u.username || !uuid(b.request_id))
        throw new ManagementFailure(
          'invalid',
          '需要可用账号、用户名及有效请求 ID。',
        );
      const token = 'aps-' + randomBytes(32).toString('base64url');
      const expiry = await tx.createSetup(
        id,
        actor.id,
        b.request_id as string,
        digest(token),
      );
      await tx.audit(
        actor.id,
        'admin_issue_password_setup',
        id + ' ' + b.request_id,
      );
      return { setup_token: token, expires_at: expiry };
    });
  }
  async setupStatus(auth: string, id: string, request: string) {
    const s = await this.requireSession(auth);
    if (id !== s.id) await this.target(s, id);
    if (!uuid(request))
      throw new ManagementFailure('invalid', '请求 ID 无效。');
    const result = await this.repo.setupStatus(id, request);
    if (!result) throw new ManagementFailure('not_found', '未找到签发记录。');
    return result;
  }
  async initializeRoot(name: string) {
    return this.repo.transaction(async (tx) => {
      const root = await tx.user('root', true);
      if (!root || root.role !== 'superadmin' || root.disabled || root.username)
        throw new ManagementFailure('conflict', 'root 不可初始化。');
      await tx.rename('root', username(name));
      await tx.audit('root', 'admin_initialize_root', 'root');
    });
  }
  async setup(b: Record<string, unknown>, ip: string) {
    await this.throttle('setup-ip', ip, 20);
    if (
      typeof b.setup_token !== 'string' ||
      !/^aps-[\w-]{43}$/.test(b.setup_token)
    )
      throw invalid();
    const key = digest(b.setup_token);
    const id = await this.repo.setupOwner(key);
    if (!id) throw invalid();
    const hash = await this.passwords.hash(password(b.password, 12));
    return this.repo.transaction(async (tx) => {
      const u = await tx.user(id, true);
      if (!u || u.disabled || !u.username || !(await tx.consumeSetup(key)))
        throw invalid();
      await tx.setPassword(id, hash);
      await tx.revoke(id);
      await tx.audit(id, 'admin_password_set', id);
      return { ok: true };
    });
  }
  async revoke(auth: string, id: string) {
    if (!uuid(id)) throw new ManagementFailure('invalid', '会话 ID 无效。');
    const s = await this.requireSession(auth);
    this.recent(s);
    await this.repo.transaction(async (tx) => {
      await tx.revoke(s.id, id);
      await tx.audit(s.id, 'admin_revoke_session', id);
    });
    return { ok: true };
  }
}
