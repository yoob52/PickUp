import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../src/renderer/src/App";
import { WaitDialog } from "../src/renderer/src/features/WaitDialog";
import { SettingsDialog } from "../src/renderer/src/features/SettingsDialog";
import { AiSettingsCard } from "../src/renderer/src/features/AiSettingsCard";
import { SyncSettings } from "../src/renderer/src/features/SyncSettings";
import { AccountPanel } from "../src/renderer/src/features/AccountPanel";
import { MobileSyncSheet } from "../src/renderer/src/features/MobileSyncSheet";
import { CaptureApp } from "../src/renderer/src/views/CaptureApp";
import { AppShell } from "../src/renderer/src/features/AppShell";
import { WorkspaceProvider } from "../src/renderer/src/state/workspace";
import { ToastProvider } from "../src/renderer/src/ui/Toast";
import type {
  PickupAPI,
  Result,
  TaskSummary,
  UpdateDownloadProgress,
  WorkspaceSnapshot,
} from "../src/shared/contracts";
import { emptyWorkspaceSnapshot } from "../src/shared/task";
import QRCode from "qrcode";

vi.mock("qrcode", () => ({
  default: {
    toDataURL: vi.fn().mockResolvedValue("data:image/png;base64,AAAA"),
  },
}));

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

function unused(): Promise<never> {
  return Promise.reject(new Error("unexpected bridge call"));
}

function ok<T>(value: T, revision = 1): Result<T> {
  return { ok: true, value, revision };
}

function task(
  partial: Partial<TaskSummary> & Pick<TaskSummary, "id" | "title">,
): TaskSummary {
  return {
    note: "",
    priority: null,
    etaAt: null,
    status: "todo",
    waitReason: "",
    checkBackAt: null,
    createdAt: 1,
    updatedAt: 1,
    statusChangedAt: 1,
    statusRevision: 1,
    endedAt: null,
    version: 1,
    breakpointCount: 0,
    latestBreakpoint: null,
    ...partial,
  };
}

function createApi(overrides: Partial<PickupAPI> = {}): PickupAPI {
  return {
    checkForUpdate: vi.fn().mockResolvedValue(ok(null)),
    applyUpdate: unused,
    cancelUpdateDownload: unused,
    onUpdateDownloadProgress: () => () => {},
    openRepository: unused,
    account: unused,
    enableSync: unused,
    pairWithPayload: unused,
    disableSync: unused,
    getSyncStatus: vi.fn().mockResolvedValue(
      ok({
        enabled: false,
        serverUrl: null,
        running: false,
        stopped: false,
        lastSuccess: null,
        error: null,
        retryAt: null,
      }),
    ),
    syncNow: unused,
    getPairingPayload: unused,
    copyPairingPayload: unused,
    copyLoginPayload: unused,
    host: "desktop",
    getWorkspaceSnapshot: unused,
    listTasks: unused,
    getTaskDetail: unused,
    getDailyReview: unused,
    getCommandResult: unused,
    createTask: unused,
    updateTask: unused,
    startTask: unused,
    switchTask: unused,
    pauseTask: unused,
    markWaiting: unused,
    resolveWaiting: unused,
    completeTask: unused,
    cancelTask: unused,
    reopenTask: unused,
    saveBreakpoint: unused,
    setNextUp: unused,
    finishDailyReview: unused,
    getDraft: vi
      .fn()
      .mockResolvedValue(ok({ title: "", note: "", version: 0 }, 0)),
    saveDraft: vi
      .fn()
      .mockResolvedValue(
        ok(
          { type: "saveDraft", draft: { title: "", note: "", version: 1 } },
          0,
        ),
      ),
    clearDraft: unused,
    clearLocalData: unused,
    getPreferences: unused,
    updatePreference: unused,
    showMain: vi
      .fn()
      .mockResolvedValue(ok({ type: "window", action: "showMain" }, 0)),
    showCapture: vi
      .fn()
      .mockResolvedValue(ok({ type: "window", action: "showCapture" }, 0)),
    hideCapture: vi
      .fn()
      .mockResolvedValue(ok({ type: "window", action: "hideCapture" }, 0)),
    setWidgetExpanded: unused,
    moveWidget: unused,
    hideWidget: unused,
    controlMainWindow: unused,
    quit: unused,
    getDesktopState: vi.fn().mockResolvedValue(
      ok(
        {
          accelerator: "Control+Alt+N",
          acceleratorRegistered: true,
          launchAtLogin: false,
          launchAtLoginApplied: true,
          widgetVisible: false,
        },
        0,
      ),
    ),
    notion: vi.fn().mockImplementation(async (input: { action: string }) => {
      const config = {
        enabled: false,
        connected: false,
        hasToken: false,
        tokenHint: "",
        workspaceName: "",
        dailyParentId: "",
        dailyParentTitle: "",
        importSourceId: "",
        importSourceTitle: "",
        importSourceType: "" as const,
        autoWriteback: false,
        updatedAt: 0,
      };
      if (input.action === "getDailyExportStatus") {
        return ok(
          {
            action: "getDailyExportStatus",
            dayKey: "2026-11-27",
            record: null,
            config,
          },
          0,
        );
      }
      return ok({ action: "getConfig", config }, 0);
    }),
    obsidian: vi.fn().mockImplementation(async (input: { action: string }) => {
      const config = {
        enabled: false,
        configured: false,
        vaultPath: "",
        vaultName: "",
        dailyFolder: "Daily",
        dailyFilenameFormat: "YYYY-MM-DD",
        dailyFileMode: "perDate",
        dailyFixedPath: "",
        todoSourcePath: "",
        todoTagFilter: "",
        autoWriteback: false,
        updatedAt: 0,
      };
      if (input.action === "getDailyExportStatus") {
        return ok(
          {
            action: "getDailyExportStatus",
            dayKey: "2026-11-27",
            targetPath: "Daily/2026-11-27.md",
            record: null,
            config,
          },
          0,
        );
      }
      return ok({ action: "getConfig", config }, 0);
    }),
    ai: vi.fn().mockResolvedValue(
      ok(
        {
          action: "getConfig",
          config: {
            enabled: false,
            configured: false,
            provider: "deepseek",
            apiFormat: "openai",
            baseUrl: "https://api.deepseek.com/v1",
            model: "deepseek-chat",
            hasKey: false,
            keyHint: "",
            reportStyle: "zhStandup",
            autoGenerate: false,
            updatedAt: 0,
          },
        },
        0,
      ),
    ),
    onStateChanged: () => () => {},
    onDayInvalidated: () => () => {},
    onCaptureShown: () => () => {},
    onPrepareClose: () => () => {},
    ...overrides,
  } as PickupAPI;
}

