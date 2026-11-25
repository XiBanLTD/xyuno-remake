import { randomUUID } from 'node:crypto';
import type {
  Action,
  Connection,
  Operation,
  Report,
  Revision,
  Target
} from '../ports/service-connections.js';
import { conflict } from './connection-profiles.js';
function command(
  c: Connection,
  op: Operation,
  node: Pick<Target, 'node_id' | 'expected_revision' | 'expected_digest'>,
  revision: Revision,
  action: Action
): Target['command'] {
  return {
    command_id: randomUUID(),
    connection_id: c.id,
    operation_id: op.operation_id,
    node_id: node.node_id,
    environment: c.environment,
    direction: c.direction,
    epoch: op.epoch,
    revision: revision.revision,
    digest: revision.digest,
    expected_revision: node.expected_revision,
    expected_digest: node.expected_digest,
    profile_id: revision.profile_id,
    profile: revision.profile,
    action,
    mode: action === 'check' && op.kind !== 'test' ? 'live' : 'candidate'
  };
}
export function setAction(c: Connection, op: Operation, node: Target, revision: Revision, action: Action) {
  node.command = command(c, op, node, revision, action);
  node.dispatched = false;
  node.dispatched_at = null;
  node.report = null;
}
export function newOperation(
  c: Connection,
  r: Revision,
  kind: Operation['kind'],
  actor: string,
  test?: Operation
): Operation {
  const id = randomUUID();
  const op: Operation = {
    operation_id: id,
    ...(kind === 'test' ? { test_id: id } : {}),
    kind,
    revision: r.revision,
    epoch: kind === 'test' ? c.epoch : ++c.epoch,
    version: 1,
    status: kind === 'test' ? 'checking' : 'preparing',
    created_at: new Date().toISOString(),
    created_by: actor,
    authorized_by: actor,
    activation_started: false,
    test_expires_at: test?.valid_until ?? null,
    valid_until: null,
    nodes: []
  };
  for (const binding of r.profile.bindings) {
    const base = test?.nodes.find((n) => n.node_id === binding.node_id);
    const baseline = {
      node_id: binding.node_id,
      expected_revision: base?.observed_revision ?? null,
      expected_digest: base?.observed_digest ?? null
    };
    const node: Target = {
      ...baseline,
      role: binding.role,
      observed_revision: null,
      observed_digest: null,
      generation: null,
      reported_at: null,
      sequence: 0,
      report: null,
      dispatched: false,
      dispatched_at: null,
      prepared: false,
      loaded: false,
      verified: false,
      command: command(c, op, baseline, r, kind === 'test' ? 'check' : 'prepare')
    };
    op.nodes.push(node);
  }
  c.operations.push(op);
  if (kind !== 'test') {
    c.desired_revision = r.revision;
    c.active_operation_id = id;
    c.control_version++;
  }
  return op;
}
function nextStages(c: Connection, op: Operation, r: Revision) {
  if (op.nodes.some((n) => !n.prepared)) {
    op.status = 'preparing';
    return;
  }
  const remaining = op.nodes.filter((n) => !n.loaded);
  if (remaining.length) {
    op.status = 'activating';
    const role = remaining.some((n) => n.role === 'receiver') ? 'receiver' : 'caller';
    for (const n of remaining.filter((n) => n.role === role && n.command.action !== 'activate'))
      setAction(c, op, n, r, 'activate');
    return;
  }
  if (op.status !== 'verifying') {
    op.status = 'verifying';
    for (const n of op.nodes) {
      n.verified = false;
      setAction(c, op, n, r, 'check');
    }
    return;
  }
  if (op.nodes.every((n) => n.verified)) {
    op.status = 'converged';
    c.last_converged_revision = op.revision;
    c.active_operation_id = null;
    c.control_version++;
  }
}
export function applyReport(c: Connection, op: Operation, n: Target, r: Revision, report: Report) {
  const action = n.command.action;
  n.report = report;
  n.sequence = report.sequence;
  n.observed_revision = report.observed_revision;
  n.observed_digest = report.observed_digest;
  n.generation = report.generation;
  n.reported_at = new Date().toISOString();
  op.version++;
  if (op.kind === 'test') {
    if (action === 'reconcile') {
      if (op.nodes.every((t) => t.command.action === 'reconcile' && t.report?.outcome === 'ok'))
        op.status = 'failed';
      return;
    }
    if (op.status === 'unknown') return;
    if (report.outcome === 'unknown') {
      op.status = 'unknown';
      return;
    }
    if (report.outcome !== 'ok') {
      op.status = 'failed';
      return;
    }
    if (op.nodes.every((n) => n.report)) {
      op.status = op.nodes.every((n) => n.report?.outcome === 'ok') ? 'passed' : 'failed';
      if (op.status === 'passed') op.valid_until = new Date(Date.now() + 600000).toISOString();
    }
    return;
  }
  const desired = report.observed_revision === r.revision && report.observed_digest === r.digest;
  const baseline =
    report.observed_revision === n.expected_revision && report.observed_digest === n.expected_digest;
  if (action === 'discard-prepared') {
    if (report.outcome !== 'ok' || !baseline) {
      op.status = 'unknown';
      return;
    }
    if (
      op.nodes.every(
        (t) =>
          t.report?.outcome === 'ok' &&
          t.observed_revision === t.expected_revision &&
          t.observed_digest === t.expected_digest
      )
    ) {
      op.status = 'failed';
      c.active_operation_id = null;
      c.desired_revision = c.last_converged_revision;
      c.control_version++;
    }
    return;
  }
  if (
    action === 'prepare' &&
    report.outcome === 'failed' &&
    baseline &&
    op.status === 'preparing' &&
    !op.nodes.some((t) => t.loaded)
  ) {
    op.status = 'discarding';
    for (const target of op.nodes) setAction(c, op, target, r, 'discard-prepared');
    return;
  }
  if (action === 'reconcile') {
    n.loaded = report.outcome === 'ok' && desired;
    if (op.nodes.every((n) => n.command.action === 'reconcile' && n.report)) {
      const known = op.nodes.every(
        (n) =>
          n.report?.outcome === 'ok' &&
          (n.loaded ||
            (n.observed_revision === n.expected_revision && n.observed_digest === n.expected_digest))
      );
      if (known && op.nodes.every((n) => n.loaded)) {
        for (const target of op.nodes) target.prepared = true;
        op.status = 'activating';
        nextStages(c, op, r);
      } else op.status = known ? 'partial' : 'unknown';
    }
    return;
  }
  if (
    report.outcome !== 'ok' ||
    (action === 'prepare' && !baseline) ||
    ((action === 'activate' || action === 'check') && !desired)
  ) {
    op.status = report.outcome === 'unknown' || (!desired && !baseline) ? 'unknown' : 'partial';
    return;
  }
  if (action === 'prepare') n.prepared = true;
  if (action === 'activate') n.loaded = true;
  if (action === 'check') n.verified = true;
  if (!['partial', 'unknown'].includes(op.status)) nextStages(c, op, r);
}
export function recover(c: Connection, op: Operation, r: Revision, action: 'resume' | 'reconcile') {
  if (
    op.kind === 'test' &&
    op.epoch === c.epoch &&
    !c.active_operation_id &&
    op.status === 'unknown' &&
    action === 'reconcile'
  ) {
    if (op.nodes.some((t) => t.command.action === 'reconcile' && !t.report)) return;
    for (const n of op.nodes) setAction(c, op, n, r, 'reconcile');
    op.version++;
    return;
  }
  if (c.active_operation_id !== op.operation_id) conflict('OPERATION_IN_PROGRESS', '该操作已结束。');
  if (action === 'reconcile') {
    if (op.nodes.some((n) => n.command.action === 'reconcile' && !n.report)) return;
    op.status = 'unknown';
    for (const n of op.nodes) setAction(c, op, n, r, 'reconcile');
  } else {
    if (
      op.status !== 'partial' ||
      !op.nodes.every((n) => n.command.action === 'reconcile' && n.report?.outcome === 'ok')
    )
      conflict('OPERATION_UNKNOWN', '先核实全部节点的实际版本。');
    for (const n of op.nodes) {
      n.prepared = n.loaded;
      n.verified = false;
      if (!n.loaded) setAction(c, op, n, r, 'prepare');
    }
    op.status = 'preparing';
    nextStages(c, op, r);
  }
  op.version++;
}
