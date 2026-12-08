-- 014: AI 接口格式新增 OpenAI Responses；SQLite 不能修改 CHECK，按原结构重建 ai_config

CREATE TABLE ai_config_v14 (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  provider TEXT NOT NULL DEFAULT 'deepseek'
    CHECK (provider IN ('deepseek', 'qwen', 'kimi', 'openai', 'anthropic', 'gemini', 'ollama', 'custom')),
  api_format TEXT NOT NULL DEFAULT 'openai'
    CHECK (api_format IN ('openai', 'openaiResponses', 'anthropic', 'gemini')),
  base_url TEXT NOT NULL DEFAULT 'https://api.deepseek.com/v1',
  model TEXT NOT NULL DEFAULT 'deepseek-chat',
  key_enc TEXT NOT NULL DEFAULT '',
  key_hint TEXT NOT NULL DEFAULT '',
  report_style TEXT NOT NULL DEFAULT 'zhStandup'
    CHECK (report_style IN ('zhStandup', 'zhBrief', 'enStandup')),
  auto_generate INTEGER NOT NULL DEFAULT 0 CHECK (auto_generate IN (0, 1)),
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT INTO ai_config_v14
  SELECT singleton, enabled, provider, api_format, base_url, model, key_enc,
         key_hint, report_style, auto_generate, updated_at
  FROM ai_config;
DROP TABLE ai_config;
ALTER TABLE ai_config_v14 RENAME TO ai_config;
INSERT OR IGNORE INTO ai_config(singleton) VALUES (1);