it.each([
  { host: "desktop", action: "download", label: "下载更新" },
  { host: "mobile", action: "install", label: "下载并安装" },
  { host: "mobile", action: "release", label: "查看发布页" },
] as const)(
  "checks for updates on $host startup and supports the top-bar actions",
  async ({ host, action, label }) => {
    const checkForUpdate = vi
      .fn()
      .mockResolvedValueOnce(ok({ version: "1.10.0", action }))
      .mockResolvedValue(ok(null));
    const applyUpdate = vi.fn().mockResolvedValue(ok(null));
    if (action === "download")
      applyUpdate.mockResolvedValueOnce(
        ok({ version: "1.10.0", action: "restart" }),
      );
    const openRepository = vi.fn().mockResolvedValue(ok(null));
    const onImport = vi.fn();
    window.pickup = createApi({
      host,
      checkForUpdate,
      applyUpdate,
      openRepository,
    });
    render(
      <ToastProvider>
        <AppShell
          connection="本地"
          onCapture={() => {}}
          onReview={() => {}}
          onSettings={() => {}}
          onSync={() => {}}
          onImport={onImport}
        >
          工作台
        </AppShell>
      </ToastProvider>,
    );
    const button = await screen.findByRole("button", { name: label });
    expect(screen.getByText("v1.10.0")).toBeInTheDocument();
    expect(checkForUpdate).toHaveBeenCalledTimes(1);
    fireEvent.click(button);
    expect(applyUpdate).toHaveBeenCalledTimes(1);
    if (action === "download") {
      const restart = await screen.findByRole("button", { name: "重启并安装" });
      expect(applyUpdate).toHaveBeenLastCalledWith();
      expect(screen.getByText(/请先保存修改/)).toHaveAttribute(
        "role",
        "status",
      );
      fireEvent.click(restart);
      expect(applyUpdate).toHaveBeenLastCalledWith("restart");
    }
    fireEvent.click(screen.getByRole("button", { name: "打开 GitHub 仓库" }));
    expect(openRepository).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "检查更新" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));
    expect(await screen.findByText("当前已是最新版本。")).toBeInTheDocument();
    expect(screen.queryByText("v1.10.0")).not.toBeInTheDocument();
    if (host === "desktop") {
      fireEvent.click(screen.getByRole("button", { name: "导入" }));
      expect(onImport).toHaveBeenCalledTimes(1);
    }
    if (host === "mobile") {
      expect(
        screen.queryByRole("button", { name: "导入" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("group", { name: "窗口控制" }),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByRole("navigation", { name: "主导航" }),
      ).not.toBeInTheDocument();
    }
  },
);

it.each([
  {
    host: "desktop",
    action: "download",
    label: "下载更新",
    totalBytes: 8 * 1024 ** 2,
  },
  { host: "mobile", action: "install", label: "下载并安装", totalBytes: null },
] as const)(
  "shows download progress on $host until the download finishes",
  async ({ host, action, label, totalBytes }) => {
    let progressListener:
      ((progress: UpdateDownloadProgress) => void) | undefined;
    let finish!: (result: Result<null>) => void;
    const unsubscribe = vi.fn();
    window.pickup = createApi({
      host,
      checkForUpdate: async () => ok({ version: "1.10.0", action }),
      applyUpdate: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      onUpdateDownloadProgress(listener) {
        progressListener = listener;
        return unsubscribe;
      },
    });
    const { unmount } = render(
      <ToastProvider>
        <AppShell
          connection="本地"
          onCapture={() => {}}
          onReview={() => {}}
          onSettings={() => {}}
          onSync={() => {}}
        >
          工作台
        </AppShell>
      </ToastProvider>,
    );
    fireEvent.click(await screen.findByRole("button", { name: label }));
    if (host === "mobile")
      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    act(() =>
      progressListener?.({
        receivedBytes: 2 * 1024 ** 2,
        totalBytes,
        bytesPerSecond: totalBytes === null ? null : 1024 ** 2,
      }),
    );
    const bar = screen.getByRole("progressbar", { name: "更新下载进度" });
    if (totalBytes !== null) {
      expect(bar).toHaveAttribute("aria-valuenow", "25");
      expect(screen.getByText("25%")).toBeVisible();
      expect(screen.getByText("已下载 2.0 MB / 8.0 MB")).toBeVisible();
      expect(screen.getByText("1.0 MB/s")).toBeVisible();
    } else {
      expect(bar).not.toHaveAttribute("aria-valuenow");
      expect(screen.getByText("已下载 2.0 MB")).toBeVisible();
      expect(screen.queryByText(/MB\/s/)).not.toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "正在下载…" })).toBeDisabled();
    await act(async () => finish(ok(null)));
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  },
);

it("lets users cancel a stalled download and retry after a timeout", async () => {
  let finish!: (result: Result<null>) => void;
  const applyUpdate = vi.fn().mockImplementation(
    () =>
      new Promise<Result<null>>((resolve) => {
        finish = resolve;
      }),
  );
  const cancelUpdateDownload = vi.fn().mockResolvedValue(ok(null));
  window.pickup = createApi({
    checkForUpdate: async () => ok({ version: "1.10.0", action: "download" }),
    applyUpdate,
    cancelUpdateDownload,
  });
  render(
    <ToastProvider>
      <AppShell
        connection="本地"
        onCapture={() => {}}
        onReview={() => {}}
        onSettings={() => {}}
        onSync={() => {}}
      >
        工作台
      </AppShell>
    </ToastProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "下载更新" }));
  fireEvent.click(screen.getByRole("button", { name: "取消下载" }));
  expect(cancelUpdateDownload).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "正在取消…" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "正在下载…" })).toBeDisabled();
  await act(async () =>
    finish({
      ok: false,
      code: "UPDATE_DOWNLOAD_CANCELLED",
      message: "下载已取消。",
      retryable: true,
    }),
  );
  expect(screen.queryByText("下载已取消。")).not.toBeInTheDocument();
  expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "取消下载" }),
  ).not.toBeInTheDocument();
  const retry = screen.getByRole("button", { name: "下载更新" });
  expect(retry).toBeEnabled();
  fireEvent.click(retry);
  expect(applyUpdate).toHaveBeenCalledTimes(2);
  const timeoutMessage = "下载长时间没有响应，已停止，请重试。";
  await act(async () =>
    finish({
      ok: false,
      code: "SYSTEM_SETTING_ERROR",
      message: timeoutMessage,
      retryable: true,
    }),
  );
  expect(screen.getByText(timeoutMessage)).toBeVisible();
  expect(screen.getByRole("button", { name: "下载更新" })).toBeEnabled();
});

