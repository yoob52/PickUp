import { useEffect, useState } from "react";
import { List, RefreshCw, Shield, Sparkles } from "lucide-react";
import {
  AI_API_FORMAT_LABEL,
  AI_PROVIDER_PRESETS,
  AI_REPORT_STYLE_LABEL,
  aiInputSchema,
  aiProviderPreset,
  type AiApiFormat,
  type AiConfig,
  type AiInput,
  type AiProvider,
  type AiReportStyle,
} from "../../../shared/ai-contracts";
import { Button } from "../ui/primitives";

const MANUAL_MODEL = "__manual__";

type SavePatch = Omit<Extract<AiInput, { action: "saveConfig" }>, "action">;

type Props = {
  onNotice: (text: string, tone?: "ok" | "error") => void;
};

function badgeText(config: AiConfig | null): string {
  if (!config?.enabled) return "未启用";
  if (!config.configured) return "待配置";
  return `已配置 · ${aiProviderPreset(config.provider).label}`;
}

export function AiSettingsCard({ onNotice }: Props) {
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [baseUrlDraft, setBaseUrlDraft] = useState("");
  const [modelDraft, setModelDraft] = useState("");
  const [keyDraft, setKeyDraft] = useState("");
  const [editingKey, setEditingKey] = useState(false);
  const [testResult, setTestResult] = useState("");
  const [models, setModels] = useState<string[] | null>(null);
  const [manualModel, setManualModel] = useState(false);

  function applyConfig(next: AiConfig) {
    setConfig(next);
    setBaseUrlDraft(next.baseUrl);
    setModelDraft(next.model);
  }

  useEffect(() => {
    void window.pickup.ai({ action: "getConfig" }).then((res) => {
      if (res.ok && res.value.action === "getConfig")
        applyConfig(res.value.config);
      else if (!res.ok) setError(res.message);
    });
  }, []);

  async function save(patch: SavePatch, successMsg?: string): Promise<boolean> {
    const input = { action: "saveConfig" as const, ...patch };
    const parsed = aiInputSchema.safeParse(input);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "填写内容不符合要求。");
      return false;
    }
    setBusy(true);
    setError("");
    try {
      const res = await window.pickup.ai(parsed.data);
      if (!res.ok || res.value.action !== "saveConfig") {
        const msg = !res.ok ? res.message : "保存 AI 配置失败。";
        setError(msg);
        onNotice(msg, "error");
        return false;
      }
      applyConfig(res.value.config);
      setTestResult("");
      if (
        patch.provider !== undefined ||
        patch.apiFormat !== undefined ||
        patch.baseUrl !== undefined ||
        patch.apiKey !== undefined ||
        patch.clearKey
      )
        setModels(null);
      if (patch.model !== undefined) setManualModel(false);
      if (successMsg) onNotice(successMsg);
      return true;
    } finally {
      setBusy(false);
    }
  }

  function chooseProvider(provider: AiProvider) {
    const preset = aiProviderPreset(provider);
    void save(
      provider === "custom"
        ? { provider }
        : {
            provider,
            apiFormat: preset.apiFormat,
            baseUrl: preset.baseUrl,
            model: preset.model,
          },
    );
  }

  async function saveKey() {
    const ok = await save({ apiKey: keyDraft }, "API Key 已加密保存在本机。");
    if (ok) {
      setKeyDraft("");
      setEditingKey(false);
    }
  }

  async function fetchModels() {
    setBusy(true);
    setError("");
    try {
      const res = await window.pickup.ai({ action: "listModels" });
      if (!res.ok || res.value.action !== "listModels") {
        setError(!res.ok ? res.message : "获取模型列表失败。");
        return;
      }
      setModels(res.value.models);
      setManualModel(false);
      onNotice(`已获取 ${res.value.models.length} 个模型。`);
    } finally {
      setBusy(false);
    }
  }

  async function testConnection() {
    setBusy(true);
    setError("");
    setTestResult("");
    try {
      const res = await window.pickup.ai({ action: "testConnection" });
      if (!res.ok || res.value.action !== "testConnection") {
        setError(!res.ok ? res.message : "连接测试失败。");
        return;
      }
      setTestResult(
        `连接成功 · ${res.value.model} · 响应 ${(res.value.latencyMs / 1000).toFixed(1)} 秒`,
      );
    } finally {
      setBusy(false);
    }
  }

  const preset = config ? aiProviderPreset(config.provider) : null;
  const showKeyInput = editingKey || !config?.hasKey;
  const canListModels =
    !!config?.baseUrl &&
    baseUrlDraft.trim() === config.baseUrl &&
    (config.hasKey || preset?.needsKey === false);

  return (
    <article
      className={
        config?.enabled ? "integration-card enabled" : "integration-card"
      }
    >
      <div className="integration-card-head">
        <div className="integration-card-title">
          <span className="integration-icon" aria-hidden="true">
            <Sparkles size={16} />
          </span>
          <div>
            <div className="integration-name-row">
              <strong>AI 助手</strong>
              <span
                className={
                  config?.enabled && config.configured
                    ? "notion-badge synced-pill"
                    : "notion-badge"
                }
              >
                {badgeText(config)}
              </span>
            </div>
            <span className="integration-desc">
              使用你自己的 API Key 或本机模型，在今日收尾生成明日站会汇报。
            </span>
          </div>
        </div>
        <button
          type="button"
          className={config?.enabled ? "toggle on" : "toggle"}
          aria-pressed={config?.enabled ?? false}
          aria-label="启用 AI 助手"
          disabled={!config || busy}
          onClick={() =>
            void save(
              { enabled: !config?.enabled },
              config?.enabled ? "已停用 AI 助手。" : "已启用 AI 助手。",
            )
          }
        />
      </div>

      {config?.enabled ? (
        <div className="integration-card-body">
          {error ? (
            <p className="field-error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="notion-field-grid">
            <div className="notion-field">
              <label htmlFor="ai-provider">服务商</label>
              <select
                id="ai-provider"
                className="notion-select"
                value={config.provider}
                disabled={busy}
                onChange={(event) =>
                  chooseProvider(event.target.value as AiProvider)
                }
              >
                {AI_PROVIDER_PRESETS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="notion-field">
              <label htmlFor="ai-format">接口格式</label>
              <select
                id="ai-format"
                className="notion-select"
                value={config.apiFormat}
                disabled={busy}
                onChange={(event) =>
                  void save({ apiFormat: event.target.value as AiApiFormat })
                }
              >
                {(Object.keys(AI_API_FORMAT_LABEL) as AiApiFormat[]).map(
                  (format) => (
                    <option key={format} value={format}>
                      {AI_API_FORMAT_LABEL[format]}
                    </option>
                  ),
                )}
              </select>
            </div>
          </div>

          <div className="notion-field">
            <label htmlFor="ai-base-url">接口地址</label>
            <input
              id="ai-base-url"
              className="notion-input"
              type="url"
              value={baseUrlDraft}
              disabled={busy}
              placeholder="https://api.example.com/v1"
              onChange={(event) => setBaseUrlDraft(event.target.value)}
              onBlur={() => {
                if (baseUrlDraft.trim() !== config.baseUrl)
                  void save({ baseUrl: baseUrlDraft });
              }}
            />
          </div>

          <div className="notion-field">
            <label htmlFor="ai-key">
              {preset?.needsKey ? "API Key" : "API Key（可选）"}
            </label>
            {showKeyInput ? (
              <div className="notion-token-row">
                <input
                  id="ai-key"
                  className="notion-input"
                  type="password"
                  autoComplete="off"
                  value={keyDraft}
                  disabled={busy}
                  placeholder="粘贴 API Key"
                  onChange={(event) => setKeyDraft(event.target.value)}
                />
                <Button
                  kind="secondary"
                  disabled={busy || !keyDraft.trim()}
                  onClick={() => void saveKey()}
                >
                  保存
                </Button>
                {config.hasKey ? (
                  <Button
                    kind="ghost"
                    disabled={busy}
                    onClick={() => {
                      setKeyDraft("");
                      setEditingKey(false);
                    }}
                  >
                    取消
                  </Button>
                ) : null}
              </div>
            ) : (
              <div className="notion-token-row">
                <input
                  id="ai-key"
                  className="notion-input"
                  type="text"
                  value={`${config.keyHint}（已保存）`}
                  disabled
                  readOnly
                />
                <Button
                  kind="secondary"
                  disabled={busy}
                  onClick={() => setEditingKey(true)}
                >
                  更换
                </Button>
                <Button
                  kind="ghost"
                  disabled={busy}
                  onClick={() =>
                    void save({ clearKey: true }, "已清除本机保存的 API Key。")
                  }
                >
                  清除
                </Button>
              </div>
            )}
          </div>

          <div className="notion-field">
            <label htmlFor="ai-model">模型</label>
            <div className="notion-token-row">
              {models && !manualModel ? (
                <select
                  id="ai-model"
                  className="notion-select"
                  value={config.model}
                  disabled={busy}
                  onChange={(event) => {
                    if (event.target.value === MANUAL_MODEL) {
                      setManualModel(true);
                      return;
                    }
                    void save({ model: event.target.value });
                  }}
                >
                  {!config.model ? (
                    <option value="" disabled>
                      选择模型
                    </option>
                  ) : !models.includes(config.model) ? (
                    <option value={config.model}>{config.model}</option>
                  ) : null}
                  {models.map((model) => (
                    <option key={model} value={model}>
                      {model}
                    </option>
                  ))}
                  <option value={MANUAL_MODEL}>手动输入…</option>
                </select>
              ) : (
                <input
                  id="ai-model"
                  className="notion-input"
                  type="text"
                  value={modelDraft}
                  disabled={busy}
                  placeholder="模型名称"
                  onChange={(event) => setModelDraft(event.target.value)}
                  onBlur={() => {
                    if (modelDraft.trim() !== config.model)
                      void save({ model: modelDraft });
                  }}
                />
              )}
              <Button
                kind="secondary"
                icon={<List size={14} />}
                disabled={busy || !canListModels}
                title={
                  canListModels
                    ? "从服务商接口获取可用模型"
                    : "先填写接口地址并保存 API Key"
                }
                onClick={() => void fetchModels()}
              >
                获取模型
              </Button>
            </div>
          </div>

          <div className="notion-refresh-row ai-test-row">
            <Button
              kind="secondary"
              icon={<RefreshCw size={14} />}
              disabled={busy || !config.configured}
              onClick={() => void testConnection()}
            >
              测试连接
            </Button>
            {testResult ? (
              <span className="ai-test-result" role="status">
                {testResult}
              </span>
            ) : null}
          </div>

          <div className="notion-field">
            <label htmlFor="ai-report-style">汇报格式</label>
            <select
              id="ai-report-style"
              className="notion-select"
              value={config.reportStyle}
              disabled={busy}
              onChange={(event) =>
                void save({ reportStyle: event.target.value as AiReportStyle })
              }
            >
              {(Object.keys(AI_REPORT_STYLE_LABEL) as AiReportStyle[]).map(
                (style) => (
                  <option key={style} value={style}>
                    {AI_REPORT_STYLE_LABEL[style]}
                  </option>
                ),
              )}
            </select>
          </div>

          <div className="toggle-row notion-writeback-row">
            <div>
              <strong>打开今日收尾时自动生成</strong>
              <span>关闭时需手动点「生成汇报」，不会自动发送任何内容。</span>
            </div>
            <button
              type="button"
              className={config.autoGenerate ? "toggle on" : "toggle"}
              aria-pressed={config.autoGenerate}
              aria-label="切换打开今日收尾时自动生成站会汇报"
              disabled={busy}
              onClick={() =>
                void save(
                  { autoGenerate: !config.autoGenerate },
                  config.autoGenerate
                    ? "已关闭自动生成站会汇报。"
                    : "已开启打开今日收尾时自动生成。",
                )
              }
            />
          </div>

          <p className="notion-security-note">
            <Shield size={14} aria-hidden="true" />
            API Key
            由系统密钥链加密，只保存在本机、不参与同步。生成汇报时只发送当天任务的标题、备注和断点，不发送
            Obsidian 笔记。
          </p>
        </div>
      ) : null}
    </article>
  );
}
