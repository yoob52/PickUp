-- 013: 桌面 AI 助手配置（仅本机；API Key 只保存 main 加密后的密文，不进同步队列）

CREATE TABLE IF NOT EXISTS ai_config (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  provider TEXT NOT NULL DEFAULT 'deepseek'
    CHECK (provider IN ('deepseek', 'qwen', 'kimi', 'openai', 'anthropic', 'gemini', 'ollama', 'custom')),
  api_format TEXT NOT NULL DEFAULT 'openai' CHECK (api_format IN ('openai', 'anthropic', 'gemini')),
  base_url TEXT NOT NULL DEFAULT 'https://api.deepseek.com/v1',
  model TEXT NOT NULL DEFAULT 'deepseek-chat',
  key_enc TEXT NOT NULL DEFAULT '',
  key_hint TEXT NOT NULL DEFAULT '',
  report_style TEXT NOT NULL DEFAULT 'zhStandup'
    CHECK (report_style IN ('zhStandup', 'zhBrief', 'enStandup')),
  auto_generate INTEGER NOT NULL DEFAULT 0 CHECK (auto_generate IN (0, 1)),
  updated_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO ai_config(singleton) VALUES (1);