function renderCapture() {
  return render(
    <WorkspaceProvider>
      <ToastProvider>
        <CaptureApp />
      </ToastProvider>
    </WorkspaceProvider>,
  );
}

it("sync settings retains failed inputs, clears the registration token on success and protects pairing", async () => {
  const disabled = {
    enabled: false,
    serverUrl: null,
    running: false,
    stopped: false,
    lastSuccess: null,
    error: null,
    retryAt: null,
  };
  const enabled = {
    ...disabled,
    enabled: true,
    serverUrl: "https://sync.example.com",
  };
  const enable = vi
    .fn()
    .mockResolvedValueOnce({
      ok: false,
      code: "SYNC_ERROR",
      message: "服务器不可用",
      retryable: true,
    })
    .mockResolvedValueOnce(ok(enabled));
  window.pickup = createApi({
    enableSync: enable,
    getSyncStatus: vi.fn().mockResolvedValue(ok(disabled)),
    getPairingPayload: vi.fn().mockResolvedValue(ok("pickup-sync:1:test")),
    disableSync: vi.fn().mockResolvedValue(ok(disabled)),
  });
  render(<SyncSettings />);
  await screen.findByLabelText("服务器地址");
  fireEvent.change(screen.getByLabelText("服务器地址"), {
    target: { value: "https://sync.example.com" },
  });
  fireEvent.change(screen.getByLabelText("注册令牌"), {
    target: { value: "t".repeat(40) },
  });
  fireEvent.submit(
    screen.getByRole("button", { name: "启用同步" }).closest("form")!,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent("服务器不可用");
  expect(screen.getByLabelText("注册令牌")).toHaveValue("t".repeat(40));
  fireEvent.submit(
    screen.getByRole("button", { name: "启用同步" }).closest("form")!,
  );
  await screen.findByRole("button", { name: "显示配对二维码" });
  fireEvent.click(screen.getByRole("button", { name: "显示配对二维码" }));
  expect(await screen.findByAltText("同步配对二维码")).toBeVisible();
  expect(screen.getByText(/完整访问权限/)).toBeVisible();
  expect(QRCode.toDataURL).toHaveBeenCalledWith(
    "pickup-sync:1:test",
    expect.objectContaining({ margin: 4 }),
  );
  fireEvent.click(screen.getByRole("button", { name: "关闭二维码" }));
  expect(screen.queryByAltText("同步配对二维码")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "停止同步" }));
  expect(await screen.findByLabelText("注册令牌")).toHaveValue("");
});

it("copies the active desktop login code and displays clipboard errors", async () => {
  const status = {
    enabled: false,
    serverUrl: null,
    running: false,
    stopped: false,
    lastSuccess: null,
    error: null,
    retryAt: null,
  };
  const copy = vi
    .fn()
    .mockResolvedValueOnce(ok(null))
    .mockResolvedValueOnce({
      ok: false,
      code: "SYSTEM_SETTING_ERROR",
      message: "无法写入剪贴板",
      retryable: true,
    })
    .mockRejectedValueOnce(new Error("unavailable"));
  window.pickup = createApi({
    copyLoginPayload: copy,
    account: vi.fn().mockResolvedValue(
      ok({
        status,
        qrPayload: "pickup-login:1:test",
        expiresAt: Date.now() + 120000,
      }),
    ),
  });
  render(<AccountPanel status={status} onStatus={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "扫码登录" }));
  await screen.findByAltText("电脑登录二维码");
  const button = screen.getByRole("button", { name: "复制登录码" });
  fireEvent.click(button);
  expect(
    await screen.findByText("登录码已复制，请仅发送到你信任的手机。"),
  ).toBeVisible();
  expect(copy).toHaveBeenCalledWith();
  fireEvent.click(button);
  expect(await screen.findByText("无法写入剪贴板")).toBeVisible();
  fireEvent.click(button);
  expect(await screen.findByText("复制失败，请稍后重试。")).toBeVisible();
});

it("AI settings fetch the model list into a dropdown and still allow manual entry", async () => {
  const config = {
    enabled: true,
    configured: true,
    provider: "deepseek" as const,
    apiFormat: "openai" as const,
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    hasKey: true,
    keyHint: "sk-s••••1234",
    reportStyle: "zhStandup" as const,
    autoGenerate: false,
    updatedAt: 0,
  };
  const ai = vi.fn(async (input: { action: string; model?: string }) => {
    if (input.action === "listModels")
      return ok(
        {
          action: "listModels",
          models: ["deepseek-chat", "deepseek-reasoner"],
        },
        0,
      );
    if (input.action === "saveConfig")
      return ok(
        { action: "saveConfig", config: { ...config, model: input.model! } },
        0,
      );
    return ok({ action: "getConfig", config }, 0);
  });
  window.pickup = createApi({ ai: ai as unknown as PickupAPI["ai"] });
  render(<AiSettingsCard onNotice={() => {}} />);
  const manualInput = await screen.findByLabelText("模型");
  expect(manualInput.tagName).toBe("INPUT");
  const baseUrl = screen.getByLabelText("接口地址");
  fireEvent.change(baseUrl, { target: { value: "ftp://invalid" } });
  expect(screen.getByRole("button", { name: "获取模型" })).toBeDisabled();
  fireEvent.change(baseUrl, { target: { value: config.baseUrl } });
  fireEvent.click(screen.getByRole("button", { name: "获取模型" }));
  const select = await screen.findByRole("combobox", { name: "模型" });
  expect(
    within(select)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["deepseek-chat", "deepseek-reasoner", "手动输入…"]);
  fireEvent.change(select, { target: { value: "deepseek-reasoner" } });
  await waitFor(() =>
    expect(ai).toHaveBeenCalledWith({
      action: "saveConfig",
      model: "deepseek-reasoner",
    }),
  );
  fireEvent.change(await screen.findByRole("combobox", { name: "模型" }), {
    target: { value: "__manual__" },
  });
  expect((await screen.findByLabelText("模型")).tagName).toBe("INPUT");
});

it("does not render pairing or sync controls for mobile settings", async () => {
  const clearLocalData = vi.fn().mockResolvedValue({
    ok: false,
    code: "STORAGE_ERROR",
    message: "清空失败，请重试。",
    retryable: true,
  });
  window.pickup = createApi({
    host: "mobile",
    clearLocalData,
  });
  render(<SettingsDialog onClose={() => {}} onNotice={() => {}} />);
  expect(
    screen.queryByRole("heading", { name: "同步" }),
  ).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "清空历史数据和配置" }));
  expect(clearLocalData).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认清空" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "清空失败，请重试。",
  );
  expect(clearLocalData).toHaveBeenCalledOnce();
});

