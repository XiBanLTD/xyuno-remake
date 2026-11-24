import { randomUUID } from 'node:crypto';
import type {
  Catalog,
  Connection,
  ConnectionRepository,
  Operation,
  Profile,
  Report,
  Revision
} from '../ports/service-connections.js';
import {
  canonical,
  conflict,
  digest,
  integer,
  invalid,
  notFound,
  object,
  string,
  usable
} from './connection-profiles.js';
import { applyReport, newOperation, recover, setAction } from './connection-rollout.js';

const time = () => new Date().toISOString();
function operationView(op: Operation) {
  const unresolved = op.kind !== 'test' && !['converged', 'superseded', 'failed'].includes(op.status);
  const known =
    op.status === 'partial' &&
    op.nodes.every((n) => n.command.action === 'reconcile' && n.report?.outcome === 'ok');
  const overdue =
    unresolved &&
    op.nodes.some((n) => !n.report && n.dispatched_at && Date.now() - Date.parse(n.dispatched_at) > 30000);
  return {
    ...op,
    status: overdue ? 'unknown' : op.status,
    can_reconcile: unresolved || (op.kind === 'test' && op.status === 'unknown'),
    can_resume: known,
    can_restore: known,
    nodes: op.nodes.map((n) => ({
      node_id: n.node_id,
      role: n.role,
      action: n.command.action,
      observed_revision: n.observed_revision,
      observed_digest: n.observed_digest,
      generation: n.generation,
      reported_at: n.reported_at,
      outcome: n.report?.outcome ?? null,
      stale: !n.reported_at || Date.now() - Date.parse(n.reported_at) > 30000
    }))
  };
}
function detail(c: Connection) {
  const active = c.operations.find((o) => o.operation_id === c.active_operation_id);
  const r = c.revisions.at(-1);
  const audit = c.audit.at(-1);
  const expires = r?.profile.bindings.flatMap((b) => (b.certificate ? [b.certificate.not_after] : [])).sort();
  return {
    current_epoch: c.epoch,
    node_count: r?.profile.bindings.length ?? 0,
    last_actor: audit?.actor ?? r?.created_by,
    last_changed_at: audit?.at ?? r?.created_at,
    nearest_expiry: expires?.[0] ?? null,
    id: c.id,
    name: c.name,
    description: c.description,
    environment: c.environment,
    direction: c.direction,
    control_version: c.control_version,
    desired_revision: c.desired_revision,
    last_converged_revision: c.last_converged_revision,
    active_operation_id: c.active_operation_id,
    status: (active && operationView(active).status) ?? (c.last_converged_revision ? 'converged' : 'draft'),
    revisions: c.revisions,
    operations: c.operations.map(operationView)
  };
}
function page<T>(rows: T[], q: URLSearchParams) {
  const number = integer(Number(q.get('page') ?? 1)),
    size = integer(Number(q.get('page_size') ?? 20));
  if (size > 100) invalid('每页最多 100 条。');
  return {
    items: rows.slice((number - 1) * size, number * size),
    total: rows.length,
    page: number,
    page_size: size
  };
}
function revision(c: Connection, id: unknown) {
  return c.revisions.find((r) => r.revision === integer(id)) ?? notFound();
}
function operation(c: Connection, id: unknown) {
  return c.operations.find((o) => o.operation_id === id) ?? notFound();
}
function keyCheck(key: unknown): string {
  if (typeof key !== 'string' || !/^[a-zA-Z0-9_-]{8,128}$/.test(key)) invalid('需要有效的 Idempotency-Key。');
  return key;
}
function cas(c: Connection, value: unknown) {
  if (c.control_version !== integer(value))
    conflict('REVISION_CONFLICT', '连接控制版本已变化。', { control_version: c.control_version });
}
const common = ['reason'];
const inputs: Record<string, string[]> = {
  create: ['environment', 'direction', 'name', 'description', 'profile_id'],
  revision: ['control_version', 'base_revision', 'profile_id', 'copy_from_revision'],
  discard: ['control_version'],
  test: ['revision'],
  activate: ['control_version', 'revision', 'test_id'],
  restore: ['control_version', 'revision', 'test_id', 'source_revision', 'supersedes_operation_id'],
  resume: ['operation_version'],
  reconcile: []
};
export class ServiceConnections {
  constructor(
    readonly catalog: Catalog,
    private readonly db: ConnectionRepository
  ) {}
  denied(actor: string, method: string) {
    return this.db.transaction((tx) => tx.denied(actor, method));
  }
  private nodeEnvironment(id: string) {
    return this.catalog.nodes.find((n) => n.node_id === id)?.environment ?? notFound();
  }
  private profile(id: unknown, c: { environment: string; direction: string }): Profile {
    return (
      this.catalog.profiles.find(
        (p) => p.profile_id === id && p.environment === c.environment && p.direction === c.direction
      ) ?? invalid('配置组合未登记在该环境与方向。')
    );
  }
  private newRevision(c: Connection, p: Profile, actor: string, reason: string, source: number | null) {
    const last = c.revisions.find((r) => r.revision === c.last_converged_revision);
    if (last) {
      for (const b of last.profile.bindings) {
        const next = p.bindings.find((n) => n.node_id === b.node_id);
        if (!next || b.role !== next.role || b.credential_ref !== next.credential_ref)
          invalid('移除节点、改变角色或轮换服务凭据需要先执行维护流程。');
      }
    }
    const r: Revision = {
      revision: c.next_revision++,
      profile_id: p.profile_id,
      profile: p,
      digest: digest(p),
      source_revision: source,
      created_at: time(),
      created_by: actor,
      reason
    };
    c.revisions.push(r);
    return r;
  }
  async read(actor: string, path: string[], q: URLSearchParams, key: unknown) {
    if (path.join('/') === 'catalog') {
      const profiles = this.catalog.profiles.filter(
        (p) =>
          (!q.get('environment') || p.environment === q.get('environment')) &&
          (!q.get('direction') || p.direction === q.get('direction'))
      );
      const online = await this.db.transaction((tx) => tx.online(this.catalog.nodes.map((n) => n.node_id)));
      return {
        environments: [...new Set(this.catalog.nodes.map((n) => n.environment))],
        profiles: profiles.map((p) => ({
          ...p,
          executor_ready: p.bindings.every((n) => online.includes(n.node_id)),
          node_ids: p.bindings.map((n) => n.node_id)
        }))
      };
    }
    if (path.join('/') === 'requests/lookup') {
      const v = await this.db.transaction((tx) =>
        tx.request(actor, string(q.get('environment')), string(q.get('kind')), keyCheck(key))
      );
      return v ? v.response : notFound();
    }
    if (!path.length) {
      const rows = (await this.db.list())
        .map(detail)
        .filter(
          (c) =>
            (!q.get('environment') || c.environment === q.get('environment')) &&
            (!q.get('direction') || c.direction === q.get('direction')) &&
            (!q.get('status') || c.status === q.get('status'))
        );
      return page(
        rows.map(({ revisions, operations, ...summary }) => summary),
        q
      );
    }
    const c = (await this.db.transaction((tx) => tx.get(path[0]))) ?? notFound();
    if (path.length === 1) return detail(c);
    if (path.length === 2 && path[1] === 'audit')
      return page(
        c.audit
          .slice()
          .reverse()
          .filter(
            (a) =>
              (!q.get('actor') || a.actor === q.get('actor')) &&
              (!q.get('action') || a.action === q.get('action')) &&
              (!q.get('from') || a.at >= q.get('from')!) &&
              (!q.get('to') || a.at <= q.get('to')!)
          ),
        q
      );
    if (path.length === 3 && ['operations', 'tests'].includes(path[1])) {
      const op = operation(c, path[2]);
      if (path[1] === 'tests' && op.kind !== 'test') notFound();
      return operationView(op);
    }
    notFound();
  }
  async write(actor: string, path: string[], input: unknown, header: unknown) {
    const key = keyCheck(header);
    const sub = path.slice(1).join('/');
    const kinds = new Map(
      Object.entries({
        revisions: 'revision',
        tests: 'test',
        activations: 'activate',
        restorations: 'restore'
      })
    );
    let kind = path.length ? kinds.get(sub) : 'create';
    if (/^revisions\/[1-9]\d*\/discard$/.test(sub)) kind = 'discard';
    if (/^operations\/[^/]+\/(resume|reconcile)$/.test(sub)) kind = path[3];
    if (!kind) return notFound();
    const b = object(input, [...inputs[kind], ...common]);
    if (Object.values(b).some((v) => typeof v !== 'string' && !Number.isSafeInteger(v)))
      invalid('配置参数必须使用字符串或安全整数。');
    const reason =
      kind === 'test' && b.reason === undefined
        ? '测试候选配置'
        : kind === 'reconcile' && b.reason === undefined
          ? '核实原操作'
          : string(b.reason, 500);
    const fingerprint = digest({ path, b });
    return this.db.transaction(async (tx) => {
      let c = path.length ? ((await tx.get(path[0])) ?? notFound()) : undefined;
      const env = c?.environment ?? string(b.environment);
      const old = await tx.request(actor, env, kind, key);
      if (old) {
        if (old.fingerprint !== fingerprint) conflict('IDEMPOTENCY_CONFLICT', '同一请求标识已用于不同参数。');
        return old.response;
      }
      let subject = '',
        result: unknown;
      if (!c) {
        const p = this.profile(b.profile_id, { environment: env, direction: string(b.direction) });
        c = {
          id: randomUUID(),
          environment: env,
          direction: p.direction,
          name: string(b.name, 80),
          description: b.description === undefined || b.description === '' ? '' : string(b.description, 500),
          control_version: 1,
          desired_revision: null,
          last_converged_revision: null,
          active_operation_id: null,
          next_revision: 1,
          epoch: 0,
          revisions: [],
          operations: [],
          audit: []
        };
        this.newRevision(c, p, actor, reason, null);
        subject = '1';
        result = detail(c);
      } else if (kind === 'revision') {
        cas(c, b.control_version);
        if (c.revisions.at(-1)?.revision !== integer(b.base_revision))
          conflict('REVISION_CONFLICT', '草稿基线已变化。');
        if ((b.copy_from_revision === undefined) === (b.profile_id === undefined))
          invalid('选择配置组合或复制历史版本。');
        const src = b.copy_from_revision === undefined ? null : revision(c, b.copy_from_revision);
        const p = this.profile(src?.profile_id ?? b.profile_id, c);
        if (src && digest(p) !== src.digest) conflict('UNSAFE_RESTORE', '历史材料与当前登记不匹配。');
        subject = String(this.newRevision(c, p, actor, reason, src?.revision ?? null).revision);
        c.control_version++;
        result = detail(c);
      } else if (kind === 'discard') {
        cas(c, b.control_version);
        const r = revision(c, Number(path[2]));
        if (
          c.operations.some((o) => o.revision === r.revision) ||
          c.revisions.some((v) => v.source_revision === r.revision) ||
          c.revisions.length === 1
        )
          conflict('REVISION_CONFLICT', '此版本已被引用或为唯一草稿。');
        c.revisions = c.revisions.filter((v) => v !== r);
        subject = String(r.revision);
        c.control_version++;
        result = detail(c);
      } else if (kind === 'resume' || kind === 'reconcile') {
        const op = operation(c, path[2]);
        const r = revision(c, op.revision);
        if (kind === 'resume') {
          if (op.version !== integer(b.operation_version))
            conflict('REVISION_CONFLICT', '原操作版本已变化。');
          if (digest(this.profile(r.profile_id, c)) !== r.digest)
            conflict('MATERIAL_NOT_READY', '登记材料已变化。');
          if (
            !op.activation_started &&
            (!op.test_expires_at || Date.parse(op.test_expires_at) <= Date.now())
          ) {
            const fresh = c.operations.findLast(
              (t) =>
                t.kind === 'test' &&
                t.status === 'passed' &&
                t.epoch === op.epoch &&
                t.revision === r.revision &&
                !!t.valid_until &&
                Date.parse(t.valid_until) > Date.now()
            );
            if (
              !fresh ||
              !op.nodes.every((n) =>
                fresh.nodes.some(
                  (t) =>
                    t.node_id === n.node_id &&
                    t.observed_revision === n.observed_revision &&
                    t.observed_digest === n.observed_digest
                )
              )
            )
              conflict('TEST_STALE', '续行前须重新测试并匹配已核实的节点基线。');
            op.test_expires_at = fresh.valid_until;
          }
        }
        recover(c, op, r, kind);
        op.authorized_by = actor;
        subject = op.operation_id;
        result = operationView(op);
      } else {
        const r = revision(c, b.revision);
        if (kind === 'test') {
          const pending = c.operations.find(
            (o) => o.kind === 'test' && ['checking', 'unknown'].includes(o.status) && o.epoch === c!.epoch
          );
          if (pending)
            conflict('OPERATION_IN_PROGRESS', '已有候选测试正在等待节点回报。', {
              operation_id: pending.operation_id
            });
          const active = c.active_operation_id ? operation(c, c.active_operation_id) : null;
          if (
            active &&
            !(
              active.status === 'partial' &&
              active.nodes.every((n) => n.command.action === 'reconcile' && n.report?.outcome === 'ok')
            )
          )
            conflict('OPERATION_IN_PROGRESS', '请先核实原发布操作。', { operation_id: active.operation_id });
        }
        if (digest(this.profile(r.profile_id, c)) !== r.digest)
          conflict('MATERIAL_NOT_READY', '登记材料已变化。');
        if (!usable(r.profile)) conflict('MATERIAL_NOT_READY', '登记证书已撤销或不在有效期。');
        const online = await tx.online(r.profile.bindings.map((n) => n.node_id));
        if (online.length !== r.profile.bindings.length)
          conflict('EXECUTOR_UNAVAILABLE', '执行节点尚未就绪或状态陈旧。');
        let test: Operation | undefined;
        if (kind !== 'test') {
          const pending = c.operations.find(
            (o) => o.kind === 'test' && o.epoch === c!.epoch && ['checking', 'unknown'].includes(o.status)
          );
          if (pending)
            conflict('OPERATION_IN_PROGRESS', '候选测试仍在运行或有未核实结果。', {
              operation_id: pending.operation_id
            });
          cas(c, b.control_version);
          test = operation(c, b.test_id);
          if (
            test.kind !== 'test' ||
            test.revision !== r.revision ||
            test.status !== 'passed' ||
            !test.valid_until ||
            Date.parse(test.valid_until) <= Date.now() ||
            test.epoch !== c.epoch
          )
            conflict('TEST_STALE', '请重新测试此版本。');
          if (kind === 'restore') {
            if (
              r.source_revision !== integer(b.source_revision) ||
              !c.operations.some((o) => o.status === 'converged' && o.revision === r.source_revision)
            )
              conflict('UNSAFE_RESTORE', '只能恢复经过一致性验证的历史版本。');
          }
          const prior = c.active_operation_id ? operation(c, c.active_operation_id) : undefined;
          if (prior) {
            if (
              kind !== 'restore' ||
              b.supersedes_operation_id !== prior.operation_id ||
              prior.status !== 'partial' ||
              !prior.nodes.every((n) => n.command.action === 'reconcile' && n.report?.outcome === 'ok')
            )
              conflict('OPERATION_IN_PROGRESS', '先核实或完成现有操作。', {
                operation_id: prior.operation_id
              });
            prior.status = 'superseded';
            prior.version++;
          } else if (b.supersedes_operation_id) conflict('UNSAFE_RESTORE', '被接续操作不是当前操作。');
          if (!prior) {
            const base = c.revisions.find((v) => v.revision === c!.last_converged_revision);
            for (const n of test.nodes) {
              const existing = base?.profile.bindings.some((b) => b.node_id === n.node_id);
              if (
                n.observed_revision !== (existing ? base!.revision : null) ||
                n.observed_digest !== (existing ? base!.digest : null)
              )
                conflict('OPERATION_UNKNOWN', '节点实际版本偏离已确认的基线。');
            }
          } else {
            for (const n of prior.nodes) {
              const t = test.nodes.find((x) => x.node_id === n.node_id);
              if (
                !t ||
                n.observed_revision !== t.observed_revision ||
                n.observed_digest !== t.observed_digest
              )
                conflict('UNSAFE_RESTORE', '恢复测试与核实基线不匹配。');
            }
          }
        }
        const op = newOperation(
          c,
          r,
          kind === 'test' ? 'test' : kind === 'restore' ? 'restoration' : 'activation',
          actor,
          test
        );
        subject = op.operation_id;
        result = operationView(op);
      }
      c.audit.push({ actor, action: kind, at: time(), reason, subject, request_key_digest: digest(key) });
      await tx.save(c);
      await tx.record(actor, env, kind, key, { response: result, fingerprint });
      return result;
    });
  }
  async commands(node: string) {
    return this.db.transaction(async (tx) => {
      await tx.heartbeat(node);
      const connections = await tx.environment(this.nodeEnvironment(node));
      const commands = [];
      for (const c of connections) {
        let changed = false;
        for (const op of c.operations) {
          const n = op.nodes.find((n) => n.node_id === node);
          if (
            !n ||
            n.report ||
            op.epoch !== c.epoch ||
            !(op.kind === 'test'
              ? op.status === 'checking' || (op.status === 'unknown' && n.command.action === 'reconcile')
              : c.active_operation_id === op.operation_id)
          )
            continue;
          if (
            op.kind === 'test' &&
            n.command.action === 'check' &&
            n.role === 'caller' &&
            !op.nodes.filter((t) => t.role === 'receiver').every((t) => t.report?.outcome === 'ok')
          )
            continue;
          if (['partial', 'unknown'].includes(op.status) && n.command.action !== 'reconcile') continue;
          const r = revision(c, op.revision);
          const registered = this.catalog.profiles.find(
            (p) =>
              p.profile_id === r.profile_id && p.environment === c.environment && p.direction === c.direction
          );
          const readOnlyRecovery =
            n.command.action === 'reconcile' || n.command.action === 'discard-prepared';
          if (
            (!readOnlyRecovery && (!registered || digest(registered) !== r.digest || !usable(registered))) ||
            !(await tx.authorized(op.authorized_by))
          ) {
            op.status = op.kind === 'test' ? 'failed' : 'unknown';
            changed = true;
            op.version++;
            continue;
          }
          // Re-delivery uses only the original command ID; the node journals intent before execution.
          if (n.command.action === 'activate' && !op.activation_started) {
            if (!op.test_expires_at || Date.parse(op.test_expires_at) <= Date.now()) {
              changed = true;
              op.status = 'discarding';
              op.version++;
              for (const target of op.nodes) setAction(c, op, target, r, 'discard-prepared');
              continue;
            }
            op.activation_started = true;
          }
          if (!n.dispatched_at) {
            n.dispatched_at = time();
            changed = true;
          }
          n.dispatched = true;
          commands.push(n.command);
        }
        if (changed) await tx.save(c);
      }
      const admissions = connections.flatMap((c) => {
        const current = c.revisions.find((r) => r.revision === c.last_converged_revision);
        const registered =
          current &&
          this.catalog.profiles.find(
            (p) =>
              p.profile_id === current.profile_id &&
              p.environment === c.environment &&
              p.direction === c.direction
          );
        return current &&
          registered &&
          digest(registered) === current.digest &&
          usable(registered) &&
          current.profile.bindings.some((b) => b.node_id === node)
          ? [{ direction: c.direction, revision: current.revision, digest: current.digest }]
          : [];
      });
      return { commands, admissions };
    });
  }
  async report(node: string, input: unknown) {
    const b = object(input, [
      'command_id',
      'outcome',
      'observed_revision',
      'observed_digest',
      'sequence',
      'generation'
    ]);
    if (
      !['ok', 'failed', 'unknown'].includes(String(b.outcome)) ||
      !(
        b.observed_digest === null ||
        (typeof b.observed_digest === 'string' && /^[a-f0-9]{64}$/.test(b.observed_digest))
      ) ||
      (b.observed_digest === null) !== (b.observed_revision === null)
    )
      invalid('节点报告格式错误。');
    const v: Report = {
      command_id: string(b.command_id),
      outcome: b.outcome as Report['outcome'],
      observed_revision: b.observed_revision === null ? null : integer(b.observed_revision),
      observed_digest: b.observed_digest as string | null,
      sequence: integer(b.sequence),
      generation: string(b.generation)
    };
    return this.db.transaction(async (tx) => {
      const connections = await tx.environment(this.nodeEnvironment(node));
      const c = connections.find((c) =>
        c.operations.some((o) =>
          o.nodes.some((n) => n.node_id === node && n.command.command_id === v.command_id)
        )
      );
      if (!c) return { accepted: false };
      for (const op of c.operations) {
        const n = op.nodes.find((n) => n.node_id === node && n.command.command_id === v.command_id);
        if (!n || !n.dispatched || op.epoch !== c.epoch) continue;
        if (n.report) return { accepted: canonical(n.report) === canonical(v) };
        if (op.kind !== 'test' && c.active_operation_id !== op.operation_id) continue;
        if (
          v.sequence <=
          Math.max(
            0,
            ...c.operations.flatMap((o) => o.nodes.filter((n) => n.node_id === node).map((n) => n.sequence))
          )
        )
          return { accepted: false };
        const phase = n.command.action;
        applyReport(c, op, n, revision(c, op.revision), v);
        c.audit.push({
          actor: node,
          action: phase,
          revision: op.revision,
          node_id: node,
          observed_revision: v.observed_revision,
          status: op.status,
          at: time(),
          reason: v.outcome,
          subject: op.operation_id
        });
        await tx.save(c);
        return { accepted: true };
      }
      return { accepted: false };
    });
  }
}
