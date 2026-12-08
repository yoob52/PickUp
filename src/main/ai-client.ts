import type { AiApiFormat } from "../shared/ai-contracts";

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export type ChatRequest = {
  apiFormat: AiApiFormat;
  baseUrl: string;
  model: string;
  apiKey: string;
  system: string;
  user: string;
  maxTokens: number;
};

export class AiRequestError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "AiRequestError";
  }
}

/** Responses 标记为 incomplete：请求已被接受，但回复被截断。 */
export class AiIncompleteError extends AiRequestError {
  constructor(reason: unknown) {
    super(
      reason === "content_filter"
        ? "AI 服务的内容过滤中断了回复，请调整任务内容后重试。"
        : "模型回复被长度上限截断，请换用其他模型后重试。",
      false,
    );
    this.name = "AiIncompleteError";
  }
}

const ANTHROPIC_VERSION = "2023-06-01";

function trimSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function responsesUrl(base: string): string {
  const root = base.replace(/\/chat\/completions$/, "");
  return root.endsWith("/responses") ? root : `${root}/responses`;
}

/**
 * 地址约定与各家官方 SDK 一致：OpenAI 兼容地址包含版本段（…/v1），
 * Anthropic 与 Gemini 可省略版本段；已带版本段或完整路径时原样拼接。
 */
export function buildChatRequest(req: ChatRequest): {
  url: string;
  init: RequestInit;
} {
  const base = trimSlash(req.baseUrl);
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  switch (req.apiFormat) {
    case "openai": {
      if (req.apiKey) headers.authorization = `Bearer ${req.apiKey}`;
      return {
        url: base.endsWith("/chat/completions")
          ? base
          : `${base}/chat/completions`,
        init: {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: req.model,
            messages: [
              { role: "system", content: req.system },
              { role: "user", content: req.user },
            ],
            temperature: 0.3,
            max_tokens: req.maxTokens,
            stream: false,
          }),
        },
      };
    }
    case "openaiResponses": {
      if (req.apiKey) headers.authorization = `Bearer ${req.apiKey}`;
      // 推理模型不接受 temperature，Responses 请求不传该参数。
      return {
        url: responsesUrl(base),
        init: {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: req.model,
            instructions: req.system,
            input: req.user,
            max_output_tokens: req.maxTokens,
            store: false,
            stream: false,
          }),
        },
      };
    }
    case "anthropic": {
      if (req.apiKey) headers["x-api-key"] = req.apiKey;
      headers["anthropic-version"] = ANTHROPIC_VERSION;
      const url = base.endsWith("/messages")
        ? base
        : /\/v\d+$/.test(base)
          ? `${base}/messages`
          : `${base}/v1/messages`;
      return {
        url,
        init: {
          method: "POST",
          headers,
          body: JSON.stringify({
            model: req.model,
            system: req.system,
            messages: [{ role: "user", content: req.user }],
            temperature: 0.3,
            max_tokens: req.maxTokens,
          }),
        },
      };
    }
    case "gemini": {
      if (req.apiKey) headers["x-goog-api-key"] = req.apiKey;
      const model = encodeURIComponent(req.model.replace(/^models\//, ""));
      const root = /\/v\d+(?:alpha|beta)?$/.test(base)
        ? base
        : `${base}/v1beta`;
      return {
        url: `${root}/models/${model}:generateContent`,
        init: {
          method: "POST",
          headers,
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: req.system }] },
            contents: [{ role: "user", parts: [{ text: req.user }] }],
            generationConfig: {
              temperature: 0.3,
              maxOutputTokens: req.maxTokens,
            },
          }),
        },
      };
    }
  }
}

export type ModelsRequest = Pick<
  ChatRequest,
  "apiFormat" | "baseUrl" | "apiKey"
>;