it("mobile pairing keeps failed paste input, provides scanner fallback and shows stopped authentication", async () => {
  const disabled = {
    enabled: false,
    serverUrl: null,
    running: false,
    stopped: false,
    lastSuccess: null,
    error: null,
    retryAt: null,
  };
  const stopped = {
    ...disabled,
    enabled: true,
    serverUrl: "https://relay.example.com",
    stopped: true,
    error: "需要重新配对",
  };
  const pair = vi
    .fn()
    .mockResolvedValueOnce({
      ok: false,
      code: "VALIDATION_ERROR",
      message: "配对信息无效",
      retryable: false,
    })
    .mockResolvedValueOnce(ok(stopped));
  window.pickup = createApi({
    host: "mobile",
    pairWithPayload: pair,
    getSyncStatus: vi.fn().mockResolvedValue(ok(disabled)),
    disableSync: vi.fn().mockResolvedValue(ok(disabled)),
  });
  render(<MobileSyncSheet onClose={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "扫码配对" }));
  expect(screen.getByRole("alert")).toHaveTextContent("浏览器可使用粘贴配对码");
  const input = screen.getByLabelText("粘贴配对码");
  fireEvent.change(input, { target: { value: "pickup-sync:1:test" } });
  fireEvent.submit(input.closest("form")!);
  await waitFor(() =>
    expect(screen.getByRole("alert")).toHaveTextContent("配对信息无效"),
  );
  expect(input).toHaveValue("pickup-sync:1:test");
  fireEvent.submit(input.closest("form")!);
  expect(
    await screen.findByRole("button", { name: "重新扫码配对" }),
  ).toBeVisible();
  expect(screen.getByRole("button", { name: "立即同步" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "停止同步" }));
  expect(await screen.findByRole("button", { name: "扫码配对" })).toBeVisible();
});

async function openCapture() {
  return screen.findByLabelText("标题");
}

it.each(["desktop", "mobile"] as const)(
  "uses %s host capabilities rather than viewport or user agent",
  async (host) => {
    if (host === "mobile")
      window.history.replaceState(null, "", "/?window=widget");
    const bridge = createApi({
      host,
      getWorkspaceSnapshot: vi
        .fn()
        .mockResolvedValue(ok(emptyWorkspaceSnapshot())),
    });
    window.pickup = bridge;
    render(<App />);
    await screen.findByText("现在准备做什么？");
    expect(screen.queryByRole("group", { name: "窗口控制" }) !== null).toBe(
      host === "desktop",
    );
    expect(screen.getByRole("button", { name: "打开设置" })).toBeVisible();
    expect(document.querySelector(".topbar") !== null).toBe(host === "desktop");
    expect(document.querySelector(".sidebar") !== null).toBe(
      host === "desktop",
    );
    expect(screen.queryByRole("navigation", { name: "主导航" }) !== null).toBe(
      host === "desktop",
    );
    const capture =
      host === "mobile"
        ? within(
            screen.getByRole("navigation", { name: "手机导航" }),
          ).getByRole("button", { name: "记一件事" })
        : screen.getAllByRole("button", { name: "记一件事" })[0];
    fireEvent.click(capture);
    if (host === "desktop") {
      expect(bridge.showCapture).toHaveBeenCalledOnce();
      expect(screen.queryByRole("dialog")).toBeNull();
    } else {
      expect(
        await screen.findByRole("dialog", { name: "记下新一件事。" }),
      ).toBeInTheDocument();
      expect(bridge.showCapture).not.toHaveBeenCalled();
      expect(bridge.getDesktopState).not.toHaveBeenCalled();
      fireEvent.click(
        within(screen.getByRole("dialog")).getAllByRole("button", {
          name: "关闭",
        })[0],
      );
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(bridge.hideCapture).not.toHaveBeenCalled();
    }
  },
);

it("retains mobile capture and its input if draft close fails", async () => {
  const bridge = createApi({
    host: "mobile",
    getWorkspaceSnapshot: vi
      .fn()
      .mockResolvedValue(ok(emptyWorkspaceSnapshot())),
    saveDraft: vi.fn().mockResolvedValue({
      ok: false,
      code: "DB_UNAVAILABLE",
      message: "草稿保存失败",
      retryable: true,
    }),
  });
  window.pickup = bridge;
  render(<App />);
  fireEvent.click(
    (await screen.findAllByRole("button", { name: "记一件事" }))[0],
  );
  fireEvent.change(await screen.findByLabelText("标题"), {
    target: { value: "尚未保存的输入" },
  });
  fireEvent.click(
    within(screen.getByRole("dialog")).getAllByRole("button", {
      name: "关闭",
    })[0],
  );
  expect(await screen.findByText("草稿保存失败")).toBeInTheDocument();
  expect(screen.getByLabelText("标题")).toHaveValue("尚未保存的输入");
  expect(bridge.hideCapture).not.toHaveBeenCalled();
});

it("shows a database error instead of an empty workspace", async () => {
  window.pickup = createApi({
    getWorkspaceSnapshot: vi.fn().mockResolvedValue({
      ok: false,
      code: "DB_UNAVAILABLE",
      message: "数据库无法打开：磁盘不可写。",
      retryable: true,
    }),
  });
  render(<App />);
  expect(await screen.findByText("本地数据不可用")).toBeInTheDocument();
  expect(screen.getByText("数据库无法打开：磁盘不可写。")).toBeInTheDocument();
  expect(screen.queryByText("现在准备做什么？")).not.toBeInTheDocument();
});

