import type { Principal } from '../ports/bootstrap.js';
import type { Pool, PoolClient } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { insertDealer } from './accounts-repository.js';
import { sql } from 'drizzle-orm';
import type {
  AdminAuthStore,
  AdminOrder,
  AdminUser,
  AdminProfile,
  ProfileValues,
  AuthRepository,
  SessionRecord,
  SessionSummary,
  SmsDelivery,
  SmsProof,
  SmsReservationInput,
  SmsChallenge,
  SmsReservation,
} from '../ports/admin-auth.js';
import { ManagementFailure } from '../business/errors.js';
const fields =
  sql.raw(`a.id,a.name,a.role,(a.disabled<>0) AS disabled,p.username,p.phone_masked,(p.phone_verified_at IS NOT NULL) AS phone_verified,coalesce(p.revision,0) AS revision,
 (p.password_hash IS NOT NULL) AS password_enabled,p.last_login_at,
 (a.id='root' OR EXISTS(SELECT 1 FROM platform.access_keys k WHERE k.account_id=a.id AND k.revoked=0 AND k.expires_at>extract(epoch from now()))) AS token_enabled`);
const tables = sql.raw(
  'platform.accounts a LEFT JOIN platform.admin_login_profiles p ON p.account_id=a.id',
);
class PgAuthStore implements AdminAuthStore {
  protected readonly db;
  constructor(client: Pool | PoolClient) {
    this.db = drizzle({ client });
  }
  async list(
    q: string,
    status: string,
    cursor: string,
    limit: number,
    actor: Principal,
    reviewerTenant?: string,
    order?: AdminOrder,
    filters?: { roles: string[]; methods: string[] },
    offset?: number,
  ) {
    const tokenEnabled = sql`(a.id='root' OR EXISTS(SELECT 1 FROM platform.access_keys k WHERE k.account_id=a.id AND k.revoked=0 AND k.expires_at>extract(epoch from now())))`;
    const loginMethods = { password: sql`p.password_hash IS NOT NULL`, token: tokenEnabled, sms: sql`p.phone_verified_at IS NOT NULL`,
      none: sql`p.password_hash IS NULL AND p.phone_verified_at IS NULL AND NOT ${tokenEnabled}` };
    const methodConditions = filters?.methods.map(method => loginMethods[method as keyof typeof loginMethods]);
    const match = reviewerTenant === undefined
      ? sql`strpos(lower(concat_ws(' ',a.id,a.name,p.username)),lower(${q}))>0`
      : sql`(${reviewerTenant}='' OR a.role='superadmin' OR a.id=${reviewerTenant})
          AND a.disabled=0
          AND (starts_with(lower(a.id),lower(${q})) OR starts_with(lower(p.username),lower(${q}))
               OR strpos(lower(a.name),lower(${q}))>0)`;
    const field = order?.field ?? 'id';
    const key = {
      id: sql`a.id`, name: sql`a.name`, role: sql`a.role`, username: sql`p.username`,
      disabled: sql`(a.disabled<>0)::text`,
      last_login_at: sql`to_char(p.last_login_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US')`,
    }[field];
    const direction = order?.direction === 'desc' ? sql`DESC` : sql`ASC`;
    const comparison = order?.direction === 'desc' ? sql`<` : sql`>`;
    const after = order?.after;
    const condition = offset !== undefined ? sql`true` : !order ? sql`id > ${cursor}` : !after ? sql`true` : after.value === null
      ? sql`sort_value IS NULL AND id > ${after.id}`
      : sql`(sort_value ${comparison} ${after.value} OR sort_value IS NULL OR (sort_value = ${after.value} AND id > ${after.id}))`;
    const result = await this.db.execute(sql`
      WITH matching AS (
        SELECT a.id,${key} AS sort_value FROM ${tables} WHERE a.role IN ('superadmin','dealer')
        AND (a.id=${actor.id} OR (${actor.role}='superadmin' AND a.role='dealer'))
        AND (${status}='' OR (a.disabled<>0)=(${status}='disabled'))
        AND ${filters?.roles.length ? sql`a.role = ANY(string_to_array(${filters.roles.join(',')}, ','))` : sql`true`}
        AND ${methodConditions?.length ? sql`(${sql.join(methodConditions,sql` OR `)})` : sql`true`}
        AND (${match})
      ), page_ids AS (
        SELECT * FROM matching WHERE ${condition}
        ORDER BY sort_value ${direction} NULLS LAST,id LIMIT ${limit} ${offset === undefined ? sql`` : sql`OFFSET ${offset}`}
      ), page AS (
        SELECT ${fields}, page_ids.sort_value FROM ${tables} JOIN page_ids ON page_ids.id=a.id
      )
      SELECT n.total,page.* FROM (SELECT count(*) AS total FROM matching) n
      LEFT JOIN page ON true ORDER BY page.sort_value ${direction} NULLS LAST,page.id`);
    return {
      total: Number(result.rows[0]!.total),
      rows: result.rows.filter(row => row.id !== null).map(({ total, ...row }) => row) as unknown as (AdminUser & {sort_value:string|null})[],
    };
  }
  async user(id: string, lock = false) {
    if (lock)
      await this.db.execute(
        sql`SELECT id FROM platform.accounts WHERE id=${id} FOR UPDATE`,
      );
    const r = await this.db.execute(
      sql`SELECT ${fields} FROM ${tables} WHERE a.id=${id} AND a.role IN ('dealer','superadmin')`,
    );
    return r.rows[0] as unknown as AdminUser | undefined;
  }
  async profile(id: string, lock = false) {
    if (lock) await this.db.execute(sql`SELECT id FROM platform.accounts WHERE id=${id} FOR UPDATE`);
    const r = await this.db.execute(sql`
      SELECT a.id,a.name,a.role,p.username,p.email,p.phone,p.avatar,p.phone_masked,
        (p.phone_verified_at IS NOT NULL) AS phone_verified,(p.password_hash IS NOT NULL) AS password_enabled,
        p.last_login_at,coalesce(p.revision,0) AS revision
      FROM ${tables} WHERE a.id=${id} AND a.disabled=0 AND a.role IN ('dealer','superadmin')`);
    return r.rows[0] as unknown as AdminProfile | undefined;
  }
  async saveProfile(id: string, { username, email, avatar }: ProfileValues, changedName?: string, passwordHash?: string) {
    if (changedName !== undefined)
      await this.db.execute(sql`UPDATE platform.accounts SET name=${changedName} WHERE id=${id}`);
    try {
      await this.db.execute(sql`
        INSERT INTO platform.admin_login_profiles(account_id,username,email,avatar,password_hash,revision)
        VALUES(${id},${username},${email},${avatar},${passwordHash ?? null},1)
        ON CONFLICT(account_id) DO UPDATE SET username=excluded.username,email=excluded.email,
          avatar=excluded.avatar,password_hash=coalesce(excluded.password_hash,platform.admin_login_profiles.password_hash),
          revision=platform.admin_login_profiles.revision+1`);
    } catch (error) {
      if (pgCode(error) === '23505') throw new ManagementFailure('conflict', '用户名已被使用。');
      throw error;
    }
    if (passwordHash) await this.db.execute(sql`UPDATE platform.admin_password_setup SET consumed_at=now()
      WHERE account_id=${id} AND consumed_at IS NULL`);
  }
  async passwordHash(owner: string) {
    const result = await this.db.execute(sql`SELECT password_hash FROM platform.admin_login_profiles WHERE account_id=${owner}`);
    return result.rows[0]?.password_hash as string | undefined;
  }
  async password(username: string | null, phone?: string, lookup?: string) {
    // A pre-existing numeric username keeps its identity even if its owner cannot log in.
    const result = await this.db.execute(sql`
      SELECT account_id,password_hash FROM (
        SELECT p.account_id,p.password_hash,a.disabled,a.role FROM ${tables}
        WHERE p.username=${username} OR p.phone=${phone ?? null} OR p.phone_lookup=${lookup ?? null}
        ORDER BY (p.username IS NOT DISTINCT FROM ${username}::text AND ${username}::text IS NOT NULL) DESC
        LIMIT 1
      ) candidate WHERE disabled=0 AND role IN ('dealer','superadmin') AND password_hash IS NOT NULL`);
    return result.rows[0] as { account_id: string; password_hash: string } | undefined;
  }
  async setPhone(owner: string, phone: string | null, lookup: string | null, masked: string | null, canCheckLegacy: boolean) {
    if (masked) {
      // A historical binding may contain only the old SMS HMAC. When its key or
      // plaintext isn't available, don't allow an ambiguous mask to change owners.
      await this.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('admin-phone:' || ${masked}::text))`);
      const conflict = await this.db.execute(sql`
        SELECT 1 FROM platform.admin_login_profiles WHERE account_id<>${owner} AND phone_masked=${masked}
          AND ((phone IS NULL AND NOT ${canCheckLegacy}) OR
               (${phone}::text IS NULL AND phone_lookup IS NULL AND phone IS NOT NULL)) LIMIT 1`);
      if (conflict.rows.length) throw new ManagementFailure('conflict', '手机号与已有绑定冲突。');
    }
    try {
      await this.db.execute(sql`
        UPDATE platform.admin_login_profiles SET phone=${phone},phone_masked=${masked},
          phone_lookup=${lookup},phone_verified_at=CASE WHEN phone_lookup=${lookup} THEN phone_verified_at END
        WHERE account_id=${owner}`);
    } catch (error) {
      if (pgCode(error) === '23505') throw new ManagementFailure('conflict', '该手机号已绑定其他管理员。');
      throw error;
    }
  }
  async revokeAfterPhoneChange(owner: string, currentSession: string) {
    await this.db.execute(sql`UPDATE platform.admin_sessions SET revoked_at=now()
      WHERE account_id=${owner} AND id<>${currentSession} AND revoked_at IS NULL`);
    await this.db.execute(sql`UPDATE platform.admin_sms_challenges SET consumed_at=now()
      WHERE account_id=${owner} AND consumed_at IS NULL`);
  }
  async phoneOwner(lookup: string) {
    const result = await this.db.execute(sql`
      SELECT p.account_id FROM platform.admin_login_profiles p
      JOIN platform.accounts a ON a.id=p.account_id
      WHERE p.phone_lookup=${lookup} AND p.phone_verified_at IS NOT NULL
        AND a.disabled=0 AND a.role IN ('dealer','superadmin')`);
    return result.rows[0]?.account_id as string | undefined;
  }
  async reserveSms(input: SmsReservationInput): Promise<SmsReservation> {
    // Called in a transaction. Serialize the hourly budget check with reservation insertion.
    await this.db.execute(sql`SELECT pg_advisory_xact_lock(hashtext('platform.admin_sms_reservation'))`);
    const prior = await this.db.execute(sql`
      SELECT id,expires_at,state,phone_lookup,purpose,actor_id,account_id,session_id,revision,
        greatest(0,ceil(extract(epoch FROM created_at+interval '60 seconds'-clock_timestamp())))::integer AS retry_after
      FROM platform.admin_sms_challenges WHERE request_id=${input.requestId}`);
    const row = prior.rows[0];
    if (row) {
      if (row.phone_lookup !== input.phoneLookup || row.purpose !== input.purpose ||
          row.actor_id !== input.actor || row.session_id !== input.sessionId ||
          (input.purpose !== 'login' && (row.account_id !== input.target || row.revision !== input.revision)))
        throw new ManagementFailure('conflict', '该请求 ID 已用于其他验证码请求。');
      return { id: row.id as string, expires_at: row.expires_at as Date, state: row.state as SmsReservation['state'], fresh: false, retry_after: Number(row.retry_after) };
    }
    const limits = await this.db.execute(sql`
      SELECT count(*) AS total, count(*) FILTER (WHERE ip_bucket=${input.ipBucket}) AS ip,
        count(*) FILTER (WHERE phone_lookup=${input.phoneLookup}) AS phone,
        bool_or(phone_lookup=${input.phoneLookup} AND
          (created_at > clock_timestamp()-interval '60 seconds' OR
          (state IN ('pending','unknown') AND expires_at>clock_timestamp() AND consumed_at IS NULL))) AS cooldown
      FROM platform.admin_sms_challenges WHERE created_at > clock_timestamp()-interval '1 hour'`);
    const quota = limits.rows[0]!;
    if (quota.cooldown || Number(quota.phone) >= 5 || Number(quota.ip) >= 20 || Number(quota.total) >= input.budget)
      throw new ManagementFailure('busy', '请求过多，请稍后重试。');
    await this.db.execute(sql`
      UPDATE platform.admin_sms_challenges SET consumed_at=clock_timestamp()
      WHERE phone_lookup=${input.phoneLookup} AND purpose=${input.purpose}
        AND session_id IS NOT DISTINCT FROM ${input.sessionId}::uuid
        AND consumed_at IS NULL AND expires_at>clock_timestamp()`);
    const result = await this.db.execute(sql`
      INSERT INTO platform.admin_sms_challenges
        (id,request_id,phone_lookup,phone_masked,code_hash,purpose,actor_id,session_id,account_id,revision,ip_bucket,expires_at)
      VALUES (${input.id},${input.requestId},${input.phoneLookup},${input.phoneMasked},${input.codeHash},
        ${input.purpose},${input.actor},${input.sessionId},${input.target},${input.revision},${input.ipBucket},
        clock_timestamp()+interval '5 minutes') RETURNING expires_at`);
    return { id: input.id, fresh: true, state: 'pending', retry_after: 60, expires_at: result.rows[0]!.expires_at as Date };
  }
  async smsChallenge(id: string) {
    const result = await this.db.execute(sql`
      SELECT id,phone_lookup,phone_masked,purpose,actor_id,session_id,account_id,revision
      FROM platform.admin_sms_challenges WHERE id=${id}`);
    return result.rows[0] as unknown as SmsChallenge | undefined;
  }
  async finishSms(id: string, state: SmsDelivery) {
    await this.db.execute(sql`
      UPDATE platform.admin_sms_challenges SET state=${state} WHERE id=${id} AND state='pending'`);
  }
  async consumeSms(id: string, codeHash: string) {
    const result = await this.db.execute(sql`
      UPDATE platform.admin_sms_challenges SET attempts=attempts+1,
        consumed_at=CASE WHEN code_hash=${codeHash} OR attempts+1>=5 THEN clock_timestamp() END
      WHERE id=${id} AND consumed_at IS NULL AND expires_at>clock_timestamp()
        AND attempts<5 AND state IN ('sent','pending','unknown')
      RETURNING code_hash=${codeHash} AS matched`);
    return result.rows[0]?.matched === true;
  }
  async consumeSmsPair(old: SmsProof, next: SmsProof) {
    const result = await this.db.execute(sql`
      WITH proofs(id,hash) AS (VALUES (${old.id}::uuid,${old.codeHash}::text),(${next.id}::uuid,${next.codeHash}::text)),
      locked AS MATERIALIZED (
        SELECT c.id,c.code_hash=p.hash AS correct
        FROM platform.admin_sms_challenges c JOIN proofs p ON p.id=c.id
        WHERE c.consumed_at IS NULL AND c.expires_at>clock_timestamp()
          AND c.attempts<5 AND c.state IN ('sent','pending','unknown')
        ORDER BY c.id FOR UPDATE OF c
      ), pair AS (
        SELECT count(DISTINCT id)=2 AND bool_and(correct) AS valid FROM locked
      ), applied AS (
        UPDATE platform.admin_sms_challenges c SET attempts=attempts+1,
          consumed_at=CASE WHEN pair.valid OR attempts+1>=5 THEN clock_timestamp() END
        FROM locked,pair WHERE c.id=locked.id AND (pair.valid OR NOT locked.correct)
      ) SELECT valid FROM pair`);
    return result.rows[0]?.valid === true;
  }
  async smsBindingStatus(id: string, actorId: string, target: string) {
    const result = await this.db.execute(sql`
      SELECT bound_at IS NOT NULL AS bound, expires_at<=clock_timestamp() AS expired
      FROM platform.admin_sms_challenges
      WHERE id=${id} AND purpose='bind-new' AND actor_id=${actorId} AND account_id=${target}`);
    return result.rows[0] as { bound: boolean; expired: boolean } | undefined;
  }
  async bindPhone(owner: string, phone: string | null, lookup: string, masked: string, challengeId: string) {
    await this.db.execute(sql`INSERT INTO platform.admin_login_profiles(account_id) VALUES(${owner})
      ON CONFLICT(account_id) DO NOTHING`);
    await this.setPhone(owner, phone, lookup, masked, true);
    await this.db.execute(sql`UPDATE platform.admin_login_profiles SET phone_verified_at=clock_timestamp(),
      revision=revision+1 WHERE account_id=${owner}`);
    await this.db.execute(sql`
      UPDATE platform.admin_sms_challenges SET bound_at=clock_timestamp() WHERE id=${challengeId}`);
  }
  async session(digest: string, rootDigest: string) {
    const r = await this.db
      .execute(sql`SELECT a.id,a.name,a.role,s.id AS session_id,s.expires_at,s.verified_at,s.login_method,
     (s.login_method<>'sms' OR s.verified_at>s.created_at) AS credential_verified
   FROM platform.admin_sessions s JOIN platform.accounts a ON a.id=s.account_id
   WHERE s.digest=${digest} AND s.revoked_at IS NULL AND s.expires_at>now() AND a.disabled=0 AND a.role IN ('dealer','superadmin')
   AND (s.login_method IN ('password','sms') OR (s.root_source AND s.source_digest=${rootDigest})
   OR (NOT s.root_source AND EXISTS(SELECT 1 FROM platform.access_keys k WHERE k.account_id=a.id AND k.digest=s.source_digest AND k.revoked=0 AND k.expires_at>extract(epoch from now()))))`);
    return r.rows[0] as unknown as SessionRecord | undefined;
  }
  async issueSession(
    id: string,
    digest: string,
    owner: string,
    method: string,
    source: string | null,
    root: boolean,
  ) {
    const r = await this.db.execute(
      sql`INSERT INTO platform.admin_sessions(id,digest,account_id,login_method,source_digest,root_source,expires_at) VALUES(${id},${digest},${owner},${method},${source},${root},now()+interval '8 hours') RETURNING expires_at`,
    );
    await this.db.execute(
      sql`INSERT INTO platform.admin_login_profiles(account_id,last_login_at) VALUES(${owner},now()) ON CONFLICT(account_id) DO UPDATE SET last_login_at=now()`,
    );
    return r.rows[0]!.expires_at as Date;
  }
  async logout(digest: string) {
    await this.db.execute(
      sql`UPDATE platform.admin_sessions SET revoked_at=now() WHERE digest=${digest} AND revoked_at IS NULL`,
    );
  }
  async sessions(owner: string, limit = 100) {
    const r = await this.db.execute(
      sql`SELECT id,login_method,created_at,expires_at,revoked_at FROM platform.admin_sessions WHERE account_id=${owner} ORDER BY created_at DESC,id DESC LIMIT ${limit}`,
    );
    return r.rows as unknown as SessionSummary[];
  }
  async revoke(owner: string, id?: string) {
    const r = await this.db.execute(
      sql`UPDATE platform.admin_sessions SET revoked_at=coalesce(revoked_at,now()) WHERE account_id=${owner} ${id ? sql`AND id=${id}` : sql.raw('AND revoked_at IS NULL')} RETURNING id`,
    );
    if (id && !r.rows.length)
      throw new ManagementFailure('not_found', '会话不存在。');
  }
  async verifySession(id: string) {
    await this.db.execute(
      sql`UPDATE platform.admin_sessions SET verified_at=now() WHERE id=${id}`,
    );
  }
  async createDealer(id: string, name: string) {
    try {
      await insertDealer(this.db, id, name);
    } catch (error) {
      if (pgCode(error) === '23505')
        throw new ManagementFailure('conflict', '该创建请求已经处理。');
      throw error;
    }
  }
  async rename(owner: string, username: string) {
    try {
      await this.db.execute(
        sql`INSERT INTO platform.admin_login_profiles(account_id,username,revision) VALUES(${owner},${username},1) ON CONFLICT(account_id) DO UPDATE SET username=excluded.username,revision=platform.admin_login_profiles.revision+1`,
      );
    } catch (e) {
      if (pgCode(e) === '23505')
        throw new ManagementFailure('conflict', '用户名已被使用。');
      throw e;
    }
  }
  async createSetup(
    owner: string,
    actor: string,
    request: string,
    digest: string,
  ) {
    await this.db.execute(
      sql`UPDATE platform.admin_password_setup SET consumed_at=now() WHERE account_id=${owner} AND consumed_at IS NULL`,
    );
    try {
      const r = await this.db.execute(
        sql`INSERT INTO platform.admin_password_setup(request_id,digest,actor_id,account_id,expires_at) VALUES(${request},${digest},${actor},${owner},now()+interval '15 minutes') RETURNING expires_at`,
      );
      return r.rows[0]!.expires_at as Date;
    } catch (e) {
      if (pgCode(e) === '23505')
        throw new ManagementFailure(
          'conflict',
          '该请求已处理，设置凭据仅展示一次。',
        );
      throw e;
    }
  }
  async setupStatus(id: string, request: string) {
    const r = await this.db.execute(
      sql`SELECT true AS issued,expires_at,consumed_at IS NOT NULL AS consumed FROM platform.admin_password_setup WHERE account_id=${id} AND request_id=${request}`,
    );
    return r.rows[0] as
      | { issued: boolean; expires_at: Date; consumed: boolean }
      | undefined;
  }
  async setupOwner(digest: string) {
    const r = await this.db.execute(
      sql`SELECT account_id FROM platform.admin_password_setup WHERE digest=${digest} AND consumed_at IS NULL AND expires_at>now()`,
    );
    return r.rows[0]?.account_id as string | undefined;
  }
  async consumeSetup(digest: string) {
    const r = await this.db.execute(
      sql`UPDATE platform.admin_password_setup SET consumed_at=now() WHERE digest=${digest} AND consumed_at IS NULL AND expires_at>now() RETURNING account_id`,
    );
    return r.rows.length === 1;
  }
  async setPassword(owner: string, hash: string) {
    await this.db.execute(
      sql`UPDATE platform.admin_login_profiles SET password_hash=${hash},revision=revision+1 WHERE account_id=${owner}`,
    );
  }
  async audit(actor: string, action: string, target: string) {
    await this.db.execute(
      sql`INSERT INTO platform.access_audit(actor_id,action,target) VALUES(${actor},${action},${target})`,
    );
  }
  async limit(bucket: string, max: number) {
    const r = await this.db
      .execute(sql`INSERT INTO platform.admin_auth_limits(bucket,starts_at,attempts) VALUES(${bucket},now(),1)
  ON CONFLICT(bucket) DO UPDATE SET attempts=CASE WHEN platform.admin_auth_limits.starts_at<now()-interval '1 minute' THEN 1 ELSE platform.admin_auth_limits.attempts+1 END,
  starts_at=CASE WHEN platform.admin_auth_limits.starts_at<now()-interval '1 minute' THEN now() ELSE platform.admin_auth_limits.starts_at END RETURNING attempts`);
    return Number(r.rows[0]?.attempts) <= max;
  }
}
function pgCode(e: unknown) {
  return (
    (e as { cause?: { code?: string } })?.cause ?? (e as { code?: string })
  )?.code;
}
export class PgAuthRepository extends PgAuthStore implements AuthRepository {
  constructor(private readonly pool: Pool) {
    super(pool);
  }
  async transaction<T>(run: (tx: AdminAuthStore) => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await run(new PgAuthStore(client));
      await client.query('COMMIT');
      return result;
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  }
}
