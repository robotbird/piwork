import "server-only";
import { resolveRoleModelAccess } from "../admin/role-model-policy";
import { tokenLimitExceeded } from "../admin/role-token-policy";
import {
  getRoleTokenUsage,
  getUserRolePolicies,
} from "../db/role-policy-queries";
import { ChatbotError } from "../errors";
import {
  type ActiveModelCatalog,
  getActiveModelCatalog,
} from "./active-models";
import { preferredImageModelId } from "./image-routing";
import { AUTO_VIRTUAL_MODEL_ID, IMAGE_VIRTUAL_MODEL_ID } from "./models";

/**
 * Pure: narrows the platform catalog to what one user may use.
 *
 * - Chat models follow the role policy as before.
 * - Image entries (`piwork/image-gen/<id>`) follow the same policy by their
 *   full catalog id. They stay hidden until the user also has an authorized
 *   chat model with tool support, because image_gen is a tool that model calls.
 * - Only `piwork/auto` keeps the virtual-entry exemption: its consumption is
 *   the routed physical model, which `authorizeRoleRun` verifies.
 * - `defaultImageModelId` is recomputed from the user's own image entries, so
 *   the legacy `piwork/image-gen` entry never points at an unauthorized model.
 */
export function applyModelAccess(
  catalog: ActiveModelCatalog,
  access: { modelIds: readonly string[] }
): ActiveModelCatalog {
  const allowed = new Set(access.modelIds);
  const hasToolChatModel = catalog.models.some(
    (model) =>
      model.provider !== "piwork" &&
      model.capabilities.tools &&
      allowed.has(model.id)
  );
  const models = catalog.models.filter((model) => {
    if (model.id === AUTO_VIRTUAL_MODEL_ID) {
      return true;
    }
    if (!allowed.has(model.id)) {
      return false;
    }
    if (model.imageModelId !== undefined) {
      return hasToolChatModel;
    }
    return true;
  });
  const defaultImageModelId = preferredImageModelId(
    models.flatMap((model) =>
      model.imageModelId === undefined ? [] : [model.imageModelId]
    )
  );
  return {
    ...catalog,
    ...(defaultImageModelId
      ? {
          defaultImageModelId: `${IMAGE_VIRTUAL_MODEL_ID}/${defaultImageModelId}`,
        }
      : { defaultImageModelId: undefined }),
    models,
  };
}

export async function getUserModelCatalog(userId: string) {
  const [catalog, roles] = await Promise.all([
    getActiveModelCatalog(),
    getUserRolePolicies(userId),
  ]);
  const access = resolveRoleModelAccess(
    roles.flatMap((role) => (role.modelPolicy ? [role.modelPolicy] : [])),
    catalog.models.map((model) => model.id),
    catalog.defaultModelId
  );
  const scoped = applyModelAccess(catalog, access);
  return {
    ...scoped,
    allowSwitch: access.allowSwitch,
    defaultModelId: access.defaultModelId,
    platformModelCount: catalog.models.length,
  };
}
export async function checkUserTokenQuota(userId: string, runId?: string) {
  const roles = await getUserRolePolicies(userId);
  for (const role of roles) {
    if (!role.tokenPolicy) {
      continue;
    }
    // biome-ignore lint/performance/noAwaitInLoops: Bound DB work sequentially and stop at the first blocking policy.
    const usage = await getRoleTokenUsage(role.id, runId);
    if (tokenLimitExceeded(role.tokenPolicy, usage)) {
      if (role.tokenPolicy.action === "block") {
        throw new ChatbotError("rate_limit:chat", "Role Token quota exceeded");
      }
      console.warn("[role-quota] recorded Token limit exceeded", {
        roleId: role.id,
        runId,
      });
    }
  }
}
export async function authorizeRoleRun(
  userId: string,
  model: { provider: string; id: string },
  /**
   * 虚拟模型的实际路由目标（物理模型）。提供时改验这些候选的授权——
   * 虚拟入口本身不是消费单位，fast/quality 候选才是。
   */
  routes?: ReadonlyArray<{ provider: string; id: string }>,
  /** Image model pinned by the chat model picker for this run. */
  imageModelId?: string
) {
  const catalog = await getUserModelCatalog(userId);
  if (routes) {
    for (const route of routes) {
      if (
        !catalog.models.some(
          (item) => item.id === `${route.provider}/${route.id}`
        )
      ) {
        throw new ChatbotError("forbidden:model", "Model not authorized");
      }
    }
  } else if (
    !catalog.models.some((item) => item.id === `${model.provider}/${model.id}`)
  ) {
    throw new ChatbotError("forbidden:model", "Model not authorized");
  }
  if (
    imageModelId &&
    !catalog.models.some((item) => item.imageModelId === imageModelId)
  ) {
    throw new ChatbotError("forbidden:model", "Model not authorized");
  }
  await checkUserTokenQuota(userId);
}