it("filters task rows by status from the task list tabs", async () => {
  const unfinished = [
    task({ id: "todo", title: "整理交付清单" }),
    task({ id: "paused", title: "校对上线说明", status: "paused" }),
    task({ id: "waiting", title: "等设计确认", status: "waiting" }),
  ];
  const ended = task({
    id: "done",
    title: "提交周报",
    status: "done",
    endedAt: new Date(2026, 11, 6, 18, 42).getTime(),
  });
  const cancelled = task({
    id: "cancelled",
    title: "补发迁移提醒",
    status: "cancelled",
    endedAt: new Date(2026, 11, 6, 14, 10).getTime(),
  });
  window.pickup = createApi({
    getWorkspaceSnapshot: vi.fn().mockResolvedValue(
      ok({
        ...emptyWorkspaceSnapshot(),
        unfinished,
        counts: {
          todo: 1,
          doing: 0,
          paused: 1,
          waiting: 1,
          done: 1,
          cancelled: 1,
          unfinished: 3,
        },
      }),
    ),
    listTasks: vi.fn().mockResolvedValue(
      ok({
        items: [ended, cancelled],
        total: 2,
        offset: 0,
        limit: 20,
        hasMore: false,
      }),
    ),
  });
  render(<App />);
  const board = within(
    await screen.findByRole("region", { name: "任务与恢复" }),
  );
  const tabs = within(board.getByRole("tablist", { name: "任务筛选" }));
  const visibleTitles = () =>
    unfinished
      .filter(({ title }) => board.queryByText(title, { exact: true }))
      .map(({ title }) => title);
  expect(tabs.getByRole("tab", { name: "未结束" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(visibleTitles()).toEqual(unfinished.map(({ title }) => title));
  expect(board.queryByText(/^(完成于|取消于)/)).not.toBeInTheDocument();

  for (const [name, { title }] of [
    ["待处理", unfinished[0]],
    ["暂停", unfinished[1]],
    ["等待", unfinished[2]],
  ] as const) {
    const tab = tabs.getByRole("tab", { name });
    fireEvent.click(tab);
    expect(tab).toHaveAttribute("aria-selected", "true");
    expect(visibleTitles()).toEqual([title]);
  }

  fireEvent.click(tabs.getByRole("tab", { name: "已结束" }));
  expect(await board.findByText(ended.title)).toBeInTheDocument();
  for (const [item, label, time] of [
    [ended, "已完成", "完成于 12月6日 18:42"],
    [cancelled, "已取消", "取消于 12月6日 14:10"],
  ] as const) {
    const row = within(board.getByText(item.title).closest("article")!);
    const timestamp = row.getByText(time);
    expect(row.getByText(label).nextElementSibling).toBe(timestamp);
    expect(timestamp).toHaveAttribute(
      "datetime",
      new Date(item.endedAt!).toISOString(),
    );
  }
  expect(visibleTitles()).toEqual([]);
});

it("groups each ended page by local day, including a day split across two pages", async () => {
  const now = vi
    .spyOn(Date, "now")
    .mockReturnValue(new Date(2026, 0, 3, 12).getTime());
  try {
    const finished = (id: string, title: string, endedAt: Date) =>
      task({ id, title, status: "done", endedAt: endedAt.getTime() });
    const firstPage = [
      finished("today", "今天完成的任务", new Date(2026, 0, 3, 0, 5)),
      ...Array.from({ length: 19 }, (_, index) =>
        finished(
          `yesterday-${index}`,
          `昨天的任务 ${index + 1}`,
          new Date(2026, 0, 2, 23, 59 - index),
        ),
      ),
    ];
    const secondPage = [
      finished("more", "昨天剩下的任务", new Date(2026, 0, 2, 10)),
      finished("earlier", "元旦完成的任务", new Date(2026, 0, 1, 18)),
      finished("last-year", "去年完成的任务", new Date(2025, 11, 31, 18)),
    ];
    const listTasks = vi
      .fn()
      .mockResolvedValueOnce(
        ok({
          items: firstPage,
          total: 23,
          offset: 0,
          limit: 20,
          hasMore: true,
        }),
      )
      .mockResolvedValueOnce(
        ok({
          items: secondPage,
          total: 23,
          offset: 20,
          limit: 20,
          hasMore: false,
        }),
      );
    window.pickup = createApi({
      getWorkspaceSnapshot: vi
        .fn()
        .mockResolvedValue(ok(emptyWorkspaceSnapshot())),
      listTasks,
    });
    render(<App />);
    const board = within(
      await screen.findByRole("region", { name: "任务与恢复" }),
    );
    expect(board.queryByRole("heading", { level: 4 })).not.toBeInTheDocument();

    fireEvent.click(board.getByRole("tab", { name: "已结束" }));
    const next = await board.findByRole("button", { name: "下一页" });
    const headings = () =>
      board
        .getAllByRole("heading", { level: 4 })
        .map((node) => node.textContent);
    expect(headings()).toEqual(["今天 · 1月3日", "昨天 · 1月2日"]);
    expect(listTasks).toHaveBeenCalledWith({
      statuses: ["done", "cancelled"],
      offset: 0,
      limit: 20,
    });

    fireEvent.click(next);
    const continued = await board.findByText("昨天剩下的任务");
    expect(headings()).toEqual([
      "昨天 · 1月2日",
      "1月1日 周四",
      "2025年12月31日 周三",
    ]);
    expect(
      continued.closest("article")?.previousElementSibling,
    ).toHaveTextContent("昨天 · 1月2日");
    expect(
      board.queryByText("昨天的任务 19", { exact: true }),
    ).not.toBeInTheDocument();
    expect(listTasks).toHaveBeenLastCalledWith({
      statuses: ["done", "cancelled"],
      offset: 20,
      limit: 20,
    });
  } finally {
    now.mockRestore();
  }
});

it("retains input on failed save and reuses command ID on retry", async () => {
  const createTask = vi.fn().mockResolvedValue({
    ok: false,
    code: "STORAGE_ERROR",
    message: "模拟保存失败",
    retryable: true,
  });
  window.pickup = createApi({
    getWorkspaceSnapshot: vi
      .fn()
      .mockResolvedValue(ok(emptyWorkspaceSnapshot(), 0)),
    createTask,
  });
  renderCapture();
  await openCapture();
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "保留我的输入" },
  });
  fireEvent.click(screen.getByRole("button", { name: "稍后处理" }));
  await screen.findByText("模拟保存失败");
  expect(screen.getByLabelText("标题")).toHaveValue("保留我的输入");
  fireEvent.click(screen.getByRole("button", { name: "稍后处理" }));
  await waitFor(() => expect(createTask).toHaveBeenCalledTimes(2));
  expect(createTask.mock.calls[0][0].commandId).toBe(
    createTask.mock.calls[1][0].commandId,
  );
  expect(createTask.mock.calls[0][0].title).toBe("保留我的输入");
});

it("does not submit a blank title", async () => {
  const createTask = vi.fn();
  window.pickup = createApi({
    getWorkspaceSnapshot: vi
      .fn()
      .mockResolvedValue(ok(emptyWorkspaceSnapshot(), 0)),
    createTask,
  });
  renderCapture();
  await openCapture();
  fireEvent.click(screen.getByRole("button", { name: "稍后处理" }));
  expect(await screen.findByText("请填写任务标题")).toBeInTheDocument();
  expect(createTask).not.toHaveBeenCalled();
});

