import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (v: string) => Buffer.from(`enc:${v}`, "utf8"),
    decryptString: (b: Buffer) => b.toString("utf8").replace(/^enc:/, ""),
  },
}));

import {
  AiRequestError,
  buildChatRequest,
  AiIncompleteError,
  chat,
  parseChatResponse,
  buildModelsRequest,
  parseModelsResponse,
  type ChatRequest,
} from "../src/main/ai-client";
import { handleAi } from "../src/main/ai";
import { aiInputSchema } from "../src/shared/ai-contracts";
import { buildStandupPrompt } from "../src/shared/ai-standup";
import type { TaskSummary } from "../src/shared/contracts";
import type { WorkerRequest } from "../src/shared/worker-protocol";
import { createAiService } from "../src/worker/ai";
import { migrateSchema } from "../src/worker/migrate";
import { MIGRATIONS } from "../src/worker/migrations";
import type { SqliteDatabase } from "../src/worker/sqlite";

const base: ChatRequest = {
  apiFormat: "openai",
  baseUrl: "https://api.deepseek.com/v1/",
  model: "deepseek-chat",
  apiKey: "sk-secret-1234",
  system: "sys",
  user: "hello",
  maxTokens: 100,
};

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function task(partial: Partial<TaskSummary>): TaskSummary {
  return {
    id: "t1",
    title: "任务",
    note: "",
    priority: null,
    etaAt: null,
    status: "done",
    waitReason: "",
    checkBackAt: null,
    createdAt: 0,
    updatedAt: 0,
    statusChangedAt: 0,
    statusRevision: 0,
    endedAt: null,
    version: 1,
    breakpointCount: 0,
    latestBreakpoint: null,
    ...partial,
  };
}

