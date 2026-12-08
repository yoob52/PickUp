import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  app,
  globalShortcut,
  ipcMain,
  nativeImage,
  powerMonitor,
  screen,
} from "electron";
import logo from "../../docs/logo.png?asset";
import type {
  ClearLocalDataValue,
  DesktopState,
  MainWindowAction,
  MoveWidgetInput,
  PreferenceState,
  Preferences,
  Result,
  UpdatePreferenceInput,
  UpdatePreferenceValue,
  WindowAction,
  WindowActionValue,
  WorkspaceSnapshot,
} from "../shared/contracts";
import {
  DEFAULT_PREFERENCES,
  LOCAL_RESET_BACKUP_WARNING_QUERY,
} from "../shared/contracts";
import {
  TASK_PRIORITY_LABEL,
  dueEtaReminders,
  nextEtaReminderAt,
} from "../shared/task";
import type { StoreClient } from "./worker-client";
import {
  defaultWidgetBounds,
  floatingWidgetBounds,
  WIDGET_ORB_SIZE as ORB_SIZE,
  type Rect,
} from "./bounds";

export type WindowKind = "main" | "capture" | "widget";

export type DesktopHost = {
  start(): Promise<void>;
  isQuitting(): boolean;
  showMain(): Promise<Result<WindowActionValue>>;
  controlMainWindow(
    action: MainWindowAction,
  ): Promise<Result<WindowActionValue>>;
  showCapture(): Promise<Result<WindowActionValue>>;
  hideCapture(): Promise<Result<WindowActionValue>>;
  hideWidget(): Promise<Result<WindowActionValue>>;
  setWidgetExpanded(expanded: boolean): Promise<Result<boolean>>;
  moveWidget(input: MoveWidgetInput): Promise<Result<boolean>>;
  quit(
    afterDraftSaved?: () => Promise<void>,
  ): Promise<Result<WindowActionValue>>;
  getDesktopState(): Promise<Result<DesktopState>>;
  clearLocalData(): Promise<Result<ClearLocalDataValue>>;
  applyPreferencePatch(
    input: UpdatePreferenceInput,
  ): Promise<Result<UpdatePreferenceValue>>;
};

type Options = {
  store: StoreClient;
  e2eMode: boolean;
  preload: string;
  loadURL: (win: BrowserWindow, kind: WindowKind) => Promise<void>;
};

const PREPARE_CLOSE_TIMEOUT_MS = 2_500;
const BOUNDS_SAVE_MS = 400;
const EXPANDED_HEIGHT = 248;
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

function windowResult(action: WindowAction): Result<WindowActionValue> {
  return { ok: true, value: { type: "window", action }, revision: 0 };
}

function asError(
  code:
    | "SHORTCUT_CONFLICT"
    | "SYSTEM_SETTING_ERROR"
    | "STORAGE_ERROR"
    | "STATE_CONFLICT",
  message: string,
  retryable: boolean,
): Result<never> {
  return { ok: false, code, message, retryable };
}

function normalizeAccelerator(value: string): string {
  return value
    .trim()
    .replace(/\s+/g, "")
    .replace(/Ctrl/gi, "Control")
    .replace(/Cmd/gi, "Command")
    .replace(/Win/gi, "Super");
}