it("restores draft text when opening capture", async () => {
  window.pickup = createApi({
    getWorkspaceSnapshot: vi
      .fn()
      .mockResolvedValue(ok(emptyWorkspaceSnapshot(), 0)),
    getDraft: vi
      .fn()
      .mockResolvedValue(
        ok({ title: "半截想法", note: "还没写完", version: 2 }, 0),
      ),
  });
  renderCapture();
  expect(await screen.findByLabelText("标题")).toHaveValue("半截想法");
  expect(screen.getByLabelText("备注")).toHaveValue("还没写完");
});

it("opens switch flow when starting another task while one is current", async () => {
  const current = task({
    id: "11111111-1111-1111-1111-111111111111",
    title: "排查接口超时",
    status: "doing",
    version: 2,
  });
  const next = task({
    id: "22222222-2222-2222-2222-222222222222",
    title: "处理线上故障",
    status: "todo",
  });
  const snapshot: WorkspaceSnapshot = {
    ...emptyWorkspaceSnapshot(),
    revision: 4,
    currentTask: current,
    unfinished: [current, next],
    counts: {
      todo: 1,
      doing: 1,
      paused: 0,
      waiting: 0,
      done: 0,
      cancelled: 0,
      unfinished: 2,
    },
  };
  window.pickup = createApi({
    getWorkspaceSnapshot: vi.fn().mockResolvedValue(ok(snapshot, 4)),
    startTask: vi.fn().mockResolvedValue({
      ok: false,
      code: "NEED_SWITCH",
      message: "已有进行中的任务，请先切换。",
      retryable: true,
    }),
  });
  render(<App />);
  expect(await screen.findAllByText("排查接口超时")).not.toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "开始或继续" }));
  expect(await screen.findByText("先保存，再继续。")).toBeInTheDocument();
  expect(screen.getByText("下一件事")).toBeInTheDocument();
  expect(screen.getAllByText("处理线上故障").length).toBeGreaterThan(0);
});

it.each([
  { conflict: false, message: "已重新打开，断点历史仍然保留。" },
  { conflict: true, message: "任务状态已变化，请刷新后重试。" },
])(
  "reopens only the completed task version (conflict=$conflict)",
  async ({ conflict, message }) => {
    const current = task({
      id: "11111111-1111-1111-1111-111111111111",
      title: "整理更新说明",
      status: "doing",
      version: 4,
    });
    const initial = emptyWorkspaceSnapshot();
    const completed = { ...emptyWorkspaceSnapshot(), revision: 12 };
    const completeTask = vi.fn<PickupAPI["completeTask"]>().mockResolvedValue(
      ok(
        {
          type: "completeTask",
          taskId: current.id,
          wasCurrent: true,
          nextUpCleared: false,
        },
        12,
      ),
    );
    const reopenTask = vi
      .fn<PickupAPI["reopenTask"]>()
      .mockResolvedValue(
        conflict
          ? { ok: false, code: "STATE_CONFLICT", message, retryable: true }
          : ok({ type: "reopenTask", taskId: current.id }, 13),
      );
    window.pickup = createApi({
      getWorkspaceSnapshot: vi
        .fn()
        .mockResolvedValueOnce(
          ok({ ...initial, currentTask: current, revision: 11 }, 11),
        )
        .mockResolvedValue(ok(completed, 12)),
      completeTask,
      reopenTask,
    });

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "完成" }));
    const reopen = await screen.findByRole("button", { name: "重新打开" });
    expect(reopenTask).not.toHaveBeenCalled();
    fireEvent.click(reopen);

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(reopenTask).toHaveBeenCalledExactlyOnceWith({
      commandId: expect.any(String),
      task: { taskId: current.id, expectedVersion: 5 },
    });
    expect(reopenTask.mock.calls[0][0].commandId).not.toBe(
      completeTask.mock.calls[0][0].commandId,
    );
    expect(
      screen.queryByRole("button", { name: "重新打开" }),
    ).not.toBeInTheDocument();
  },
);

it("moves focus into the capture window and hides it with Escape", async () => {
  const hideCapture = vi
    .fn()
    .mockResolvedValue(ok({ type: "window", action: "hideCapture" }, 0));
  window.pickup = createApi({
    getWorkspaceSnapshot: vi
      .fn()
      .mockResolvedValue(ok(emptyWorkspaceSnapshot(), 0)),
    hideCapture,
  });
  renderCapture();
  const title = await screen.findByLabelText("标题");
  await waitFor(() => expect(title).toHaveFocus());
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(hideCapture).toHaveBeenCalled());
});

it("keeps the same create command when outcome is unknown", async () => {
  let draftVersion = 0;
  const createTask = vi.fn().mockResolvedValue({
    ok: false,
    code: "OUTCOME_UNKNOWN",
    message: "保存结果待确认，请保留内容并重试。",
    retryable: true,
  });
  window.pickup = createApi({
    getWorkspaceSnapshot: vi
      .fn()
      .mockResolvedValue(ok(emptyWorkspaceSnapshot(), 0)),
    saveDraft: vi.fn().mockImplementation(async (input) => {
      draftVersion += 1;
      return ok(
        {
          type: "saveDraft",
          draft: {
            title: input.title,
            note: input.note,
            version: draftVersion,
          },
        },
        0,
      );
    }),
    getCommandResult: vi.fn().mockResolvedValue(ok({ status: "unknown" }, 0)),
    createTask,
  });
  renderCapture();
  await openCapture();
  fireEvent.change(screen.getByLabelText("标题"), {
    target: { value: "待确认的事项" },
  });
  fireEvent.click(screen.getByRole("button", { name: "稍后处理" }));
  await screen.findByText("保存结果待确认，请保留内容并重试。");
  fireEvent.click(screen.getByRole("button", { name: "稍后处理" }));
  await waitFor(() => expect(createTask.mock.calls.length).toBeGreaterThan(1));
  const ids = createTask.mock.calls.map((call) => call[0].commandId);
  expect(new Set(ids).size).toBe(1);
  expect(createTask.mock.calls[0][0].draftVersion).toBe(
    createTask.mock.calls.at(-1)?.[0].draftVersion,
  );
});

it("keeps capture open when draft save fails on close", async () => {
  const hideCapture = vi
    .fn()
    .mockResolvedValue(ok({ type: "window", action: "hideCapture" }, 0));
  window.pickup = createApi({
    getWorkspaceSnapshot: vi
      .fn()
      .mockResolvedValue(ok(emptyWorkspaceSnapshot(), 0)),
    hideCapture,
    saveDraft: vi.fn().mockResolvedValue({
      ok: false,
      code: "STORAGE_ERROR",
      message: "草稿未保存",
      retryable: true,
    }),
  });
  renderCapture();
  const title = await screen.findByLabelText("标题");
  fireEvent.change(title, { target: { value: "不能丢掉" } });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(await screen.findByText("草稿未保存")).toBeInTheDocument();
  expect(hideCapture).not.toHaveBeenCalled();
  expect(screen.getByLabelText("标题")).toHaveValue("不能丢掉");
});