describe("AI 接口格式适配", () => {
  it("builds OpenAI-compatible chat completions requests", () => {
    const { url, init } = buildChatRequest(base);
    expect(url).toBe("https://api.deepseek.com/v1/chat/completions");
    const headers = init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer sk-secret-1234");
    const body = JSON.parse(init.body as string);
    expect(body.model).toBe("deepseek-chat");
    expect(body.messages).toEqual([
      { role: "system", content: "sys" },
      { role: "user", content: "hello" },
    ]);
    expect(
      buildChatRequest({
        ...base,
        apiKey: "",
        baseUrl: "http://localhost:11434/v1/chat/completions",
      }),
    ).toMatchObject({
      url: "http://localhost:11434/v1/chat/completions",
      init: { headers: { "content-type": "application/json" } },
    });
  });

  it("builds OpenAI Responses requests without temperature", () => {
    const { url, init } = buildChatRequest({
      ...base,
      apiFormat: "openaiResponses",
      baseUrl: "https://api.openai.com/v1/",
    });
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect((init.headers as Record<string, string>).authorization).toBe(
      "Bearer sk-secret-1234",
    );
    expect(JSON.parse(init.body as string)).toEqual({
      model: "deepseek-chat",
      instructions: "sys",
      input: "hello",
      max_output_tokens: 100,
      store: false,
      stream: false,
    });
    expect(
      buildChatRequest({
        ...base,
        apiFormat: "openaiResponses",
        baseUrl: "https://gw.example/v1/responses",
      }).url,
    ).toBe("https://gw.example/v1/responses");
    expect(
      buildChatRequest({
        ...base,
        apiFormat: "openaiResponses",
        baseUrl: "https://gw.example/v1/chat/completions",
      }).url,
    ).toBe("https://gw.example/v1/responses");
    expect(
      buildModelsRequest({
        apiFormat: "openaiResponses",
        baseUrl: "https://gw.example/v1/responses",
        apiKey: "",
      }).url,
    ).toBe("https://gw.example/v1/models");
  });

  it("rejects truncated or failed Responses replies", async () => {
    const reply = (body: unknown) => vi.fn(async () => json(200, body));
    const message = (text: string) => ({
      type: "message",
      content: [{ type: "output_text", text }],
    });
    await expect(
      chat(
        reply({
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [message("昨天\n· 发")],
        }),
        { ...base, apiFormat: "openaiResponses" },
      ),
    ).rejects.toBeInstanceOf(AiIncompleteError);
    await expect(
      chat(
        reply({
          status: "incomplete",
          incomplete_details: { reason: "content_filter" },
          output: [message("昨天")],
        }),
        { ...base, apiFormat: "openaiResponses" },
      ),
    ).rejects.toThrow("内容过滤");
    await expect(
      chat(
        reply({
          status: "failed",
          error: { message: "server_error sk-secret-1234" },
          output: [],
        }),
        { ...base, apiFormat: "openaiResponses" },
      ),
    ).rejects.toThrow("AI 服务未能完成回复：server_error ***");
    await expect(
      chat(reply({ status: "completed", output: [message("OK")] }), {
        ...base,
        apiFormat: "openaiResponses",
      }),
    ).resolves.toBe("OK");
  });

  it("reports a Responses reply cut off before any text", async () => {
    const fetchImpl = vi.fn(async () =>
      json(200, {
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        output: [{ type: "reasoning", summary: [] }],
      }),
    );
    await expect(
      chat(fetchImpl, { ...base, apiFormat: "openaiResponses" }),
    ).rejects.toThrow("长度上限");
  });

  it("builds Anthropic Messages requests with or without a version segment", () => {
    const anthropic = { ...base, apiFormat: "anthropic" as const };
    const { url, init } = buildChatRequest({
      ...anthropic,
      baseUrl: "https://api.anthropic.com",
    });
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    const headers = init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("sk-secret-1234");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    expect(headers.authorization).toBeUndefined();
    const body = JSON.parse(init.body as string);
    expect(body.system).toBe("sys");
    expect(body.messages).toEqual([{ role: "user", content: "hello" }]);
    expect(body.max_tokens).toBe(100);
    expect(
      buildChatRequest({ ...anthropic, baseUrl: "https://proxy.example/v1" })
        .url,
    ).toBe("https://proxy.example/v1/messages");
  });

  it("builds Gemini generateContent requests", () => {
    const gemini = { ...base, apiFormat: "gemini" as const };
    const { url, init } = buildChatRequest({
      ...gemini,
      baseUrl: "https://generativelanguage.googleapis.com",
      model: "models/gemini-2.0-flash",
    });
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent",
    );
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe(
      "sk-secret-1234",
    );
    expect(url).not.toContain("sk-secret");
    const body = JSON.parse(init.body as string);
    expect(body.systemInstruction.parts[0].text).toBe("sys");
    expect(body.contents[0].parts[0].text).toBe("hello");
    expect(body.generationConfig.maxOutputTokens).toBe(100);
    expect(
      buildChatRequest({
        ...gemini,
        baseUrl: "https://generativelanguage.googleapis.com/v1",
      }).url,
    ).toBe(
      "https://generativelanguage.googleapis.com/v1/models/deepseek-chat:generateContent",
    );
  });

  it("parses reply text from each format and drops reasoning blocks", () => {
    expect(
      parseChatResponse("openai", {
        choices: [{ message: { content: "<think>想一想</think>\n昨天\n· A" } }],
      }),
    ).toBe("昨天\n· A");
    expect(
      parseChatResponse("anthropic", {
        content: [
          { type: "thinking", thinking: "..." },
          { type: "text", text: "昨天" },
          { type: "text", text: "\n· A" },
        ],
      }),
    ).toBe("昨天\n· A");
    expect(
      parseChatResponse("gemini", {
        candidates: [
          {
            content: {
              parts: [{ text: "draft", thought: true }, { text: "昨天\n· A" }],
            },
          },
        ],
      }),
    ).toBe("昨天\n· A");
    expect(
      parseChatResponse("openaiResponses", {
        status: "completed",
        output: [
          { type: "reasoning", summary: [] },
          {
            type: "message",
            role: "assistant",
            content: [
              { type: "output_text", text: "昨天\n" },
              { type: "output_text", text: "· A" },
            ],
          },
        ],
      }),
    ).toBe("昨天\n· A");
    expect(parseChatResponse("openaiResponses", { choices: [] })).toBeNull();
    expect(parseChatResponse("openai", { choices: [] })).toBe("");
    expect(parseChatResponse("openai", { ok: true })).toBeNull();
    expect(parseChatResponse("anthropic", { choices: [] })).toBeNull();
    expect(parseChatResponse("gemini", { content: [] })).toBeNull();
  });

  it("reports HTTP, network and timeout failures without leaking the key", async () => {
    const unauthorized = vi.fn(async () =>
      json(401, { error: { message: "Incorrect API key sk-secret-1234" } }),
    );
    const error = await chat(unauthorized, base).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AiRequestError);
    expect((error as AiRequestError).message).toContain("API Key 无效");
    expect((error as AiRequestError).message).not.toContain("sk-secret-1234");
    expect((error as AiRequestError).retryable).toBe(false);
    expect(unauthorized).toHaveBeenCalledTimes(1);

    const limited = await chat(async () => json(429, {}), base).catch(
      (e: unknown) => e,
    );
    expect((limited as AiRequestError).retryable).toBe(true);

    await expect(
      chat(async () => {
        throw new TypeError("fetch failed");
      }, base),
    ).rejects.toThrow("无法连接到 AI 服务");

    await expect(
      chat(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(Object.assign(new Error("t"), { name: "TimeoutError" })),
            );
          }),
        base,
        20,
      ),
    ).rejects.toThrow("秒内没有响应");

    await expect(
      chat(async () => json(200, { ok: true }), base),
    ).rejects.toThrow("不是所选接口格式");
    await expect(
      chat(
        async () => json(200, { promptFeedback: { blockReason: "SAFETY" } }),
        { ...base, apiFormat: "gemini", baseUrl: "https://g.example" },
      ),
    ).rejects.toThrow("Gemini 拒绝了这次请求（SAFETY）");
  });
});

