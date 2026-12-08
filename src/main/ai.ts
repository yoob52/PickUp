import type { Result } from "../shared/contracts";
import type { DailyReview } from "../shared/contracts";
import {
  aiProviderPreset,
  type AiConfig,
  type AiInput,
  type AiReply,
  type WorkerAiReply,
} from "../shared/ai-contracts";
import { buildStandupPrompt } from "../shared/ai-standup";
import { localDayRangeUtc } from "../shared/local-date";
import type { StoreSender } from "../shared/api-registry";
import {
  AiIncompleteError,
  AiRequestError,
  chat,
  listModels,
  type FetchLike,
} from "./ai-client";
import { decryptSecret, encryptSecret, maskSecret } from "./local-secret";

const KEY_LABEL = "AI API Key";
const STANDUP_MAX_TOKENS = 2048;

function failure(
  code: "VALIDATION_ERROR" | "SYSTEM_SETTING_ERROR",
  message: string,
  retryable = false,
): Result<never> {
  return { ok: false, code, message, retryable };
}

function fromRequestError(error: unknown): Result<never> {
  if (error instanceof AiRequestError)
    return failure("SYSTEM_SETTING_ERROR", error.message, error.retryable);
  throw error;
}

type Target = {
  apiFormat: AiConfig["apiFormat"];
  baseUrl: string;
  model: string;
  apiKey: string;
};

/**
 * AI 请求在 main 进程通过 Electron net.fetch 发出，以便遵循系统代理；
 * renderer 只拿到结果文本，密钥只在本函数内解密使用，不写日志、不进 worker 明文。
 */
export async function handleAi(
  client: StoreSender,
  input: Exclude<AiInput, { action: "copyStandup" }>,
  fetchImpl: FetchLike,
): Promise<Result<AiReply>> {
  if (input.action === "getConfig") {
    return client.send<WorkerAiReply>({
      kind: "ai",
      payload: { action: "getConfig" },
    }) as Promise<Result<AiReply>>;
  }

  if (input.action === "saveConfig") {
    const { action: _action, apiKey, ...patch } = input;
    let encryptedKey: string | undefined;
    if (apiKey !== undefined) {
      try {
        encryptedKey = encryptSecret(apiKey, KEY_LABEL);
      } catch {
        return failure(
          "SYSTEM_SETTING_ERROR",
          "无法加密保存 AI API Key，请检查系统密钥链状态。",
        );
      }
    }
    return client.send<WorkerAiReply>({
      kind: "ai",
      payload: {
        action: "saveConfig",
        patch,
        ...(encryptedKey !== undefined
          ? { encryptedKey, keyHint: maskSecret(apiKey!) }
          : {}),
      },
    }) as Promise<Result<AiReply>>;
  }

  const credentialsResult = await client.send<WorkerAiReply>({
    kind: "ai",
    payload: { action: "getCredentials" },
  });
  if (!credentialsResult.ok) return credentialsResult;
  if (credentialsResult.value.action !== "getCredentials")
    throw new Error("unexpected-ai-reply");
  const { config, encryptedKey } = credentialsResult.value.credentials;

  let apiKey = "";
  if (encryptedKey) {
    try {
      apiKey = decryptSecret(encryptedKey, KEY_LABEL);
    } catch (error) {
      return failure(
        "SYSTEM_SETTING_ERROR",
        error instanceof Error
          ? error.message
          : "无法解密本机 AI API Key，请重新保存。",
      );
    }
  }
  const target: Target = {
    apiFormat: config.apiFormat,
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey,
  };
  if (!target.baseUrl)
    return failure("VALIDATION_ERROR", "请先填写 AI 接口地址。");
  if (!target.apiKey && aiProviderPreset(config.provider).needsKey)
    return failure("VALIDATION_ERROR", "请先填写并保存 API Key。");

  if (input.action === "listModels") {
    let models: string[];
    try {
      models = await listModels(fetchImpl, target);
    } catch (error) {
      return fromRequestError(error);
    }
    return {
      ok: true,
      value: { action: "listModels", models },
      revision: credentialsResult.revision,
    };
  }

  if (!target.model) return failure("VALIDATION_ERROR", "请先填写模型名称。");

  if (input.action === "testConnection") {
    const startedAt = Date.now();
    try {
      await chat(fetchImpl, {
        ...target,
        system: "You are a connectivity check. Reply with OK.",
        user: "ping",
        maxTokens: 32,
      });
    } catch (error) {
      // 推理模型可能在 32 个 token 内只完成推理；请求已被接受即视为连通。
      if (!(error instanceof AiIncompleteError)) return fromRequestError(error);
    }
    return {
      ok: true,
      value: {
        action: "testConnection",
        model: target.model,
        latencyMs: Date.now() - startedAt,
      },
      revision: credentialsResult.revision,
    };
  }

  if (!config.enabled)
    return failure("VALIDATION_ERROR", "请先在设置中启用 AI 助手。");
  const dayRange = localDayRangeUtc(Date.now());
  const reviewResult = await client.send<DailyReview>({
    kind: "getDailyReview",
    input: { ...dayRange, completedOffset: 0, completedLimit: 100 },
  });
  if (!reviewResult.ok) return reviewResult;
  const review = reviewResult.value;
  const prompt = buildStandupPrompt(
    {
      dayKey: review.dayKey,
      completed: review.completedToday.items,
      unfinished: review.unfinished,
      nextUp: review.nextUp,
    },
    config.reportStyle,
  );

  const startedAt = Date.now();
  let text: string;
  try {
    text = await chat(fetchImpl, {
      ...target,
      ...prompt,
      maxTokens: STANDUP_MAX_TOKENS,
    });
  } catch (error) {
    return fromRequestError(error);
  }
  if (!text)
    return failure(
      "SYSTEM_SETTING_ERROR",
      "AI 服务没有返回汇报内容，请重新生成或更换模型。",
      true,
    );
  const generatedAt = Date.now();
  return {
    ok: true,
    value: {
      action: "generateStandup",
      standup: {
        text,
        model: target.model,
        latencyMs: generatedAt - startedAt,
        generatedAt,
        dayKey: review.dayKey,
        completedCount: review.completedToday.total,
        unfinishedCount: review.unfinished.length,
      },
    },
    revision: reviewResult.revision,
  };
}
