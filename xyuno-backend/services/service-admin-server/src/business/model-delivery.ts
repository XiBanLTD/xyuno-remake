import { createHash } from "node:crypto";
import type {
  ModelDeliveryStore,
  ModelNode,
  Receipt,
} from "../ports/model-delivery.js";
import { ManagementFailure } from "./errors.js";

export type ModelNodeGrant = ModelNode & {
  model_id: string;
  configuration_ids: string[];
  capabilities: string[];
};
type RegisteredNode = ModelNode & {
  token_sha256: string;
  model_grants?: Omit<ModelNodeGrant, keyof ModelNode>[];
};
const validId = (v: unknown): v is string =>
  typeof v === "string" && !!v.trim() && v.length <= 200;
const validIds = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length <= 1000 &&
  v.every(validId) &&
  new Set(v).size === v.length;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function validGrant(
  value: unknown,
): value is Omit<ModelNodeGrant, keyof ModelNode> {
  return (
    record(value) &&
    Object.keys(value).length === 3 &&
    Object.keys(value).every((key) =>
      ["model_id", "configuration_ids", "capabilities"].includes(key),
    ) &&
    validId(value.model_id) &&
    validIds(value.configuration_ids) &&
    validIds(value.capabilities) &&
    value.capabilities.length > 0
  );
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const digest = /^[a-f0-9]{64}$/;

/** One validated registry snapshot per operation; never return credentials in errors. */
async function registeredModelNodes(
  registry: () => Promise<unknown>,
): Promise<RegisteredNode[]> {
  try {
    const nodes = await registry();
    if (!Array.isArray(nodes)) throw Error();
    const identities = new Set<string>();
    const hashes = new Set<string>();
    for (const node of nodes) {
      if (!node || typeof node !== "object") throw Error();
      const { tenant_id, node_id, token_sha256 } = node;
      const identity = JSON.stringify([tenant_id, node_id]);
      if (
        ![tenant_id, node_id].every(
          (v) => typeof v === "string" && v.trim() && v.length <= 200,
        ) ||
        typeof token_sha256 !== "string" ||
        !digest.test(token_sha256) ||
        hashes.has(token_sha256) ||
        identities.has(identity)
      )
        throw Error();
      if (
        node.model_grants !== undefined &&
        (!Array.isArray(node.model_grants) ||
          !node.model_grants.every(validGrant))
      )
        throw Error();
      identities.add(identity);
      hashes.add(token_sha256);
    }
    return nodes;
  } catch {
    throw new ManagementFailure("unavailable", "节点授权配置不可用。");
  }
}

function validateGrants(
  nodes: RegisteredNode[],
  grants: readonly ModelNodeGrant[],
) {
  for (const request of grants) {
    const node = nodes.find(
      (n) => n.tenant_id === request.tenant_id && n.node_id === request.node_id,
    );
    if (!node)
      throw new ManagementFailure("invalid", "授权节点未注册于指定租户。");
    const configurations = request.configuration_ids.length
      ? request.configuration_ids
      : [null];
    if (
      !configurations.every((configuration) =>
        node.model_grants?.some(
          (g) =>
            g.model_id === request.model_id &&
            request.capabilities.every((c) => g.capabilities.includes(c)) &&
            (g.configuration_ids.length === 0 ||
              (configuration !== null &&
                g.configuration_ids.includes(configuration))),
        ),
      )
    )
      throw new ManagementFailure("invalid", "模型授权超出节点权限。");
  }
}
export function createModelNodeGrantValidator(
  registry: () => Promise<unknown>,
) {
  return async (grants: readonly ModelNodeGrant[]): Promise<void> =>
    validateGrants(await registeredModelNodes(registry), grants);
}

export class ModelDelivery {
  constructor(
    private readonly store: ModelDeliveryStore,
    private readonly registry: () => Promise<unknown>,
  ) {}

  async authenticate(authorization?: string): Promise<ModelNode> {
    const token = /^Bearer ([!-~]{32,512})$/.exec(authorization ?? "")?.[1];
    const denied = new ManagementFailure("unauthorized", "节点认证失败。");
    if (!token) throw denied;
    const hash = createHash("sha256").update(token).digest("hex");
    const nodes = await registeredModelNodes(this.registry);
    const match = nodes.find((node) => hash === node.token_sha256);
    if (!match) throw denied;
    return { tenant_id: match.tenant_id, node_id: match.node_id };
  }

  async latest(node: ModelNode) {
    return { event: await this.store.latest(node) };
  }

  async snapshot(node: ModelNode, id: string) {
    const payload = uuid.test(id) ? await this.store.snapshot(node, id) : null;
    if (!payload)
      throw new ManagementFailure("not_found", "快照不存在或已更新。");
    await this.authorizePayload(node, payload, "not_found");
    return { payload };
  }

  private async authorizePayload(
    node: ModelNode,
    payload: string,
    boundary: "not_found" | "conflict" = "conflict",
  ) {
    const denied = () =>
      new ManagementFailure(
        boundary,
        boundary === "not_found"
          ? "快照不存在或已更新。"
          : "回执与当前目标不匹配。",
      );
    const snapshot: {
      tenant_id: string;
      node_id: string;
      models: {
        id: string;
        permissions: { configuration_ids: string[]; capabilities: string[] }[];
      }[];
    } = JSON.parse(payload);
    if (
      snapshot.tenant_id !== node.tenant_id ||
      snapshot.node_id !== node.node_id
    )
      throw denied();
    const grants = snapshot.models.flatMap((model) =>
      model.permissions.map((permission) => ({
        ...node,
        model_id: model.id,
        configuration_ids: permission.configuration_ids,
        capabilities: permission.capabilities,
      })),
    );
    const nodes = await registeredModelNodes(this.registry);
    try {
      validateGrants(nodes, grants);
    } catch (error) {
      if (error instanceof ManagementFailure)
        throw new ManagementFailure(
          boundary,
          boundary === "not_found"
            ? "快照不存在或已更新。"
            : "回执与当前目标不匹配。",
        );
      throw error;
    }
  }

  async acknowledge(node: ModelNode, body: unknown, failure = false) {
    const r = body as Receipt;
    if (
      !r ||
      Object.keys(r).length !== (failure ? 4 : 3) ||
      typeof r.event_id !== "string" ||
      !uuid.test(r.event_id) ||
      typeof r.sequence !== "string" ||
      !/^[1-9]\d{0,18}$/.test(r.sequence) ||
      typeof r.digest !== "string" ||
      !digest.test(r.digest)
    )
      throw new ManagementFailure("invalid", "回执格式错误。");
    const code = (body as Receipt & { code?: string }).code;
    if (
      failure &&
      !["digest_conflict", "invalid_snapshot", "apply_failed"].includes(
        code ?? "",
      )
    )
      throw new ManagementFailure("invalid", "失败码无效。");
    if (!failure) {
      const payload = await this.store.snapshot(node, r.event_id);
      if (!payload)
        throw new ManagementFailure("conflict", "回执与当前目标不匹配。");
      await this.authorizePayload(node, payload);
    }
    const result = failure
      ? await this.store.failure(node, r, code!)
      : await this.store.acknowledge(node, r);
    if (!result)
      throw new ManagementFailure("conflict", "回执与当前目标不匹配。");
    return failure ? { ok: true } : { ok: true, lease_expires_at: result };
  }
}
