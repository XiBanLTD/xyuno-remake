import { SelectControl } from '../select-control'
import { useState } from "react";
import { GuardedDialog as Dialog } from "@/components/shared/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Diff, Field, ProfileView, selectClass } from "./views";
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
const titles: Record<Form["kind"], string> = {
  create: "登记通信连接",
  revision: "编辑草稿",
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
  busy,
  feedback,
  onClose,
  onSend,
}: {
  form: Form;
  catalog: Catalog;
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
  const [profileId, setProfile] = useState(rev?.profile_id ?? "");
  const [name, setName] = useState(detail?.name ?? "");
  const [description, setDescription] = useState(detail?.description ?? "");
  const [reason, setReason] = useState("");
  const profiles = catalog.profiles.filter(
    (p) => p.environment === environment && p.direction === direction,
  );
  const profile = profiles.find((p) => p.profile_id === profileId);
  const displayed = creating || editing ? profile : rev?.profile;
  const base = detail?.revisions.find(
    (r) => r.revision === detail.last_converged_revision,
  );
  const dirty = Boolean(
    reason.trim() ||
    name.trim() !== (detail?.name ?? "") ||
    description.trim() !== (detail?.description ?? "") ||
    environment !== (detail?.environment ?? "") ||
    direction !== (detail?.direction ?? "business-to-client") ||
    profileId !== (rev?.profile_id ?? ""),
  );
  const valid =
    (form.kind === "test" || reason.trim()) &&
    (!(creating || editing) || profile) &&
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
        profile_id: profileId,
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
              : { profile_id: profileId }),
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
      <fieldset className="admin-form grid min-w-0 gap-4" disabled={busy}>
        {creating ? (
          <>
            <div className="grid gap-3">
              <Field title="环境">
                <SelectControl
                  className={selectClass}
                  value={environment}
                  onValueChange={(e) => {
                    setEnv(e);
                    setProfile("");
                  }}
                >
                  <option value="">选择环境</option>
                  {catalog.environments.map((e) => (
                    <option key={e}>{e}</option>
                  ))}
                </SelectControl>
              </Field>
              <Field title="方向">
                <SelectControl
                  className={selectClass}
                  value={direction}
                  onValueChange={(e) => {
                    setDir(e as Direction);
                    setProfile("");
                  }}
                >
                  {Object.entries(directions).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </SelectControl>
              </Field>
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
          </>
        ) : (
          <p className="text-sm">
            {name} · {environment} · {directions[direction]} ·{" "}
            {version(rev?.revision)}
          </p>
        )}
        {(creating || editing) && (
          <Field title="登记的端点、节点与材料组合">
            <SelectControl
              className={selectClass}
              value={profileId}
              onValueChange={(e) => setProfile(e)}
            >
              <option value="">选择配置组合</option>
              {profiles.map((p) => (
                <option key={p.profile_id} value={p.profile_id}>
                  {p.label} · {p.profile_id}
                </option>
              ))}
            </SelectControl>
          </Field>
        )}
        {displayed && <ProfileView profile={displayed} />}
        {displayed &&
          ["create", "revision", "copy", "activate", "restore"].includes(
            form.kind,
          ) && (
            <Diff
              before={editing ? rev?.profile : base?.profile}
              after={displayed}
            />
          )}
        {(form.kind === "activate" || form.kind === "restore") && (
          <p className="text-sm">
            最近一致版本 {version(detail?.last_converged_revision)} →{" "}
            {version(rev?.revision)}。测试 {op?.test_id} 有效至{" "}
            {time(op?.valid_until)}
            。节点加载新配置后，须经全部节点验证并重新准入。切换期间，新请求可能短暂收到
            HTTP 503。已开始的请求继续使用原连接。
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