it("flushes capture draft when the host asks to prepare close", async () => {
  let handler: (() => Promise<boolean>) | undefined;
  const saveDraft = vi
    .fn()
    .mockResolvedValue(
      ok({ type: "saveDraft", draft: { title: "x", note: "", version: 2 } }, 0),
    );
  window.pickup = createApi({
    getWorkspaceSnapshot: vi
      .fn()
      .mockResolvedValue(ok(emptyWorkspaceSnapshot(), 0)),
    saveDraft,
    onPrepareClose: (fn) => {
      handler = fn;
      return () => {};
    },
  });
  renderCapture();
  fireEvent.change(await screen.findByLabelText("标题"), {
    target: { value: "关闭窗口前的未提交草稿" },
  });
  expect(handler).toBeTypeOf("function");
  await expect(handler!()).resolves.toBe(true);
  expect(saveDraft).toHaveBeenCalled();
  expect(saveDraft.mock.calls.at(-1)?.[0].title).toBe("关闭窗口前的未提交草稿");
});

it("does not call the workspace empty when waiting tasks remain", async () => {
  const waiting = task({
    id: "33333333-3333-3333-3333-333333333333",
    title: "等接口发布",
    status: "waiting",
  });
  window.pickup = createApi({
    getWorkspaceSnapshot: vi.fn().mockResolvedValue(
      ok(
        {
          ...emptyWorkspaceSnapshot(),
          unfinished: [waiting],
          counts: {
            todo: 0,
            doing: 0,
            paused: 0,
            waiting: 1,
            done: 0,
            cancelled: 0,
            unfinished: 1,
          },
        },
        1,
      ),
    ),
  });
  render(<App />);
  expect(
    await screen.findByText(/等待中的事项不会自动开始/),
  ).toBeInTheDocument();
  expect(screen.queryByText("当前工作区是空的")).not.toBeInTheDocument();
});

it("keeps unfinished review breakpoint after inspecting a task", async () => {
  const current = task({
    id: "11111111-1111-1111-1111-111111111111",
    title: "排查接口超时",
    status: "doing",
  });
  const other = task({
    id: "22222222-2222-2222-2222-222222222222",
    title: "处理线上故障",
    status: "paused",
  });
  window.pickup = createApi({
    getWorkspaceSnapshot: vi.fn().mockResolvedValue(
      ok(
        {
          ...emptyWorkspaceSnapshot(),
          currentTask: current,
          unfinished: [current, other],
          counts: {
            todo: 0,
            doing: 1,
            paused: 1,
            waiting: 0,
            done: 0,
            cancelled: 0,
            unfinished: 2,
          },
        },
        2,
      ),
    ),
    getDailyReview: vi.fn().mockResolvedValue(
      ok(
        {
          dayKey: "2026-09-12",
          startUtc: 1,
          endUtc: 2,
          currentTask: current,
          completedToday: {
            items: [],
            total: 0,
            offset: 0,
            limit: 50,
            hasMore: false,
          },
          unfinished: [current, other],
          counts: {
            todo: 0,
            doing: 1,
            paused: 1,
            waiting: 0,
            done: 0,
            cancelled: 0,
            unfinished: 2,
          },
          nextUp: null,
          nextUpVersion: 0,
        },
        2,
      ),
    ),
    getTaskDetail: vi.fn().mockResolvedValue(
      ok(
        {
          task: other,
          breakpoints: {
            items: [],
            total: 0,
            offset: 0,
            limit: 10,
            hasMore: false,
          },
          transitions: {
            items: [],
            total: 0,
            offset: 0,
            limit: 20,
            hasMore: false,
          },
        },
        2,
      ),
    ),
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "今日收尾" }));
  const reviewDialog = await screen.findByRole("dialog", {
    name: "把今天收好。",
  });
  const breakpoint = within(reviewDialog).getByRole("textbox", {
    name: "给当前任务补一句断点（可选）",
  });
  fireEvent.change(breakpoint, {
    target: { value: "审核草稿：下一步检查日志" },
  });
  fireEvent.click(
    within(reviewDialog).getByRole("button", { name: /处理线上故障/ }),
  );
  const detailDialog = await screen.findByRole("dialog", {
    name: "处理线上故障",
  });
  fireEvent.click(within(detailDialog).getByRole("button", { name: "关闭" }));
  expect(
    screen.getByRole("dialog", { name: "把今天收好。" }),
  ).toBeInTheDocument();
  expect(
    within(reviewDialog).getByRole("textbox", {
      name: "给当前任务补一句断点（可选）",
    }),
  ).toHaveValue("审核草稿：下一步检查日志");
});

function waitingSnapshot(tasks: TaskSummary[]): WorkspaceSnapshot {
  return {
    ...emptyWorkspaceSnapshot(),
    unfinished: tasks,
    counts: {
      todo: 0,
      doing: 0,
      paused: 0,
      waiting: tasks.length,
      done: 0,
      cancelled: 0,
      unfinished: tasks.length,
    },
  };
}

