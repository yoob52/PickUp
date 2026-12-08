import { z } from "zod";

/**
 * 主流对话接口格式；DeepSeek、通义千问、Kimi、Ollama 等走 OpenAI 兼容的
 * Chat Completions，OpenAI 官方及支持 /responses 的网关可用 Responses。
 */
export const aiApiFormatSchema = z.enum([
  "openai",
  "openaiResponses",
  "anthropic",
  "gemini",
]);
export type AiApiFormat = z.infer<typeof aiApiFormatSchema>;

export const AI_API_FORMAT_LABEL: Record<AiApiFormat, string> = {
  openai: "OpenAI 兼容（Chat Completions）",
  openaiResponses: "OpenAI Responses",
  anthropic: "Anthropic Messages",
  gemini: "Google Gemini",
};

export const aiProviderSchema = z.enum([
  "deepseek",
  "qwen",
  "kimi",
  "openai",
  "anthropic",
  "gemini",
  "ollama",
  "custom",
]);
export type AiProvider = z.infer<typeof aiProviderSchema>;

export type AiProviderPreset = {
  id: AiProvider;
  label: string;
  apiFormat: AiApiFormat;
  baseUrl: string;
  model: string;
  needsKey: boolean;
};

/** 预设只用于填充表单；保存后以用户实际填写的格式、地址和模型为准。 */
export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    apiFormat: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    needsKey: true,
  },
  {
    id: "qwen",
    label: "通义千问",
    apiFormat: "openai",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus",
    needsKey: true,
  },
  {
    id: "kimi",
    label: "Kimi",
    apiFormat: "openai",
    baseUrl: "https://api.moonshot.cn/v1",
    model: "moonshot-v1-8k",
    needsKey: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    apiFormat: "openaiResponses",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4o-mini",
    needsKey: true,
  },
  {
    id: "anthropic",
    label: "Anthropic Claude",
    apiFormat: "anthropic",
    baseUrl: "https://api.anthropic.com",
    model: "claude-3-5-haiku-latest",
    needsKey: true,
  },
  {
    id: "gemini",
    label: "Google Gemini",
    apiFormat: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com",
    model: "gemini-2.0-flash",
    needsKey: true,
  },
  {
    id: "ollama",
    label: "本机 Ollama",
    apiFormat: "openai",
    baseUrl: "http://localhost:11434/v1",
    model: "qwen2.5:7b",
    needsKey: false,
  },
  {
    id: "custom",
    label: "自定义",
    apiFormat: "openai",
    baseUrl: "",
    model: "",
    needsKey: false,
  },
];

export function aiProviderPreset(id: AiProvider): AiProviderPreset {
  return AI_PROVIDER_PRESETS.find((preset) => preset.id === id)!;
}

export const aiReportStyleSchema = z.enum([
  "zhStandup",
  "zhBrief",
  "enStandup",
]);
export type AiReportStyle = z.infer<typeof aiReportStyleSchema>;

export const AI_REPORT_STYLE_LABEL: Record<AiReportStyle, string> = {
  zhStandup: "中文 · 昨天 / 今天 / 阻塞",
  zhBrief: "中文 · 一段话简报",
  enStandup: "English · Yesterday / Today / Blockers",
};

export type AiConfig = {
  enabled: boolean;
  /** 地址与模型均已填写，且需要密钥的服务已保存密钥。 */
  configured: boolean;
  provider: AiProvider;
  apiFormat: AiApiFormat;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  keyHint: string;
  reportStyle: AiReportStyle;
  autoGenerate: boolean;
  updatedAt: number;
};

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "[::1]" ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname)
  );
}

const baseUrlSchema = z
  .string()
  .trim()
  .max(500)
  .refine((value) => {
    if (!value) return true;
    try {
      const url = new URL(value);
      return (
        (url.protocol === "https:" ||
          (url.protocol === "http:" && isLoopbackHost(url.hostname))) &&
        !url.username &&
        !url.password &&
        !url.search &&
        !url.hash
      );
    } catch {
      return false;
    }
  }, "接口地址需为 https 网址（本机服务可用 http），且不含账号、查询参数或锚点。");
const modelSchema = z.string().trim().max(200);
const apiKeySchema = z.string().trim().min(1).max(1000);

export const aiInputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("getConfig") }).strict(),
  z
    .object({
      action: z.literal("saveConfig"),
      enabled: z.boolean().optional(),
      provider: aiProviderSchema.optional(),
      apiFormat: aiApiFormatSchema.optional(),
      baseUrl: baseUrlSchema.optional(),
      model: modelSchema.optional(),
      apiKey: apiKeySchema.optional(),
      clearKey: z.literal(true).optional(),
      reportStyle: aiReportStyleSchema.optional(),
      autoGenerate: z.boolean().optional(),
    })
    .strict(),
  z.object({ action: z.literal("testConnection") }).strict(),
  z.object({ action: z.literal("listModels") }).strict(),
  z.object({ action: z.literal("generateStandup") }).strict(),
  z
    .object({
      action: z.literal("copyStandup"),
      text: z.string().trim().min(1).max(8000),
    })
    .strict(),
]);
export type AiInput = z.infer<typeof aiInputSchema>;

export type AiStandup = {
  text: string;
  model: string;
  latencyMs: number;
  generatedAt: number;
  dayKey: string;
  completedCount: number;
  unfinishedCount: number;
};

export type AiReply =
  | { action: "getConfig"; config: AiConfig }
  | { action: "saveConfig"; config: AiConfig }
  | { action: "testConnection"; model: string; latencyMs: number }
  | { action: "listModels"; models: string[] }
  | { action: "generateStandup"; standup: AiStandup }
  | { action: "copyStandup" };

type AiSavePatch = Omit<
  Extract<AiInput, { action: "saveConfig" }>,
  "action" | "apiKey"
>;

/** main → worker：密钥只以 main 加密后的密文进入 worker。 */
export type WorkerAiRequest =
  | { action: "getConfig" }
  | {
      action: "saveConfig";
      patch: AiSavePatch;
      encryptedKey?: string;
      keyHint?: string;
    }
  | { action: "getCredentials" };

export type AiCredentials = { config: AiConfig; encryptedKey: string };

export type WorkerAiReply =
  | { action: "getConfig"; config: AiConfig }
  | { action: "saveConfig"; config: AiConfig }
  | { action: "getCredentials"; credentials: AiCredentials };