export function createDesktop(options: Options): DesktopHost {
  const { store, e2eMode, preload, loadURL } = options;
  const appIcon = nativeImage.createFromPath(logo);
  const skipOs = e2eMode;
  let quitting = false;
  let clearingLocalData = false;
  let main: BrowserWindow | undefined;
  let capture: BrowserWindow | undefined;
  let widget: BrowserWindow | undefined;
  let widgetExpanded = false;
  let widgetCardBounds: Rect | undefined;
  let widgetLayoutBounds: Rect | undefined;
  let tray: Tray | undefined;
  let registeredAccelerator = "";
  let acceleratorRegistered = false;
  let loginApplied = false;
  let boundsTimer: NodeJS.Timeout | undefined;
  let etaReminderTimer: NodeJS.Timeout | undefined;
  const reminderFile = join(app.getPath("userData"), "eta-reminders-sent.json");
  const sentEtaReminders = new Map<string, number>();
  try {
    const raw = JSON.parse(readFileSync(reminderFile, "utf8")) as Record<
      string,
      number
    >;
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [k, eta] of Object.entries(raw)) {
      if (typeof eta === "number" && eta >= cutoff) {
        sentEtaReminders.set(k, eta);
      }
    }
  } catch {
    // Missing or unreadable reminder cache starts empty.
  }

  function persistSentEtaReminders(now: number): void {
    const cutoff = now - 24 * 60 * 60 * 1000;
    const obj: Record<string, number> = {};
    for (const [k, eta] of sentEtaReminders) {
      if (eta >= cutoff) obj[k] = eta;
      else sentEtaReminders.delete(k);
    }
    try {
      writeFileSync(reminderFile, JSON.stringify(obj), "utf8");
    } catch {
      // Non-fatal: in-memory deduplication remains active for this session.
    }
  }
  let flushingCapture = false;
  const kinds = new WeakMap<BrowserWindow, WindowKind>();

  const webPreferences = {
    preload,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
  } as const;

  function attachGuards(win: BrowserWindow): void {
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.webContents.session.setPermissionRequestHandler(
      (_contents, _permission, callback) => callback(false),
    );
  }

  async function createWindow(
    kind: WindowKind,
    extra: Electron.BrowserWindowConstructorOptions,
  ): Promise<BrowserWindow> {
    const win = new BrowserWindow({
      show: false,
      icon: appIcon,
      backgroundColor: kind === "main" ? "#f3f3f0" : "#ffffff",
      webPreferences,
      ...extra,
    });
    win.setMenu(null);
    kinds.set(win, kind);
    attachGuards(win);
    await loadURL(win, kind);
    return win;
  }

  function broadcast(channel: string): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
      try {
        win.webContents.send(channel);
      } catch {
        console.error("desktop-broadcast-failed", { channel });
      }
    }
  }

  async function readPreferences(): Promise<PreferenceState> {
    const result = await store.send<PreferenceState>({
      kind: "getPreferences",
    });
    if (result.ok) return result.value;
    return { values: DEFAULT_PREFERENCES, version: 0 };
  }

  async function writePatch(
    patch: UpdatePreferenceInput["patch"],
    expectedVersion: number,
  ): Promise<Result<UpdatePreferenceValue>> {
    return store.send<UpdatePreferenceValue>({
      kind: "updatePreference",
      input: { patch, expectedVersion },
    });
  }

  function askPrepareClose(win: BrowserWindow): Promise<boolean> {
    if (win.isDestroyed() || win.webContents.isDestroyed())
      return Promise.resolve(true);
    if (win.webContents.isLoadingMainFrame()) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        ipcMain.removeListener("pickup:prepare-close-result", onResult);
        resolve(false);
      }, PREPARE_CLOSE_TIMEOUT_MS);
      function onResult(event: Electron.IpcMainEvent, ok: unknown): void {
        if (event.sender !== win.webContents) return;
        clearTimeout(timer);
        ipcMain.removeListener("pickup:prepare-close-result", onResult);
        resolve(ok === true);
      }
      ipcMain.on("pickup:prepare-close-result", onResult);
      try {
        win.webContents.send("pickup:prepare-close");
      } catch {
        clearTimeout(timer);
        ipcMain.removeListener("pickup:prepare-close-result", onResult);
        resolve(true);
      }
    });
  }

  async function flushCaptureDraft(): Promise<boolean> {
    if (!capture || capture.isDestroyed()) return true;
    if (flushingCapture) return false;
    flushingCapture = true;
    try {
      return await askPrepareClose(capture);
    } finally {
      flushingCapture = false;
    }
  }

  async function ensureMain(): Promise<BrowserWindow> {
    if (main && !main.isDestroyed()) return main;
    main = await createWindow("main", {
      width: 1120,
      height: 780,
      minWidth: 600,
      minHeight: 540,
      title: "接着 PickUp",
      frame: false,
    });
    main.on("close", (event) => {
      if (quitting) return;
      event.preventDefault();
      main?.hide();
    });
    return main;
  }

  async function ensureCapture(): Promise<BrowserWindow> {
    if (capture && !capture.isDestroyed()) return capture;
    capture = await createWindow("capture", {
      width: 520,
      height: 420,
      minWidth: 420,
      minHeight: 320,
      skipTaskbar: true,
      title: "记下新一件事",
      titleBarStyle: "hidden",
      titleBarOverlay: { color: "#ffffff", symbolColor: "#15171c", height: 40 },
    });
    capture.on("close", (event) => {
      if (quitting) return;
      event.preventDefault();
      void (async () => {
        const saved = await flushCaptureDraft();
        if (saved) capture?.hide();
        else {
          capture?.show();
          capture?.focus();
        }
      })();
    });
    return capture;
  }

  function applyWidgetChrome(values: Preferences): void {
    if (!widget || widget.isDestroyed()) return;
    widget.setAlwaysOnTop(values.widgetPinned);
    if (!widgetCardBounds) {
      const stored = values.widgetBounds;
      widgetCardBounds = stored
        ? {
            ...stored,
            width: Math.max(360, stored.width),
            height: Math.max(EXPANDED_HEIGHT, stored.height),
          }
        : {
            ...defaultWidgetBounds(screen.getPrimaryDisplay().workArea, false),
            width: 360,
          };
    }
    layoutWidget();
  }

  function layoutWidget(): void {
    if (!widget || widget.isDestroyed() || !widgetCardBounds) return;
    const anchor = {
      x: widgetCardBounds.x + widgetCardBounds.width - ORB_SIZE,
      y: widgetCardBounds.y,
      width: ORB_SIZE,
      height: ORB_SIZE,
    };
    const area = screen.getDisplayMatching(anchor).workArea;
    const orb = floatingWidgetBounds(widgetCardBounds, area, false);
    widgetCardBounds = {
      ...widgetCardBounds,
      x: orb.x + ORB_SIZE - widgetCardBounds.width,
      y: orb.y,
    };
    widgetLayoutBounds = floatingWidgetBounds(
      widgetCardBounds,
      area,
      widgetExpanded,
    );
    widget.setBounds(widgetLayoutBounds);
  }

  async function moveWidget(input: MoveWidgetInput): Promise<Result<boolean>> {
    if (!widget || widget.isDestroyed() || !widgetCardBounds || widgetExpanded)
      return { ok: true, value: false, revision: 0 };
    widgetCardBounds = {
      ...widgetCardBounds,
      x: input.x + ORB_SIZE - widgetCardBounds.width,
      y: input.y,
    };
    layoutWidget();
    queueBoundsSave();
    return { ok: true, value: true, revision: 0 };
  }

  async function setWidgetExpanded(
    expanded: boolean,
  ): Promise<Result<boolean>> {
    widgetExpanded = expanded;
    layoutWidget();
    return { ok: true, value: expanded, revision: 0 };
  }

  function queueBoundsSave(): void {
    if (clearingLocalData || !widget || widget.isDestroyed() || skipOs) return;
    clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      void persistWidgetBounds();
    }, BOUNDS_SAVE_MS);
  }

  async function persistWidgetBounds(): Promise<void> {
    if (!widget || widget.isDestroyed()) return;
    const bounds = widgetCardBounds;
    if (!bounds) return;
    const prefs = await readPreferences();
    if (clearingLocalData || !widget || widget.isDestroyed()) return;
    const next = {
      x: Math.round(bounds.x),
      y: Math.round(bounds.y),
      width: Math.round(bounds.width),
      height: Math.round(bounds.height),
    };
    const current = prefs.values.widgetBounds;
    if (
      current &&
      current.x === next.x &&
      current.y === next.y &&
      current.width === next.width &&
      current.height === next.height
    )
      return;
    await writePatch({ widgetBounds: next }, prefs.version);
  }

  async function ensureWidget(values: Preferences): Promise<void> {
    if (!values.widgetEnabled) {
      if (widget && !widget.isDestroyed()) {
        clearTimeout(boundsTimer);
        await persistWidgetBounds();
        widget.destroy();
        widget = undefined;
      }
      return;
    }
    if (!widget || widget.isDestroyed()) {
      widgetExpanded = false;
      widgetCardBounds = undefined;
      const bounds =
        values.widgetBounds ??
        defaultWidgetBounds(
          screen.getPrimaryDisplay().workArea,
          values.widgetCollapsed,
        );
      widget = await createWindow("widget", {
        x: bounds.x,
        y: bounds.y,
        width: ORB_SIZE,
        height: ORB_SIZE,
        transparent: true,
        backgroundColor: "#00000000",
        hasShadow: false,
        frame: false,
        skipTaskbar: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        title: "接着 PickUp",
      });
      widget.setAlwaysOnTop(values.widgetPinned);
      widget.on("moved", () => {
        if (!widget || !widgetCardBounds || !widgetLayoutBounds) return;
        const bounds = widget.getBounds();
        const dx = bounds.x - widgetLayoutBounds.x;
        const dy = bounds.y - widgetLayoutBounds.y;
        if (!dx && !dy) return;
        widgetCardBounds = {
          ...widgetCardBounds,
          x: widgetCardBounds.x + dx,
          y: widgetCardBounds.y + dy,
        };
        widgetLayoutBounds = bounds;
        queueBoundsSave();
      });
      widget.on("close", (event) => {
        if (quitting) return;
        event.preventDefault();
        void hideWidget();
      });
    }
    applyWidgetChrome(values);
    if (!e2eMode) widget.show();
  }

  function registerAccelerator(accelerator: string): boolean {
    const next = normalizeAccelerator(accelerator);
    if (!next) return false;
    if (registeredAccelerator === next && acceleratorRegistered) return true;
    const ok = globalShortcut.register(next, () => {
      void showCapture();
    });
    if (!ok) return false;
    if (registeredAccelerator && registeredAccelerator !== next)
      globalShortcut.unregister(registeredAccelerator);
    registeredAccelerator = next;
    acceleratorRegistered = true;
    return true;
  }

  function applyLoginItem(enabled: boolean): boolean {
    if (skipOs) {
      loginApplied = enabled;
      return true;
    }
    try {
      const settings = app.isPackaged
        ? { openAtLogin: enabled }
        : {
            openAtLogin: enabled,
            path: process.execPath,
            args: [app.getAppPath()],
          };
      app.setLoginItemSettings(settings);
      loginApplied = app.getLoginItemSettings().openAtLogin === enabled;
      return loginApplied;
    } catch {
      loginApplied = false;
      return false;
    }
  }

  function actualLoginItem(): boolean {
    if (skipOs) return loginApplied;
    try {
      return app.getLoginItemSettings().openAtLogin;
    } catch {
      return false;
    }
  }

  function createTray(): void {
    if (tray) return;
    tray = new Tray(appIcon.resize({ width: 32, height: 32 }));
    tray.setToolTip("接着 PickUp");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "打开 PickUp", click: () => void showMain() },
        { label: "记一件事", click: () => void showCapture() },
        { type: "separator" },
        { label: "完全退出", click: () => void quit() },
      ]),
    );
    tray.on("click", () => {
      void showMain();
    });
  }

  function listenSystem(): void {
    const relayout = () => {
      void readPreferences().then((prefs) => {
        if (widget && !widget.isDestroyed() && prefs.values.widgetEnabled)
          applyWidgetChrome(prefs.values);
      });
    };
    screen.on("display-added", relayout);
    screen.on("display-removed", relayout);
    screen.on("display-metrics-changed", relayout);
    powerMonitor.on("resume", () => {
      broadcast("pickup:day-invalidated");
      relayout();
    });
    powerMonitor.on("unlock-screen", () => broadcast("pickup:day-invalidated"));
  }

  async function showMain(): Promise<Result<WindowActionValue>> {
    const win = await ensureMain();
    if (win.isMinimized()) win.restore();
    if (!e2eMode) win.show();
    win.focus();
    return windowResult("showMain");
  }

  async function showCapture(): Promise<Result<WindowActionValue>> {
    if (clearingLocalData)
      return asError("STATE_CONFLICT", "正在清空本机数据，请稍候。", true);
    const win = await ensureCapture();
    if (win.isMinimized()) win.restore();
    win.setAlwaysOnTop(true, "floating");
    win.show();
    win.focus();
    win.webContents.focus();
    win.webContents.send("pickup:capture-shown");
    return windowResult("showCapture");
  }

  async function hideCapture(): Promise<Result<WindowActionValue>> {
    if (capture && !capture.isDestroyed()) {
      capture.setAlwaysOnTop(false);
      capture.hide();
    }
    return windowResult("hideCapture");
  }

  async function hideWidget(): Promise<Result<WindowActionValue>> {
    const prefs = await readPreferences();
    if (prefs.values.widgetEnabled) {
      const written = await writePatch({ widgetEnabled: false }, prefs.version);
      if (!written.ok) return written;
    }
    if (widget && !widget.isDestroyed()) {
      clearTimeout(boundsTimer);
      await persistWidgetBounds();
      widget.hide();
      widget.destroy();
      widget = undefined;
    }
    return windowResult("hideWidget");
  }

  async function applyPreferencePatch(
    input: UpdatePreferenceInput,
  ): Promise<Result<UpdatePreferenceValue>> {
    const nextAccelerator = input.patch.accelerator;
    let previousAccelerator = registeredAccelerator;
    if (typeof nextAccelerator === "string") {
      const normalized = normalizeAccelerator(nextAccelerator);
      if (!normalized)
        return asError("SHORTCUT_CONFLICT", "请填写有效的快捷键组合。", false);
      if (!registerAccelerator(normalized)) {
        if (previousAccelerator) registerAccelerator(previousAccelerator);
        return asError(
          "SHORTCUT_CONFLICT",
          "快捷键无法注册，可能已被其他程序占用。请更换组合，主窗口仍可记一件事。",
          false,
        );
      }
      input = {
        ...input,
        patch: { ...input.patch, accelerator: normalized },
      };
    }
    const nextLogin = input.patch.launchAtLogin;
    const previousLogin = actualLoginItem();
    if (typeof nextLogin === "boolean") {
      if (!applyLoginItem(nextLogin)) {
        applyLoginItem(previousLogin);
        return asError(
          "SYSTEM_SETTING_ERROR",
          "开机启动未能写入系统登录项。当前开关仍显示真实状态。",
          true,
        );
      }
    }
    const saved = await writePatch(input.patch, input.expectedVersion);
    if (!saved.ok) {
      if (typeof nextAccelerator === "string" && previousAccelerator)
        registerAccelerator(previousAccelerator);
      if (typeof nextLogin === "boolean") applyLoginItem(previousLogin);
      return saved;
    }
    const values = saved.value.preferences.values;
    if (
      input.patch.widgetEnabled !== undefined ||
      input.patch.widgetPinned !== undefined ||
      input.patch.widgetCollapsed !== undefined ||
      input.patch.widgetBounds !== undefined
    )
      await ensureWidget(values);
    if (input.patch.etaReminderEnabled !== undefined)
      void refreshEtaReminders();
    return saved;
  }

  async function refreshEtaReminders(): Promise<void> {
    clearTimeout(etaReminderTimer);
    etaReminderTimer = undefined;
    if (quitting || clearingLocalData || e2eMode) return;
    const prefs = await readPreferences();
    if (!prefs.values.etaReminderEnabled) return;
    const snapshot = await store.send<WorkspaceSnapshot>({
      kind: "getWorkspaceSnapshot",
    });
    if (!snapshot.ok || clearingLocalData) return;
    const now = Date.now();
    const tasks = snapshot.value.unfinished;
    if (Notification.isSupported()) {
      let sentAny = false;
      for (const task of dueEtaReminders(tasks, now)) {
        const key = `${task.id}:${task.etaAt}`;
        if (sentEtaReminders.has(key)) continue;
        sentEtaReminders.set(key, task.etaAt ?? now);
        sentAny = true;
        const mins = Math.max(
          1,
          Math.round(((task.etaAt ?? now) - now) / 60_000),
        );
        const prefix =
          task.priority !== null
            ? `${TASK_PRIORITY_LABEL[task.priority]} `
            : "";
        const notification = new Notification({
          title: `${prefix}任务即将到期`,
          body: `${task.title}（距离 ETA 还有约 ${mins} 分钟）`,
          silent: false,
        });
        notification.on("click", () => {
          void showMain();
        });
        notification.show();
      }
      if (sentAny) persistSentEtaReminders(now);
    }
    const next = nextEtaReminderAt(tasks, now);
    if (next !== null) {
      const delay = Math.min(
        Math.max(next - Date.now(), 1_000),
        MAX_TIMER_DELAY_MS,
      );
      etaReminderTimer = setTimeout(() => {
        void refreshEtaReminders();
      }, delay);
    }
  }

  async function getDesktopState(): Promise<Result<DesktopState>> {
    const prefs = await readPreferences();
    return {
      ok: true,
      revision: 0,
      value: {
        accelerator: registeredAccelerator || prefs.values.accelerator,
        acceleratorRegistered,
        launchAtLogin: prefs.values.launchAtLogin,
        launchAtLoginApplied: actualLoginItem() === prefs.values.launchAtLogin,
        widgetVisible: Boolean(
          widget && !widget.isDestroyed() && widget.isVisible(),
        ),
      },
    };
  }

  async function clearLocalData(): Promise<Result<ClearLocalDataValue>> {
    if (quitting || clearingLocalData)
      return asError("STATE_CONFLICT", "请等待当前操作完成后重试。", true);
    clearingLocalData = true;
    clearTimeout(boundsTimer);
    clearTimeout(etaReminderTimer);
    const previousLogin = actualLoginItem();
    try {
      if (previousLogin && !applyLoginItem(false))
        return asError(
          "SYSTEM_SETTING_ERROR",
          "无法关闭开机启动，未清空本机数据。",
          true,
        );
      try {
        rmSync(reminderFile, { force: true });
      } catch {
        if (previousLogin) applyLoginItem(true);
        return asError(
          "STORAGE_ERROR",
          "无法清除本机提醒记录，请检查存储权限后重试。",
          true,
        );
      }
      const result = await store.send<ClearLocalDataValue>(
        { kind: "clearLocalData" },
        { timeoutMs: 120_000 },
      );
      if (!result.ok) {
        if (previousLogin && result.code !== "OUTCOME_UNKNOWN")
          applyLoginItem(true);
        return result;
      }

      sentEtaReminders.clear();
      capture?.destroy();
      capture = undefined;
      widget?.destroy();
      widget = undefined;
      if (registeredAccelerator)
        globalShortcut.unregister(registeredAccelerator);
      registeredAccelerator = "";
      acceleratorRegistered = registerAccelerator(
        DEFAULT_PREFERENCES.accelerator,
      );
      try {
        await ensureWidget(DEFAULT_PREFERENCES);
      } catch {
        console.error("reset-widget-recreation-failed");
      }
      if (main && !main.isDestroyed()) {
        if (result.value.backupsCleared) main.webContents.reload();
        else {
          const url = new URL(main.webContents.getURL());
          url.searchParams.set(LOCAL_RESET_BACKUP_WARNING_QUERY, "1");
          void main.loadURL(url.href).catch(() => {
            console.error("reset-workspace-reload-failed");
          });
        }
      }
      return result;
    } finally {
      clearingLocalData = false;
      void refreshEtaReminders();
    }
  }

  async function quit(
    afterDraftSaved?: () => Promise<void>,
  ): Promise<Result<WindowActionValue>> {
    if (quitting)
      return afterDraftSaved
        ? asError(
            "SYSTEM_SETTING_ERROR",
            "应用正在退出，请重新打开后再试。",
            true,
          )
        : windowResult("quit");
    const saved = await flushCaptureDraft();
    if (!saved) {
      await showCapture();
      return asError(
        "STORAGE_ERROR",
        "还有未保存的快速记录草稿。窗口已保留，请处理后再退出。",
        true,
      );
    }
    quitting = true;
    if (afterDraftSaved) {
      try {
        await afterDraftSaved();
      } catch (error) {
        quitting = false;
        throw error;
      }
    }
    clearTimeout(boundsTimer);
    clearTimeout(etaReminderTimer);
    if (widget && !widget.isDestroyed()) await persistWidgetBounds();
    if (registeredAccelerator) globalShortcut.unregisterAll();
    acceleratorRegistered = false;
    tray?.destroy();
    tray = undefined;
    await store.close();
    app.quit();
    return windowResult("quit");
  }

  async function start(): Promise<void> {
    const prefs = await readPreferences();
    acceleratorRegistered = registerAccelerator(prefs.values.accelerator);
    applyLoginItem(prefs.values.launchAtLogin);
    await ensureMain();
    await ensureCapture();
    await ensureWidget(prefs.values);
    if (!e2eMode) main?.show();
    createTray();
    listenSystem();
    store.onStateChanged(() => {
      void refreshEtaReminders();
    });
    void refreshEtaReminders();
  }

  return {
    start,
    isQuitting: () => quitting,
    showMain,
    async controlMainWindow(action) {
      const win = await ensureMain();
      if (action === "minimize") win.minimize();
      else if (action === "toggleMaximize") {
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
      } else win.close();
      return windowResult(action);
    },
    showCapture,
    hideCapture,
    hideWidget,
    setWidgetExpanded,
    moveWidget,
    quit,
    getDesktopState,
    clearLocalData,
    applyPreferencePatch,
  };
}
