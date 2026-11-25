import { SelectControl } from "../select-control";
import { useState } from "react";
import { GuardedDialog as Dialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Diff, Field, ProfileView, selectClass } from "./views";
import { ConfigurationFields } from "./configuration-fields";
import {
  directions,
  root,
  time,
  version,
  type Catalog,
  type Direction,
  type Detail,
  type Mutation,
  type Revision,
  type Operation,
  type Profile,
} from "./model";

export type Form =
  | { kind: "create" }
  | {
      kind:
        | "revision"
        | "copy"
        | "discard"
        | "test"
        | "activate"
        | "restore"
        | "reconcile"
        | "resume";
      detail: Detail;
      revision: Revision;
      op?: Operation;
    };
function configurationPayload(profile: Profile) {
  const { environment, direction, profile_id, label, endpoint_refs, timeout_profile_ref, bindings } = profile;
  const clientRole = direction === "business-to-client" ? "receiver" : "caller";
  return { environment, direction, profile_id, label, endpoint_refs, timeout_profile_ref,
    clients: bindings.filter(binding => binding.role === clientRole).map(({ node_id, name, certificate_ref, trust_ref, credential_ref }) => ({ node_id, ...((name ?? profile.client_names?.[node_id]) ? { name: name ?? profile.client_names?.[node_id] } : {}), certificate_ref, trust_ref, credential_ref })) };
}
const titles: Record<Form["kind"], string> = {
  create: "新建 Client 连接",
  revision: "编辑 Client 配置",
  copy: "复制历史版本",
  discard: "删除草稿",
  test: "测试连接",
  activate: "启用配置",
  restore: "恢复配置",
  reconcile: "核实原操作",
  resume: "继续原操作",
};