describe("模型列表", () => {
  it("builds the model list request for each format", () => {
    const openai = buildModelsRequest({
      apiFormat: "openai",
      baseUrl: "https://api.deepseek.com/v1/chat/completions",
      apiKey: "sk-1",
    });
    expect(openai.url).toBe("https://api.deepseek.com/v1/models");
    expect(openai.init.method).toBe("GET");
    expect((openai.init.headers as Record<string, string>).authorization).toBe(
      "Bearer sk-1",
    );
    const anthropic = buildModelsRequest({
      apiFormat: "anthropic",
      baseUrl: "https://api.anthropic.com",
      apiKey: "sk-2",
    });
    expect(anthropic.url).toBe(
      "https://api.anthropic.com/v1/models?limit=1000",
    );
    expect(anthropic.init.headers).toMatchObject({
      "x-api-key": "sk-2",
      "anthropic-version": "2023-06-01",
    });
    const gemini = buildModelsRequest({
      apiFormat: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/",
      apiKey: "g-3",
    });
    expect(gemini.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
    );
    expect(gemini.init.headers).toMatchObject({ "x-goog-api-key": "g-3" });
  });

  it("parses, dedupes and sorts model ids and keeps only Gemini chat models", () => {
    expect(
      parseModelsResponse("openai", {
        data: [
          { id: "qwen-plus" },
          { id: "deepseek-chat" },
          { id: "qwen-plus" },
        ],
      }),
    ).toEqual(["deepseek-chat", "qwen-plus"]);
    expect(
      parseModelsResponse("anthropic", {
        data: [{ id: "claude-3-5-haiku-latest", type: "model" }],
      }),
    ).toEqual(["claude-3-5-haiku-latest"]);
    expect(
      parseModelsResponse("gemini", {
        models: [
          {
            name: "models/gemini-2.0-flash",
            supportedGenerationMethods: ["generateContent"],
          },
          {
            name: "models/text-embedding-004",
            supportedGenerationMethods: ["embedContent"],
          },
        ],
      }),
    ).toEqual(["gemini-2.0-flash"]);
    expect(
      parseModelsResponse("openai", {
        data: [
          { id: "gpt-4o-mini" },
          { id: "text-embedding-3-small" },
          { id: "whisper-1" },
          { id: "tts-1" },
          { id: "dall-e-3" },
          { id: "omni-moderation-latest" },
          { id: "ft:gpt-4o-mini:acme:moderation-assistant" },
          { id: "nomic-embed-text:latest" },
          { id: "ft:gpt-4o-mini:acme:firmware-embedded-assistant" },
        ],
      }),
    ).toEqual([
      "ft:gpt-4o-mini:acme:firmware-embedded-assistant",
      "ft:gpt-4o-mini:acme:moderation-assistant",
      "gpt-4o-mini",
    ]);
    expect(parseModelsResponse("openai", { models: [] })).toBeNull();
    expect(parseModelsResponse("gemini", { data: [] })).toBeNull();
  });
});