/** 模型列表与对话使用同一接口地址约定；地址填成完整对话路径时先去掉该路径。 */
export function buildModelsRequest(req: ModelsRequest): {
  url: string;
  init: RequestInit;
} {
  const headers: Record<string, string> = {};
  switch (req.apiFormat) {
    case "openai":
    case "openaiResponses": {
      const base = trimSlash(req.baseUrl).replace(
        /\/(?:chat\/completions|responses)$/,
        "",
      );
      if (req.apiKey) headers.authorization = `Bearer ${req.apiKey}`;
      return { url: `${base}/models`, init: { method: "GET", headers } };
    }
    case "anthropic": {
      const base = trimSlash(req.baseUrl).replace(/\/messages$/, "");
      if (req.apiKey) headers["x-api-key"] = req.apiKey;
      headers["anthropic-version"] = ANTHROPIC_VERSION;
      const root = /\/v\d+$/.test(base) ? base : `${base}/v1`;
      return {
        url: `${root}/models?limit=1000`,
        init: { method: "GET", headers },
      };
    }
    case "gemini": {
      const base = trimSlash(req.baseUrl);
      if (req.apiKey) headers["x-goog-api-key"] = req.apiKey;
      const root = /\/v\d+(?:alpha|beta)?$/.test(base)
        ? base
        : `${base}/v1beta`;
      return {
        url: `${root}/models?pageSize=1000`,
        init: { method: "GET", headers },
      };
    }
  }
}

