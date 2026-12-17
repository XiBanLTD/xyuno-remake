import { thinkingLevels, isTextOnlyModel } from "@xinyuzhou/contracts/model-thinking";
import { distribution, distributionBatch } from "./model-distribution.js";
import type { ModelCatalogStore } from "../ports/model-catalog.js";
import type { Principal } from "../ports/bootstrap.js";
import { ManagementFailure } from "./errors.js";
const fail = (message: string): never => {
  throw new ManagementFailure("invalid", message);
};
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : fail("请输入有效对象。");
const string = (v: unknown) =>
  typeof v === "string" && v.trim() && v.length <= 200
    ? v
    : fail("请输入有效标识。");
const strings = (v: unknown) =>
  Array.isArray(v) && v.length <= 1000
    ? v.map(string)
    : fail("请输入标识列表。");
function credentialReference(value: unknown) {
  const reference = string(value);
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9_./:-]{0,199}$/.test(reference) ||
    /^(?:bearer(?:[ :_-]|$)|sk-)/i.test(reference)
  )
    fail("请提供凭据引用，不能直接填写密钥。");
  return reference;
}
function model(value: unknown, id: string) {
  const v = object(value);
  const keys = [
    "id",
    "display_name",
    "provider_id",
    "upstream_model",
    "credential_ref",
    "provider_enabled",
    "context_tokens",
    "output_tokens",
    "capabilities",
    "thinking_levels",
    "thinking_level",
    "scopes",
    "pricing_ref",
    "guardrail_policy_ref",
  ];
  if (Object.keys(v).some((k) => !keys.includes(k)))
    fail("存在不支持的模型字段。");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(id) || id.length > 100)
    fail("模型标识无效。");
  for (const k of ["pricing_ref", "guardrail_policy_ref"])
    if (v[k] !== undefined) string(v[k]);
  if (v.id !== id) fail("公开模型 ID 不匹配。");
  if (
    id === "qwen3.7-plus" &&
    (v.provider_id !== "lingxin" || v.upstream_model !== "qwen3.7-plus")
  )
    fail("保留模型路由不可更改。");
  for (const k of [
    "display_name",
    "provider_id",
    "upstream_model",
    "credential_ref",
  ])
    string(v[k]);
  credentialReference(v.credential_ref);
  if (
    v.provider_enabled !== undefined &&
    typeof v.provider_enabled !== "boolean"
  )
    fail("供应商启用状态无效。");
  for (const k of ["context_tokens", "output_tokens"])
    if (!Number.isSafeInteger(v[k]) || Number(v[k]) <= 0)
      fail("模型上下文与输出上限无效。");
  if (
    Number(v.context_tokens) < 2048 ||
    Number(v.context_tokens) > 2000000 ||
    Number(v.output_tokens) >= Number(v.context_tokens)
  )
    fail("输出上限不得超过上下文。");
  if (!strings(v.capabilities).length) fail("请明确模型能力。");
  const thinking = strings(v.thinking_levels);
  const upstream = String(v.upstream_model).toLowerCase();
  const supported = thinkingLevels(upstream);
  if (new Set(thinking).size !== thinking.length || thinking.some(level => !supported.includes(level)))
    fail("思考档位超出上游模型能力。");
  if (v.thinking_level !== undefined && (typeof v.thinking_level !== "string" || !thinking.includes(v.thinking_level)))
    fail("所选思考档位不在模型能力中。");
  if (isTextOnlyModel(upstream) && strings(v.capabilities).some(capability => capability !== "text"))
    fail("纯文本模型仅支持文本能力。");
  if (!Array.isArray(v.scopes) || v.scopes.length > 1000)
    fail("授权范围无效。");
  for (const s of v.scopes as unknown[]) {
    const scope = object(s);
    if (
      Object.keys(scope).some(
        (k) =>
          ![
            "tenant_id",
            "configuration_ids",
            "node_ids",
            "capabilities",
          ].includes(k),
      )
    )
      fail("授权包含未知字段。");
    string(scope.tenant_id);
    strings(scope.configuration_ids);
    if (!strings(scope.node_ids).length) fail("请明确授权节点。");
    if (!strings(scope.capabilities).length) fail("请明确授权能力。");
    if (
      strings(scope.capabilities).some(
        (k) => !strings(v.capabilities).includes(k),
      )
    )
      fail("授权能力超出模型能力。");
  }
  const result = structuredClone(v);
  delete result.provider_enabled;
  return result;
}
export class ModelCatalogService {
  constructor(
    private readonly store: ModelCatalogStore,
    private readonly validateNodeGrants: (
      grants: readonly import("./model-delivery.js").ModelNodeGrant[],
    ) => Promise<void> = async () => {
      throw new ManagementFailure("unavailable", "节点授权配置不可用。");
    },
    private readonly validateReleaseReferences: (model: Readonly<Record<string, unknown>>) => Promise<import("../ports/model-catalog.js").ModelReleaseVerification | void> = async () => {
      throw new ManagementFailure("unavailable", "模型价格与安全策略权威校验未配置，不能发布。");
    },
  ) {}
  async handle(
    actor: Principal,
    method: string,
    parts: string[],
    input: unknown,
  ) {
    if (actor.role !== "superadmin")
      throw new ManagementFailure(
        "forbidden",
        "仅平台超级管理员可管理模型目录。",
      );
    if (
      (method === "GET" &&
        parts.length === 2 &&
        parts[0] === "providers" &&
        parts[1] === "list") ||
      (method === "POST" &&
        parts.length === 3 &&
        parts[0] === "providers" &&
        parts[2] === "changes")
    )
      return this.providers(actor, method, parts.slice(1), input);
    if (method === "GET") {
      if (
        parts.length === 2 &&
        parts[0] === "delivery" &&
        parts[1] === "status"
      )
        return { items: await this.store.deliveryStatus(), lease_seconds: 30 };
      if (!parts.length) return { items: await this.store.list() };
      if (parts.length !== 1)
        throw new ManagementFailure("not_found", "接口不存在。");
      const result = await this.store.read(string(parts[0]));
      if (!result) throw new ManagementFailure("not_found", "模型不存在。");
      return result;
    }
    if (method !== "POST" || parts.length !== 2) fail("使用草稿或发布操作。");
    const id = string(parts[0]),
      body = object(input);
    if (!Number.isSafeInteger(body.revision) || Number(body.revision) < 0)
      fail("revision 无效。");
    const operation = parts[1];
    if (!["draft", "publications", "rollback"].includes(operation!))
      fail("未知操作。");
    const allowed =
      operation === "draft"
        ? ["revision", "model", "reason"]
        : operation === "rollback"
          ? ["revision", "target_version", "reason"]
          : ["revision", "action", "reason"];
    if (Object.keys(body).some((k) => !allowed.includes(k)))
      fail("存在未知操作字段。");
    return {
      item: await this.store.change(
        id,
        Number(body.revision),
        async (old, versions, authority) => {
          if (operation === "draft") {
            const reason = string(body.reason);
            return {
              draftAudit: {
                actor_id: actor.id,
                reason,
                created_at: new Date().toISOString(),
              },
              item: {
                id,
                revision: (old?.revision ?? 0) + 1,
                draft: model(body.model, id),
                published_version: old?.published_version ?? 0,
                status: old?.status ?? "draft",
              },
            };
          }
          if (!old) throw new ManagementFailure("not_found", "模型不存在。");
          const reason = string(body.reason);
          let draft = old.draft;
          let action = body.action;
          if (operation === "rollback") {
            const target = versions.find(
              (v) => v.version === body.target_version,
            );
            if (!target)
              throw new ManagementFailure("not_found", "目标版本不存在。");
            draft = target.action === "publish" ? model(target.model, id) : structuredClone(target.model); // Withdrawal keeps the immutable historical payload; publish revalidates current capability.
            if (
              JSON.stringify(draft.scopes) !==
                JSON.stringify(old.draft.scopes) ||
              draft.credential_ref !== old.draft.credential_ref ||
              draft.provider_id !== old.draft.provider_id
            )
              fail("历史授权或凭据已变更，请先保存新的草稿。");
            action = target.action;
          }
          if (
            typeof action !== "string" ||
            !["publish", "disable", "emergency_disable"].includes(action)
          )
            fail("发布动作无效。");
          let verification: import("../ports/model-catalog.js").ModelReleaseVerification | void = undefined;
          if (action === "publish") {
            draft = model(draft, id);
            const provider = authority.providers.find(
              (p) => p.id === draft.provider_id,
            );
            if (
              !provider?.enabled ||
              provider.credential_ref !== draft.credential_ref
            )
              fail("供应商未登记、未启用或凭据引用不匹配，不能发布。");
            await this.validateNodeGrants(
              (
                draft.scopes as { tenant_id: string; node_ids: string[]; configuration_ids: string[]; capabilities: string[] }[]
              ).flatMap((scope) =>
                scope.node_ids.map((node_id) => ({
                  tenant_id: scope.tenant_id,
                  node_id,
                  model_id: id,
                  configuration_ids: scope.configuration_ids,
                  capabilities: scope.capabilities,
                })),
              ),
            );
            string(draft.pricing_ref);
            string(draft.guardrail_policy_ref);
            verification = await this.validateReleaseReferences(draft);
            if (!(draft.scopes as unknown[]).length) fail("请先配置授权范围。");
          }
          if (operation !== "rollback" && action !== "publish") {
            const active = versions.find(
              (v) => v.version === old.published_version,
            );
            if (!active) fail("请先发布模型再执行下架。");
            draft = active!.model;
            verification = active!.verification;
          }
          const version = old.published_version + 1;
          const release = {
            version,
            action: String(action),
            actor_id: actor.id,
            reason,
            created_at: new Date().toISOString(),
            model: structuredClone(draft),
            ...(verification ? { verification } : {}),
          };
          const previous = versions.find(
            (v) => v.version === old.published_version,
          );
          return {
            item: {
              ...old,
              revision: old.revision + 1,
              published_version: version,
              status:
                action === "publish"
                  ? "published"
                  : action === "disable"
                    ? "disabled"
                    : "emergency_disabled",
            },
            version: release,
            snapshots: (active, sequence) =>
              distribution(previous, release, active, sequence),
          };
        },
      ),
    };
  }
  private async providers(
    actor: Principal,
    method: string,
    parts: string[],
    input: unknown,
  ) {
    if (method === "GET" && parts.length === 1 && parts[0] === "list")
      return { items: await this.store.providerList() };
    if (method !== "POST" || parts.length !== 2 || parts[1] !== "changes")
      fail("供应商操作无效。");
    const id = string(parts[0]),
      body = object(input);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,99}$/.test(id))
      fail("供应商标识无效。");
    if (
      Object.keys(body).some(
        (k) =>
          ![
            "revision",
            "display_name",
            "credential_ref",
            "enabled",
            "reason",
            "affected_models",
          ].includes(k),
      )
    )
      fail("存在未知供应商字段。");
    if (!Number.isSafeInteger(body.revision) || Number(body.revision) < 0)
      fail("revision 无效。");
    const display_name = string(body.display_name),
      credential_ref = credentialReference(body.credential_ref),
      reason = string(body.reason);
    if (typeof body.enabled !== "boolean") fail("供应商启用状态无效。");
    const enabled = body.enabled as boolean;
    if (!Array.isArray(body.affected_models)) fail("影响模型清单无效。");
    const expected = (body.affected_models as unknown[])
      .map((v) => {
        const entry = object(v);
        if (
          Object.keys(entry).some((k) => !["id", "version"].includes(k)) ||
          !Number.isSafeInteger(entry.version) ||
          Number(entry.version) <= 0
        )
          fail("影响模型清单无效。");
        return JSON.stringify([string(entry.id), entry.version]);
      })
      .sort();
    if (new Set(expected).size !== expected.length) fail("影响模型重复。");
    return {
      item: await this.store.changeProvider(
        id,
        Number(body.revision),
        (old, affected) => {
          const actual = affected
            .map((v) => JSON.stringify([v.item.id, v.version.version]))
            .sort();
          if (JSON.stringify(actual) !== JSON.stringify(expected))
            throw new ManagementFailure(
              "conflict",
              "影响模型已变化，请刷新后重试。",
            );
          if (old && old.credential_ref !== credential_ref && affected.length)
            fail("请先停用供应商，再更换凭据引用。");
          if (
            !old &&
            enabled &&
            affected.some(
              (v) => v.version.model.credential_ref !== credential_ref,
            )
          )
            fail("现有发布版本凭据引用与登记不匹配。");
          const created_at = new Date().toISOString();
          const versions = enabled
            ? []
            : affected.map(({ item, version }) => ({
                item: {
                  ...item,
                  revision: item.revision + 1,
                  published_version: item.published_version + 1,
                  status: "disabled",
                },
                version: {
                  version: item.published_version + 1,
                  action: "disable",
                  actor_id: actor.id,
                  reason,
                  created_at,
                  model: structuredClone(version.model),
                  ...(version.verification ? { verification: version.verification } : {}),
                },
              }));
          return {
            provider: {
              id,
              display_name,
              credential_ref,
              enabled,
              revision: (old?.revision ?? 0) + 1,
              actor_id: actor.id,
              reason,
              created_at,
              affected_models: enabled
                ? affected.map((v) => ({
                    id: v.item.id,
                    version: v.version.version,
                    display_name: String(v.version.model.display_name),
                  }))
                : [],
            },
            versions,
            snapshots: versions.length
              ? (active, sequence) => {
                  return distributionBatch(
                    affected.map((v) => v.version),
                    active,
                    sequence,
                  );
                }
              : undefined,
          };
        },
      ),
    };
  }
}