describe("站会汇报提示词", () => {
  it("sends only titles, notes and breakpoints with next-up first", () => {
    const prompt = buildStandupPrompt(
      {
        dayKey: "2026-12-08",
        completed: [
          task({
            id: "d1",
            title: "发布 1.4.0",
            note: "三端安装包",
            latestBreakpoint: {
              seq: 1,
              progress: "已上传",
              nextStep: "",
              savedAt: 0,
            },
          }),
        ],
        unfinished: [
          task({
            id: "w1",
            title: "等设计稿",
            status: "waiting",
            waitReason: "设计同学休假",
          }),
          task({
            id: "n1",
            title: "AI 接口配置",
            status: "todo",
            priority: 1,
            latestBreakpoint: {
              seq: 2,
              progress: "原型已确认",
              nextStep: "写 IPC",
              savedAt: 0,
            },
          }),
        ],
        nextUp: { taskId: "n1", title: "AI 接口配置" },
      },
      "zhStandup",
    );
    expect(prompt.system).toContain("昨天");
    expect(prompt.system).toContain("阻塞");
    expect(prompt.user).toContain("今天已完成（1 项）");
    expect(prompt.user).toContain("1. 发布 1.4.0");
    expect(prompt.user).toContain("最后进展：已上传");
    expect(prompt.user).toContain(
      "1. [待处理 · 下一次开工第一件事 · P1] AI 接口配置",
    );
    expect(prompt.user).toContain("下一步：写 IPC");
    expect(prompt.user).toContain("等待原因：设计同学休假");
    expect(prompt.user).not.toContain("n1");
    expect(
      buildStandupPrompt(
        { dayKey: "2026-12-08", completed: [], unfinished: [], nextUp: null },
        "enStandup",
      ).system,
    ).toContain("Blockers");
  });
});

describe("站会汇报提示词截断", () => {
  it("keeps next-up and waiting tasks and states how many were left out", () => {
    const unfinished = Array.from({ length: 45 }, (_, i) =>
      task({ id: `u${i}`, title: `事项 ${i}` }),
    );
    unfinished[44] = task({
      id: "w",
      title: "等法务回复",
      status: "waiting",
      waitReason: "合同审批",
    });
    const prompt = buildStandupPrompt(
      {
        dayKey: "2026-12-08",
        completed: [],
        unfinished,
        nextUp: { taskId: "u43", title: "事项 43" },
      },
      "zhStandup",
    );
    expect(prompt.user).toContain("等法务回复");
    expect(prompt.user).toContain("事项 43");
    expect(prompt.user).toContain("（另有 5 项未列出）");
  });
});