/** 返回去重排序后的模型 ID；返回 null 表示响应不是所选接口格式。 */
export function parseModelsResponse(
  format: AiApiFormat,
  body: unknown,
): string[] | null {
  const data = body as Record<string, any> | null;
  let ids: unknown[];
  if (format === "gemini") {
    if (!Array.isArray(data?.models)) return null;
    ids = (data.models as Array<Record<string, any>>)
      .filter(
        (model) =>
          !Array.isArray(model?.supportedGenerationMethods) ||
          model.supportedGenerationMethods.includes("generateContent"),
      )
      .map((model) =>
        typeof model?.name === "string"
          ? model.name.replace(/^models\//, "")
          : null,
      );
  } else {
    if (!Array.isArray(data?.data)) return null;
    // OpenAI 兼容的 /models 不标注能力，按名称排除明显不能对话的模型。
    ids = (data.data as Array<Record<string, any>>)
      .map((model) => model?.id)
      .filter(
        (id) =>
          typeof id !== "string" ||
          !/^(?:whisper|tts|dall-e|gpt-image|omni-moderation|text-moderation)|(?:^|[-_/.])embed(?:ding)?(?:[-_/.:]|$)/i.test(
            id,
          ),
      );
  }
  return [
    ...new Set(
      ids.filter((id): id is string => typeof id === "string" && id !== ""),
    ),
  ].sort((a, b) => a.localeCompare(b));
}

type TextPart = { type?: string; text?: unknown; thought?: unknown };

function joinText(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  return (parts as TextPart[])
    .filter(
      (part) =>
        typeof part?.text === "string" &&
        (part.type === undefined || part.type === "text") &&
        part.thought !== true,
    )
    .map((part) => part.text as string)
    .join("");
}

/**
 * 取出模型回复正文；推理模型在正文前输出的 <think> 段落不作为结果。
 * 返回 null 表示响应不是所选接口格式。
 */
export function parseChatResponse(
  format: AiApiFormat,
  body: unknown,
): string | null {
  const data = body as Record<string, any> | null;
  let text = "";
  if (format === "openai") {
    if (!Array.isArray(data?.choices)) return null;
    const content = data.choices[0]?.message?.content;
    text = typeof content === "string" ? content : joinText(content);
  } else if (format === "openaiResponses") {
    if (!Array.isArray(data?.output)) return null;
    text = (data.output as Array<Record<string, any>>)
      .filter((item) => item?.type === "message" && Array.isArray(item.content))
      .flatMap((item) => item.content as TextPart[])
      .filter(
        (part) => part?.type === "output_text" && typeof part.text === "string",
      )
      .map((part) => part.text as string)
      .join("");
  } else if (format === "anthropic") {
    if (!Array.isArray(data?.content)) return null;
    text = joinText(data.content);
  } else {
    if (!Array.isArray(data?.candidates)) return null;
    text = joinText(data.candidates[0]?.content?.parts);
  }
  return text.replace(/^\s*<think>[\s\S]*?<\/think>/, "").trim();
}

function statusMessage(status: number): string {
  if (status === 401 || status === 403)
    return "API Key 无效，或无权访问该模型。";
  if (status === 404) return "接口地址或模型名称不存在，请检查接口格式与地址。";
  if (status === 429) return "请求过于频繁或账户额度不足。";
  if (status >= 500) return `AI 服务暂时不可用（HTTP ${status}）。`;
  return `AI 服务拒绝了请求（HTTP ${status}）。`;
}

function providerDetail(body: unknown, apiKey: string): string {
  const data = body as Record<string, any> | null;
  const raw =
    data?.error?.message ?? data?.message ?? data?.error ?? data?.detail;
  if (typeof raw !== "string" || !raw.trim()) return "";
  const cleaned = apiKey ? raw.split(apiKey).join("***") : raw;
  return cleaned.trim().replace(/\s+/g, " ").slice(0, 200);
}

/** 单次请求，不自动重试：失败直接呈现给用户，由用户决定是否重试。 */
async function send(
  fetchImpl: FetchLike,
  { url, init }: { url: string; init: RequestInit },
  apiKey: string,
  timeoutMs: number,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError")
      throw new AiRequestError(
        `AI 服务 ${Math.round(timeoutMs / 1000)} 秒内没有响应，请稍后重试。`,
        true,
      );
    throw new AiRequestError(
      "无法连接到 AI 服务，请检查网络、代理或接口地址。",
      true,
    );
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  if (!response.ok) {
    const detail = providerDetail(body, apiKey);
    throw new AiRequestError(
      detail
        ? `${statusMessage(response.status)}服务返回：${detail}`
        : statusMessage(response.status),
      response.status === 429 || response.status >= 500,
    );
  }
  return body;
}

const FORMAT_MISMATCH =
  "AI 服务返回的内容不是所选接口格式，请确认接口格式与地址。";

export async function chat(
  fetchImpl: FetchLike,
  req: ChatRequest,
  timeoutMs = 60_000,
): Promise<string> {
  const body = await send(
    fetchImpl,
    buildChatRequest(req),
    req.apiKey,
    timeoutMs,
  );
  const blockReason =
    req.apiFormat === "gemini"
      ? (body as { promptFeedback?: { blockReason?: unknown } } | null)
          ?.promptFeedback?.blockReason
      : undefined;
  if (typeof blockReason === "string")
    throw new AiRequestError(
      `Gemini 拒绝了这次请求（${blockReason}），请调整任务内容后重试。`,
      false,
    );
  const text = body === null ? null : parseChatResponse(req.apiFormat, body);
  if (text === null) throw new AiRequestError(FORMAT_MISMATCH, false);
  if (req.apiFormat === "openaiResponses") {
    const status = (body as { status?: unknown }).status;
    if (status === "failed") {
      const detail = providerDetail(body, req.apiKey);
      throw new AiRequestError(
        detail
          ? `AI 服务未能完成回复：${detail}`
          : "AI 服务未能完成回复，请稍后重试。",
        true,
      );
    }
    if (status === "incomplete")
      throw new AiIncompleteError(
        (body as { incomplete_details?: { reason?: unknown } | null })
          .incomplete_details?.reason,
      );
  }
  return text;
}

export async function listModels(
  fetchImpl: FetchLike,
  req: ModelsRequest,
  timeoutMs = 20_000,
): Promise<string[]> {
  const body = await send(
    fetchImpl,
    buildModelsRequest(req),
    req.apiKey,
    timeoutMs,
  );
  const models =
    body === null ? null : parseModelsResponse(req.apiFormat, body);
  if (models === null) throw new AiRequestError(FORMAT_MISMATCH, false);
  if (models.length === 0)
    throw new AiRequestError(
      "AI 服务没有返回可用模型，请手动填写模型名称。",
      false,
    );
  return models;
}
