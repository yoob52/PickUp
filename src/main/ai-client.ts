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

const ANTHROPIC_VERSION = "2023-06-01";

function trimSlash(url: string): string {
  return url.trim().replace(/\/+$/, "");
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

/** 单次请求，不自动重试：失败直接呈现给用户，由用户决定是否重新生成。 */
export async function chat(
  fetchImpl: FetchLike,
  req: ChatRequest,
  timeoutMs = 60_000,
): Promise<string> {
  const { url, init } = buildChatRequest(req);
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
    const detail = providerDetail(body, req.apiKey);
    throw new AiRequestError(
      detail
        ? `${statusMessage(response.status)}服务返回：${detail}`
        : statusMessage(response.status),
      response.status === 429 || response.status >= 500,
    );
  }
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
  if (text === null)
    throw new AiRequestError(
      "AI 服务返回的内容不是所选接口格式，请确认接口格式与地址。",
      false,
    );
  return text;
}
