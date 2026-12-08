import {
  BrowserWindow,
  app,
  clipboard,
  dialog,
  ipcMain,
  net,
  type IpcMainInvokeEvent,
} from "electron";
import { z, type ZodType } from "zod";
import {
  mainWindowActionSchema,
  moveWidgetSchema,
  updatePreferenceSchema,
  type Result,
} from "../shared/contracts";
import { storeRegistry, type Registered } from "../shared/api-registry";
import type { DesktopHost } from "./desktop";
import type { StoreClient } from "./worker-client";
import type { AccountReply } from "../shared/account-contracts";
import { createDesktopUpdates } from "./updates";
import { localDayRangeUtc } from "../shared/local-date";
import {
  notionInputSchema,
  type NotionReply,
  type WorkerNotionRequest,
} from "../shared/notion-contracts";
import {
  obsidianInputSchema,
  type ObsidianReply,
  type WorkerObsidianRequest,
} from "../shared/obsidian-contracts";
import { decryptSecret, encryptSecret, maskSecret } from "./local-secret";
import { aiInputSchema, type AiReply } from "../shared/ai-contracts";
import { handleAi } from "./ai";

const noInput = z.undefined();
type IpcEntry = Omit<Registered, "run"> & {
  run: (
    ...args: [...Parameters<Registered["run"]>, IpcMainInvokeEvent]
  ) => ReturnType<Registered["run"]>;
};
const registry: IpcEntry[] = [...storeRegistry];
function register<S extends ZodType, V>(
  channel: string,
  schema: S,
  broadcast: boolean,
  run: (
    client: StoreClient,
    input: z.output<S>,
    event: IpcMainInvokeEvent,
  ) => Promise<Result<V>>,
): void {
  registry.push({ channel, schema, broadcast, run: run as IpcEntry["run"] });
}

/** 校验已登记窗口、主 frame 与允许的来源；renderer 参数不构成权限证明。 */
function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || event.senderFrame !== event.sender.mainFrame)
    throw new Error("untrusted-ipc-sender");
  const url = new URL(event.senderFrame.url);
  const devServer = process.env.ELECTRON_RENDERER_URL;
  if (url.protocol === "pickup:" && url.host === "app") return;
  if (!app.isPackaged && devServer && url.origin === new URL(devServer).origin)
    return;
  throw new Error("untrusted-ipc-origin");
}

/**
 * 事务已提交后才广播刷新通知；通知发送失败不影响已提交的结果，
 * 也不会被描述成数据库保存失败。
 */
function notifyStateChanged(revision: number): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) continue;
    try {
      win.webContents.send("pickup:changed", revision);
    } catch {
      console.error("state-changed-notification-failed", { revision });
    }
  }
}