it("resurfaces a waiting task in the resume area once its check-back time arrives", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const now = Date.now();
    const waiting = task({
      id: "44444444-4444-4444-4444-444444444444",
      title: "等设计确认交互稿",
      status: "waiting",
      waitReason: "等设计确认",
      checkBackAt: now + 60_000,
    });
    window.pickup = createApi({
      getWorkspaceSnapshot: vi
        .fn()
        .mockResolvedValue(ok(waitingSnapshot([waiting]))),
    });
    render(<App />);
    expect(
      await screen.findByText(/等待中的事项不会自动开始/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "到点回看" })).toBeNull();

    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    const card = await screen.findByRole("group", { name: "到点回看" });
    expect(within(card).getByText("等设计确认交互稿")).toBeInTheDocument();
    expect(within(card).getByText("在等：等设计确认")).toBeInTheDocument();
    expect(
      within(card).getByRole("button", { name: "继续这件事" }),
    ).toBeInTheDocument();
    expect(
      within(card).getByRole("button", { name: "稍后再看" }),
    ).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it("submits the chosen check-back time when marking a task waiting", async () => {
  const target = task({
    id: "55555555-5555-5555-5555-555555555555",
    title: "等法务回复",
    version: 3,
  });
  const markWaiting = vi.fn().mockResolvedValue(
    ok({
      type: "markWaiting",
      taskId: target.id,
      updated: true,
      nextUpCleared: false,
    }),
  );
  window.pickup = createApi({ markWaiting });
  const onDone = vi.fn();
  render(
    <WaitDialog
      task={target}
      onClose={() => {}}
      onDone={onDone}
      onNotice={() => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("等待原因"), {
    target: { value: "等法务确认条款" },
  });
  fireEvent.change(screen.getByLabelText("何时回看（可选）"), {
    target: { value: "2099-01-02T09:30" },
  });
  fireEvent.click(screen.getByRole("button", { name: "标记等待" }));
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  expect(markWaiting.mock.calls[0]?.[0]).toMatchObject({
    task: { taskId: target.id, expectedVersion: 3 },
    reason: "等法务确认条款",
    checkBackAt: new Date(2099, 0, 2, 9, 30).getTime(),
  });
});

it("rejects a check-back time in the past before submitting", async () => {
  const markWaiting = vi.fn();
  window.pickup = createApi({ markWaiting });
  render(
    <WaitDialog
      task={task({ id: "66666666-6666-6666-6666-666666666666", title: "旧" })}
      onClose={() => {}}
      onDone={() => {}}
      onNotice={() => {}}
    />,
  );
  fireEvent.change(screen.getByLabelText("何时回看（可选）"), {
    target: { value: "2000-01-01T09:00" },
  });
  fireEvent.click(screen.getByRole("button", { name: "标记等待" }));
  expect(await screen.findByText("回看时间需要晚于现在。")).toBeInTheDocument();
  expect(markWaiting).not.toHaveBeenCalled();
});

it("does not offer waiting tasks as the first thing to start next time", async () => {
  const waiting = task({
    id: "77777777-7777-7777-7777-777777777777",
    title: "等供应商报价",
    status: "waiting",
  });
  const paused = task({
    id: "88888888-8888-8888-8888-888888888888",
    title: "整理周报",
    status: "paused",
  });
  const snapshot = {
    ...waitingSnapshot([waiting, paused]),
    counts: {
      todo: 0,
      doing: 0,
      paused: 1,
      waiting: 1,
      done: 0,
      cancelled: 0,
      unfinished: 2,
    },
  };
  window.pickup = createApi({
    getWorkspaceSnapshot: vi.fn().mockResolvedValue(ok(snapshot)),
    getDailyReview: vi.fn().mockResolvedValue(
      ok({
        dayKey: "2026-09-12",
        startUtc: 1,
        endUtc: 2,
        currentTask: null,
        completedToday: {
          items: [],
          total: 0,
          offset: 0,
          limit: 50,
          hasMore: false,
        },
        unfinished: [waiting, paused],
        counts: snapshot.counts,
        nextUp: null,
        nextUpVersion: 0,
      }),
    ),
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "今日收尾" }));
  const dialog = await screen.findByRole("dialog", { name: "把今天收好。" });
  const waitingRow = within(dialog)
    .getByRole("button", { name: /等供应商报价/ })
    .closest(".endday-item");
  const pausedRow = within(dialog)
    .getByRole("button", { name: /整理周报/ })
    .closest(".endday-item");
  expect(waitingRow).not.toBeNull();
  expect(
    within(waitingRow as HTMLElement).queryByRole("button", {
      name: "选为第一件事",
    }),
  ).toBeNull();
  expect(
    within(pausedRow as HTMLElement).getByRole("button", {
      name: "选为第一件事",
    }),
  ).toBeInTheDocument();
});

it("resurfaces a check-back set further out than the longest timer delay", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const day = 24 * 60 * 60 * 1000;
    const waiting = task({
      id: "99999999-9999-9999-9999-999999999999",
      title: "等季度预算批复",
      status: "waiting",
      checkBackAt: Date.now() + 30 * day,
    });
    window.pickup = createApi({
      getWorkspaceSnapshot: vi
        .fn()
        .mockResolvedValue(ok(waitingSnapshot([waiting]))),
    });
    render(<App />);
    expect(
      await screen.findByText(/等待中的事项不会自动开始/),
    ).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(25 * day);
    });
    expect(screen.queryByRole("group", { name: "到点回看" })).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(5 * day);
    });
    expect(
      await screen.findByRole("group", { name: "到点回看" }),
    ).toBeInTheDocument();
  } finally {
    vi.useRealTimers();
  }
});

it("generates an editable standup in the daily review and copies the edited text", async () => {
  const done = task({
    id: "abababab-abab-abab-abab-abababababab",
    title: "发布 PickUp 1.4.0",
    status: "done",
  });
  const config = {
    enabled: true,
    configured: true,
    provider: "deepseek",
    apiFormat: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    hasKey: true,
    keyHint: "sk-a••••3f9a",
    reportStyle: "zhStandup",
    autoGenerate: false,
    updatedAt: 1,
  };
  const ai = vi.fn().mockImplementation(async (input: { action: string }) => {
    if (input.action === "generateStandup")
      return ok({
        action: "generateStandup",
        standup: {
          text: "昨天\n· 发布 PickUp 1.4.0",
          model: "deepseek-chat",
          latencyMs: 2800,
          generatedAt: Date.now(),
          dayKey: "2026-12-08",
          completedCount: 1,
          unfinishedCount: 0,
        },
      });
    if (input.action === "copyStandup") return ok({ action: "copyStandup" });
    return ok({ action: "getConfig", config }, 0);
  });
  window.pickup = createApi({
    ai,
    getDailyReview: vi.fn().mockResolvedValue(
      ok({
        dayKey: "2026-12-08",
        startUtc: 1,
        endUtc: 2,
        currentTask: null,
        completedToday: {
          items: [done],
          total: 1,
          offset: 0,
          limit: 50,
          hasMore: false,
        },
        unfinished: [],
        counts: emptyWorkspaceSnapshot().counts,
        nextUp: null,
        nextUpVersion: 0,
      }),
    ),
  });
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "今日收尾" }));
  const dialog = await screen.findByRole("dialog", { name: "把今天收好。" });
  expect(
    await within(dialog).findByText(/将发送今天 1 项已完成、\s*0 项未完成事项/),
  ).toBeInTheDocument();
  expect(ai).not.toHaveBeenCalledWith({ action: "generateStandup" });
  fireEvent.click(within(dialog).getByRole("button", { name: "生成汇报" }));
  const text = await within(dialog).findByRole("textbox", {
    name: "站会汇报内容",
  });
  expect(text).toHaveValue("昨天\n· 发布 PickUp 1.4.0");
  fireEvent.change(text, {
    target: { value: "昨天\n· 发布 1.4.0 三端安装包" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: "复制" }));
  await waitFor(() =>
    expect(ai).toHaveBeenCalledWith({
      action: "copyStandup",
      text: "昨天\n· 发布 1.4.0 三端安装包",
    }),
  );
});