export function Editor({
  form,
  catalog,
  catalogIssue,
  busy,
  feedback,
  onClose,
  onSend,
}: {
  form: Form;
  catalog: Catalog;
  catalogIssue?: string;
  busy: boolean;
  feedback: React.ReactNode;
  onClose: () => void;
  onSend: (m: Mutation) => void;
}) {
  const detail = form.kind === "create" ? undefined : form.detail;
  const rev = form.kind === "create" ? undefined : form.revision;
  const op = form.kind === "create" ? undefined : form.op;
  const creating = form.kind === "create";
  const editing = form.kind === "revision";
  const [environment, setEnv] = useState(detail?.environment ?? "");
  const [direction, setDir] = useState<Direction>(
    detail?.direction ?? "business-to-client",
  );
  const [configuration, setConfiguration] = useState<Profile>(() => rev?.profile ?? {
    profile_id: "connection-" + crypto.randomUUID(), label: "", environment: "", direction: "business-to-client",
    endpoint_refs: [""], timeout_profile_ref: "", bindings: ["receiver"].map(role => ({
      node_id: "", role, certificate_ref: "", trust_ref: "", credential_ref: "",
    })),
  });
  const [name, setName] = useState(detail?.name ?? "");
  const [description, setDescription] = useState(detail?.description ?? "");
  const [reason, setReason] = useState("");
  const displayed = creating || editing ? { ...configuration, environment, direction, label: name.trim() } : rev?.profile;
  const [initialConfiguration] = useState(configuration);
  const configurationChanged = JSON.stringify(configurationPayload(configuration)) !== JSON.stringify(configurationPayload(initialConfiguration));
  const base = detail?.revisions.find(
    (r) => r.revision === detail.last_converged_revision,
  );
  const dirty = Boolean(
    reason.trim() ||
    name.trim() !== (detail?.name ?? "") ||
    description.trim() !== (detail?.description ?? "") ||
    environment !== (detail?.environment ?? "") ||
    direction !== (detail?.direction ?? "business-to-client") ||
    configurationChanged,
  );
  const valid =
    (form.kind === "test" || reason.trim()) &&
    (!(creating || editing) || (environment.trim() && configuration.profile_id.trim() && configuration.timeout_profile_ref.trim() &&
      configuration.endpoint_refs.length && configuration.endpoint_refs.every(ref => ref.trim()) && configuration.bindings.some(b => b.role === (direction === "business-to-client" ? "receiver" : "caller")) &&
      configuration.bindings.filter(b => b.role === (direction === "business-to-client" ? "receiver" : "caller")).every(b => b.node_id.trim() && b.certificate_ref.trim() && b.trust_ref.trim() && b.credential_ref.trim()))) &&
    (!creating || name.trim());
  function submit() {
    if (!valid || busy) return;
    let path = root;
    let kind: string = form.kind;
    let body: Record<string, unknown> = {};
    const note = reason.trim();
    if (form.kind === "create") {
      body = {
        environment,
        direction,
        client_config: configurationPayload(displayed!),
        name: name.trim(),
        description: description.trim(),
        reason: note,
      };
    } else {
      const { detail: d, revision: r } = form;
      const connection = root + "/" + encodeURIComponent(d.id);
      const control = { control_version: d.control_version, reason: note };
      switch (form.kind) {
        case "revision":
        case "copy":
          kind = "revision";
          path = connection + "/revisions";
          body = {
            ...control,
            base_revision: Math.max(...d.revisions.map((v) => v.revision)),
            ...(form.kind === "copy"
              ? { copy_from_revision: r.revision }
              : { client_config: configurationPayload(displayed!) }),
          };
          break;
        case "discard":
          path = connection + "/revisions/" + r.revision + "/discard";
          body = control;
          break;
        case "test":
          path = connection + "/tests";
          body = { revision: r.revision };
          break;
        case "activate":
        case "restore":
          path =
            connection +
            (form.kind === "restore" ? "/restorations" : "/activations");
          body = {
            ...control,
            revision: r.revision,
            test_id: op?.test_id,
            ...(form.kind === "restore"
              ? {
                  source_revision: r.source_revision,
                  ...(d.active_operation_id
                    ? { supersedes_operation_id: d.active_operation_id }
                    : {}),
                }
              : {}),
          };
          break;
        case "resume":
        case "reconcile":
          path =
            connection +
            "/operations/" +
            encodeURIComponent(form.op!.operation_id) +
            "/" +
            form.kind;
          body = {
            reason: note,
            ...(form.kind === "resume"
              ? { operation_version: form.op!.version }
              : {}),
          };
          break;
      }
    }
    onSend({ kind, environment, path, connection: detail?.id, body });
  }
  return (
    <Dialog
      wide
      title={titles[form.kind]}
      dirty={dirty}
      busy={busy}
      onClose={onClose}
      footer={
        <Button disabled={!valid || busy} onClick={submit}>
          {busy
            ? "等待确认"
            : creating || editing || form.kind === "copy"
              ? "保存草稿"
              : titles[form.kind]}
        </Button>
      }
    >
      {catalogIssue && (creating || editing) && <p role="status" className="text-sm text-muted-foreground">{catalogIssue}。可保存草稿，节点及材料就绪后才能测试和启用。</p>}
      <fieldset className="admin-form grid min-w-0 gap-4" disabled={busy}>
        {creating ? (
          <section className="grid min-w-0 gap-4" aria-label="基本信息">
            <h3 className="font-medium">1. 基本信息</h3>
            <div className="grid gap-4">
              <Field title="环境">
                <Input value={environment} list="communication-environments" placeholder="环境标识" maxLength={128} onChange={e => setEnv(e.target.value)} />
                <datalist id="communication-environments">{catalog.environments.map(value => <option key={value} value={value} />)}</datalist>
              </Field>
              <Field title="通信方向"><SelectControl className={selectClass} value={direction} onValueChange={value => {
                setDir(value as Direction);
                setConfiguration(previous => ({ ...previous, bindings: previous.bindings.map(binding => ({ ...binding, role: value === "business-to-client" ? "receiver" : "caller" })) }));
              }}>{Object.entries(directions).map(([value, title]) => <option key={value} value={value}>{title}</option>)}</SelectControl></Field>
            </div>
            <Field title="连接名称">
              <Input
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Field title="说明">
              <Textarea
                maxLength={500}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </Field>
          </section>
        ) : (
          <p className="text-sm">
            {name} · {environment} · {directions[direction]} ·{" "}
            {version(rev?.revision)}
          </p>
        )}
        {(creating || editing) && displayed && <section className="grid min-w-0 gap-4 border-t pt-4" aria-label="Client 配置">
          <h3 className="font-medium">2. Client 连接</h3>
          <ConfigurationFields profile={displayed} catalog={catalog} protectedClients={base?.profile.bindings} onChange={next => setConfiguration({ ...next, label: configuration.label, environment: configuration.environment, direction: configuration.direction })} />
        </section>}
        {!creating && !editing && displayed && <ProfileView profile={displayed} />}
        {(displayed && ["revision", "copy", "activate", "restore"].includes(form.kind)) && <section className="grid min-w-0 gap-3 border-t pt-4" aria-label="确认差异">
          <h3 className="font-medium">确认差异</h3>
          {displayed ? <Diff before={editing ? rev?.profile : base?.profile} after={displayed} /> : null}
        </section>}
        {(form.kind === "activate" || form.kind === "restore") && (
          <p className="text-sm">
            最近一致版本 {version(detail?.last_converged_revision)} →{" "}
            {version(rev?.revision)}。测试 {op?.test_id} 有效至{" "}
            {time(op?.valid_until)}
            。
          </p>
        )}
        {form.kind === "copy" && (
          <p className="text-sm">
            将 {version(rev?.revision)} 复制为新草稿，恢复前需要重新测试。
          </p>
        )}
        {form.kind === "reconcile" && (
          <p className="text-sm">
            查询操作 {op?.operation_id} 的真实执行结果。
          </p>
        )}
        {form.kind === "resume" && (
          <p className="text-sm">
            继续操作 {op?.operation_id} 中已确认尚未执行的节点。
          </p>
        )}
        {form.kind !== "test" && (
          <Field title="变更原因">
            <Textarea
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={busy}
            />
          </Field>
        )}
      </fieldset>
      {feedback}
    </Dialog>
  );
}