export function registerIpcHandlers(
  client: StoreClient,
  desktop: DesktopHost,
): void {
  client.onStateChanged(notifyStateChanged);
  const updates = createDesktopUpdates(desktop);
  register("pickup:checkForUpdate", noInput, false, updates.checkForUpdate);
  register(
    "pickup:applyUpdate",
    z.literal("restart").optional(),
    false,
    (_client, intent, event) => {
      const frame = event.senderFrame;
      return updates.applyUpdate(intent, (progress) => {
        if (!frame || frame.detached) return;
        try {
          frame.send("pickup:update-download-progress", progress);
        } catch {
          console.error("update-progress-notification-failed");
        }
      });
    },
  );
  register(
    "pickup:cancelUpdateDownload",
    noInput,
    false,
    updates.cancelUpdateDownload,
  );
  register("pickup:openRepository", noInput, false, updates.openRepository);
  register("pickup:copyLoginPayload", noInput, false, async (client) => {
    const result = await client.send<AccountReply>({
      kind: "account",
      input: { action: "getHandoffPayload" },
    });
    if (!result.ok) return result;
    if (!result.value.qrPayload)
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        message: "请先生成有效的电脑登录码。",
        retryable: false,
      };
    try {
      clipboard.writeText(result.value.qrPayload);
      return { ok: true, value: null, revision: result.revision };
    } catch {
      return {
        ok: false,
        code: "SYSTEM_SETTING_ERROR",
        message: "无法写入剪贴板，请稍后重试。",
        retryable: true,
      };
    }
  });
  register("pickup:copyPairingPayload", noInput, false, async (client) => {
    const result = await client.send<string>({ kind: "getPairingPayload" });
    if (!result.ok) return result;
    try {
      clipboard.writeText(result.value);
      return { ok: true, value: null, revision: result.revision };
    } catch {
      return {
        ok: false,
        code: "SYSTEM_SETTING_ERROR",
        message: "无法写入剪贴板，请稍后重试。",
        retryable: true,
      };
    }
  });
  register(
    "pickup:updatePreference",
    updatePreferenceSchema,
    false,
    (_client, input) => desktop.applyPreferencePatch(input),
  );
  register("pickup:showMain", noInput, false, () => desktop.showMain());
  register(
    "pickup:controlMainWindow",
    mainWindowActionSchema,
    false,
    (_client, action) => desktop.controlMainWindow(action),
  );
  register("pickup:showCapture", noInput, false, () => desktop.showCapture());
  register("pickup:hideCapture", noInput, false, () => desktop.hideCapture());
  register("pickup:hideWidget", noInput, false, () => desktop.hideWidget());
  register("pickup:moveWidget", moveWidgetSchema, false, (_client, input) =>
    desktop.moveWidget(input),
  );
  register(
    "pickup:setWidgetExpanded",
    z.boolean(),
    false,
    (_client, expanded) => desktop.setWidgetExpanded(expanded),
  );
  register("pickup:quit", noInput, false, () => desktop.quit());
  register(
    "pickup:notion",
    notionInputSchema,
    false,
    async (client, input): Promise<Result<NotionReply>> => {
      const payload: WorkerNotionRequest = { input };

      if (
        input.action === "getDailyExportStatus" ||
        input.action === "exportDailyReview"
      ) {
        payload.dayRange = localDayRangeUtc(Date.now());
      }

      if (input.action === "saveConfig" && input.token !== undefined) {
        try {
          payload.encryptedToken = encryptSecret(input.token, "Notion Token");
          payload.tokenHint = maskSecret(input.token);
        } catch {
          return {
            ok: false,
            code: "SYSTEM_SETTING_ERROR",
            message: "无法加密保存 Notion Token，请检查系统密钥链状态。",
            retryable: false,
          };
        }
      }

      const needsToken =
        input.action === "testConnection" ||
        input.action === "listTargets" ||
        input.action === "fetchImportItems" ||
        input.action === "exportDailyReview" ||
        input.action === "writeBackTask";

      if (needsToken) {
        const inlineToken =
          (input.action === "testConnection" ||
            input.action === "listTargets") &&
          input.token
            ? input.token
            : "";
        if (inlineToken) {
          payload.plainToken = inlineToken;
        } else {
          const encResult = await client.send<string>({
            kind: "getNotionEncryptedToken",
          });
          if (!encResult.ok) return encResult;
          try {
            payload.plainToken = decryptSecret(encResult.value, "Notion Token");
          } catch (error) {
            return {
              ok: false,
              code: "SYSTEM_SETTING_ERROR",
              message:
                error instanceof Error
                  ? error.message
                  : "无法解密本机 Notion Token，请重新保存。",
              retryable: false,
            };
          }
        }
      }

      const result = await client.send<NotionReply>(
        { kind: "notion", payload },
        { timeoutMs: 30_000 },
      );
      if (
        result.ok &&
        input.action === "importItems" &&
        result.value.action === "importItems" &&
        result.value.importedCount > 0
      ) {
        notifyStateChanged(result.revision);
      }
      return result;
    },
  );
  register(
    "pickup:obsidian",
    obsidianInputSchema,
    false,
    async (client, input): Promise<Result<ObsidianReply>> => {
      if (input.action === "pickVault") {
        const owner = BrowserWindow.getFocusedWindow();
        const opts: Electron.OpenDialogOptions = {
          title: "选择 Obsidian Vault 目录",
          properties: ["openDirectory", "createDirectory"],
        };
        const picked = owner
          ? await dialog.showOpenDialog(owner, opts)
          : await dialog.showOpenDialog(opts);
        return {
          ok: true,
          value: {
            action: "pickVault",
            vaultPath: picked.canceled ? null : (picked.filePaths[0] ?? null),
          },
          revision: 0,
        };
      }

      const payload: WorkerObsidianRequest = { input };
      if (
        input.action === "getDailyExportStatus" ||
        input.action === "exportDailyReview"
      ) {
        payload.dayRange = localDayRangeUtc(Date.now());
      }

      const result = await client.send<ObsidianReply>(
        { kind: "obsidian", payload },
        { timeoutMs: 30_000 },
      );
      if (
        result.ok &&
        input.action === "importItems" &&
        result.value.action === "importItems" &&
        result.value.importedCount > 0
      ) {
        notifyStateChanged(result.revision);
      }
      return result;
    },
  );
  register(
    "pickup:ai",
    aiInputSchema,
    false,
    async (client, input): Promise<Result<AiReply>> => {
      if (input.action !== "copyStandup")
        return handleAi(client, input, (url, init) => net.fetch(url, init));
      try {
        clipboard.writeText(input.text);
        return { ok: true, value: { action: "copyStandup" }, revision: 0 };
      } catch {
        return {
          ok: false,
          code: "SYSTEM_SETTING_ERROR",
          message: "无法写入剪贴板，请稍后重试。",
          retryable: true,
        };
      }
    },
  );
  register("pickup:getDesktopState", noInput, false, () =>
    desktop.getDesktopState(),
  );
  register(
    "pickup:clearLocalData",
    noInput,
    false,
    (_client, _input, event) => {
      if (
        !event.senderFrame ||
        new URL(event.senderFrame.url).searchParams.has("window")
      )
        return Promise.resolve({
          ok: false,
          code: "VALIDATION_ERROR",
          message: "请在主窗口的设置中清空数据。",
          retryable: false,
        });
      return desktop.clearLocalData();
    },
  );
  let resetting = false;
  let pendingWrites = 0;
  for (const entry of registry) {
    ipcMain.handle(entry.channel, async (event, raw: unknown) => {
      try {
        assertTrustedSender(event);
      } catch {
        console.error("rejected-ipc-request", { channel: entry.channel });
        return {
          ok: false,
          code: "VALIDATION_ERROR",
          message: "请求来源不可信，已拒绝处理。",
          retryable: false,
        } satisfies Result<never>;
      }
      const parsed = entry.schema.safeParse(raw);
      if (!parsed.success)
        return {
          ok: false,
          code: "VALIDATION_ERROR",
          message: "提交内容不符合要求，请检查后重试。",
          retryable: false,
        } satisfies Result<never>;
      const reset = entry.channel === "pickup:clearLocalData";
      const writes =
        entry.broadcast ||
        [
          "pickup:saveDraft",
          "pickup:clearDraft",
          "pickup:updatePreference",
          "pickup:ai",
          "pickup:notion",
          "pickup:obsidian",
          "pickup:hideWidget",
          "pickup:showCapture",
          "pickup:quit",
          "pickup:applyUpdate",
        ].includes(entry.channel);
      if ((reset && (resetting || pendingWrites > 0)) || (writes && resetting))
        return {
          ok: false,
          code: "STATE_CONFLICT",
          message: "请等待当前操作完成后重试。",
          retryable: true,
        } satisfies Result<never>;
      if (reset) resetting = true;
      if (writes) pendingWrites++;
      try {
        const result = await entry.run(client, parsed.data, event);
        if (entry.broadcast && result.ok) notifyStateChanged(result.revision);
        return result;
      } finally {
        if (reset) resetting = false;
        if (writes) pendingWrites--;
      }
    });
  }
}

export function registeredChannels(): string[] {
  return registry.map((entry) => entry.channel);
}