describe("AI 配置与 IPC 处理", () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length)
      fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  function openService() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pickup-ai-"));
    dirs.push(dir);
    const raw = new Database(path.join(dir, "test.sqlite"));
    const db = raw as unknown as SqliteDatabase;
    migrateSchema(db);
    return { service: createAiService(db), raw };
  }

  it("persists provider settings and keeps only the encrypted key", () => {
    const { service, raw } = openService();
    const initial = service.handle({ action: "getConfig" });
    expect(initial).toMatchObject({
      config: {
        enabled: false,
        provider: "deepseek",
        apiFormat: "openai",
        configured: false,
        autoGenerate: false,
      },
    });
    service.handle({
      action: "saveConfig",
      patch: { enabled: true, provider: "anthropic", apiFormat: "anthropic" },
      encryptedKey: "safe:v1:abc",
      keyHint: "sk-a••••1234",
    });
    const saved = service.handle({ action: "getCredentials" });
    expect(saved).toMatchObject({
      credentials: {
        encryptedKey: "safe:v1:abc",
        config: {
          enabled: true,
          provider: "anthropic",
          apiFormat: "anthropic",
          hasKey: true,
          keyHint: "sk-a••••1234",
          configured: true,
        },
      },
    });
    service.handle({ action: "saveConfig", patch: { model: "claude" } });
    expect(service.handle({ action: "getCredentials" })).toMatchObject({
      credentials: { encryptedKey: "safe:v1:abc" },
    });
    const cleared = service.handle({
      action: "saveConfig",
      patch: { clearKey: true },
    });
    expect(cleared).toMatchObject({
      config: { hasKey: false, keyHint: "", configured: false },
    });
    raw.close();
  });

  it("keeps the saved config when upgrading from schema 13 and accepts Responses", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pickup-ai-"));
    dirs.push(dir);
    const raw = new Database(path.join(dir, "test.sqlite"));
    const db = raw as unknown as SqliteDatabase;
    migrateSchema(db);
    raw.exec("DROP TABLE ai_config");
    raw.exec(MIGRATIONS[12]!.sql);
    raw.exec("PRAGMA user_version = 13");
    raw.exec(
      "UPDATE ai_config SET enabled = 1, provider = 'openai', base_url = 'https://api.openai.com/v1', model = 'gpt-4o-mini', key_enc = 'enc', key_hint = 'sk-••••1234'",
    );
    migrateSchema(db);
    const service = createAiService(db);
    expect(service.handle({ action: "getConfig" })).toMatchObject({
      config: {
        enabled: true,
        provider: "openai",
        apiFormat: "openai",
        model: "gpt-4o-mini",
        hasKey: true,
      },
    });
    expect(
      service.handle({
        action: "saveConfig",
        patch: { apiFormat: "openaiResponses" },
      }),
    ).toMatchObject({ config: { apiFormat: "openaiResponses", hasKey: true } });
    raw.close();
  });

  it("drops the saved key when the endpoint moves to another host", () => {
    const { service, raw } = openService();
    service.handle({
      action: "saveConfig",
      patch: { enabled: true },
      encryptedKey: "safe:v1:abc",
      keyHint: "sk-a••••1234",
    });
    service.handle({
      action: "saveConfig",
      patch: { baseUrl: "https://api.deepseek.com/beta" },
    });
    expect(service.handle({ action: "getCredentials" })).toMatchObject({
      credentials: { encryptedKey: "safe:v1:abc" },
    });
    service.handle({
      action: "saveConfig",
      patch: { baseUrl: "https://proxy.example/v1" },
    });
    expect(service.handle({ action: "getCredentials" })).toMatchObject({
      credentials: {
        encryptedKey: "",
        config: { hasKey: false, keyHint: "" },
      },
    });
    raw.close();
  });

  it("rejects base URLs with credentials or query strings at the IPC boundary", () => {
    for (const baseUrl of [
      "ftp://example.com",
      "https://user:pass@example.com/v1",
      "https://example.com/v1?key=1",
      "http://api.example.com/v1",
      "http://192.168.1.5:11434/v1",
    ]) {
      expect(
        aiInputSchema.safeParse({ action: "saveConfig", baseUrl }).success,
      ).toBe(false);
    }
    expect(
      aiInputSchema.safeParse({
        action: "saveConfig",
        baseUrl: "http://localhost:11434/v1",
      }).success,
    ).toBe(true);
    expect(
      aiInputSchema.safeParse({
        action: "saveConfig",
        baseUrl: "http://127.0.0.1:8080/v1",
      }).success,
    ).toBe(true);
  });

  it("encrypts on save and generates a standup with the decrypted key", async () => {
    const { service, raw } = openService();
    const requests: WorkerRequest[] = [];
    const client = {
      async send(request: WorkerRequest) {
        requests.push(request);
        if (request.kind === "ai")
          return {
            ok: true,
            value: service.handle(request.payload),
            revision: 3,
          };
        if (request.kind === "getDailyReview")
          return {
            ok: true,
            revision: 4,
            value: {
              dayKey: request.input.dayKey,
              startUtc: request.input.startUtc,
              endUtc: request.input.endUtc,
              currentTask: null,
              completedToday: {
                items: [task({ title: "发布 1.4.0" })],
                total: 1,
                offset: 0,
                limit: 100,
                hasMore: false,
              },
              unfinished: [task({ id: "u", title: "写测试", status: "todo" })],
              counts: {},
              nextUp: null,
              nextUpVersion: 0,
            },
          };
        throw new Error(`unexpected ${request.kind}`);
      },
    };
    const fetchImpl = vi.fn(async () =>
      json(200, { choices: [{ message: { content: "昨天\n· 发布 1.4.0" } }] }),
    );

    const notEnabled = await handleAi(
      client as never,
      { action: "generateStandup" },
      fetchImpl,
    );
    expect(notEnabled).toMatchObject({ ok: false, code: "VALIDATION_ERROR" });

    const saved = await handleAi(
      client as never,
      { action: "saveConfig", enabled: true, apiKey: "sk-secret-1234" },
      fetchImpl,
    );
    expect(saved).toMatchObject({
      ok: true,
      value: { config: { hasKey: true, keyHint: "sk-s••••1234" } },
    });
    const savePayload = requests.find(
      (r) => r.kind === "ai" && r.payload.action === "saveConfig",
    );
    expect(JSON.stringify(savePayload)).not.toContain('"sk-secret-1234"');

    const result = await handleAi(
      client as never,
      { action: "generateStandup" },
      fetchImpl,
    );
    expect(result).toMatchObject({
      ok: true,
      value: {
        standup: {
          text: "昨天\n· 发布 1.4.0",
          model: "deepseek-chat",
          completedCount: 1,
          unfinishedCount: 1,
        },
      },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("https://api.deepseek.com/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe(
      "Bearer sk-secret-1234",
    );
    expect(init.body as string).toContain("发布 1.4.0");

    fetchImpl.mockImplementationOnce(async () =>
      json(200, {
        data: [{ id: "deepseek-reasoner" }, { id: "deepseek-chat" }],
      }),
    );
    expect(
      await handleAi(client as never, { action: "listModels" }, fetchImpl),
    ).toMatchObject({
      ok: true,
      value: { models: ["deepseek-chat", "deepseek-reasoner"] },
    });
    const [modelsUrl, modelsInit] = fetchImpl.mock.calls[1] as unknown as [
      string,
      RequestInit,
    ];
    expect(modelsUrl).toBe("https://api.deepseek.com/v1/models");
    expect((modelsInit.headers as Record<string, string>).authorization).toBe(
      "Bearer sk-secret-1234",
    );

    fetchImpl.mockImplementationOnce(async () => json(200, { data: [] }));
    expect(
      await handleAi(client as never, { action: "listModels" }, fetchImpl),
    ).toMatchObject({
      ok: false,
      message: expect.stringContaining("手动填写"),
    });
    raw.close();
  });
});
