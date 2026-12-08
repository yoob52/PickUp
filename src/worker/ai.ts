import {
  aiProviderPreset,
  type AiApiFormat,
  type AiConfig,
  type AiProvider,
  type AiReportStyle,
  type WorkerAiReply,
  type WorkerAiRequest,
} from "../shared/ai-contracts";
import type { SqliteDatabase } from "./sqlite";

type AiConfigRow = {
  enabled: number;
  provider: AiProvider;
  api_format: AiApiFormat;
  base_url: string;
  model: string;
  key_enc: string;
  key_hint: string;
  report_style: AiReportStyle;
  auto_generate: number;
  updated_at: number;
};

function readRow(db: SqliteDatabase): AiConfigRow {
  return db
    .prepare(
      `SELECT enabled, provider, api_format, base_url, model, key_enc, key_hint,
              report_style, auto_generate, updated_at
       FROM ai_config WHERE singleton = 1`,
    )
    .get() as AiConfigRow;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

function toConfig(row: AiConfigRow): AiConfig {
  const hasKey = row.key_enc.length > 0;
  const needsKey = aiProviderPreset(row.provider).needsKey;
  return {
    enabled: row.enabled === 1,
    configured:
      row.base_url.length > 0 && row.model.length > 0 && (hasKey || !needsKey),
    provider: row.provider,
    apiFormat: row.api_format,
    baseUrl: row.base_url,
    model: row.model,
    hasKey,
    keyHint: row.key_hint,
    reportStyle: row.report_style,
    autoGenerate: row.auto_generate === 1,
    updatedAt: row.updated_at,
  };
}

/** AI 配置只属于本机：不写 revision、不进同步队列，密钥仅以 main 加密后的密文保存。 */
export function createAiService(db: SqliteDatabase) {
  function save(
    req: Extract<WorkerAiRequest, { action: "saveConfig" }>,
  ): AiConfig {
    const current = readRow(db);
    const { patch } = req;
    let keyEnc = current.key_enc;
    let keyHint = current.key_hint;
    // 密钥只发给保存它时的服务；换到其他主机必须重新填写。
    const hostChanged =
      patch.baseUrl !== undefined &&
      originOf(patch.baseUrl) !== originOf(current.base_url);
    if (patch.clearKey || hostChanged) {
      keyEnc = "";
      keyHint = "";
    }
    if (req.encryptedKey !== undefined) {
      keyEnc = req.encryptedKey;
      keyHint = req.keyHint ?? "";
    }
    db.prepare(
      `UPDATE ai_config SET
         enabled = ?, provider = ?, api_format = ?, base_url = ?, model = ?,
         key_enc = ?, key_hint = ?, report_style = ?, auto_generate = ?, updated_at = ?
       WHERE singleton = 1`,
    ).run(
      (patch.enabled ?? current.enabled === 1) ? 1 : 0,
      patch.provider ?? current.provider,
      patch.apiFormat ?? current.api_format,
      patch.baseUrl ?? current.base_url,
      patch.model ?? current.model,
      keyEnc,
      keyHint,
      patch.reportStyle ?? current.report_style,
      (patch.autoGenerate ?? current.auto_generate === 1) ? 1 : 0,
      Date.now(),
    );
    return toConfig(readRow(db));
  }

  function handle(req: WorkerAiRequest): WorkerAiReply {
    switch (req.action) {
      case "getConfig":
        return { action: "getConfig", config: toConfig(readRow(db)) };
      case "saveConfig":
        return { action: "saveConfig", config: save(req) };
      case "getCredentials": {
        const row = readRow(db);
        return {
          action: "getCredentials",
          credentials: { config: toConfig(row), encryptedKey: row.key_enc },
        };
      }
    }
  }

  return { handle };
}
