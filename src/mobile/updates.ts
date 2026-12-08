import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";
import { version } from "../../package.json";
import type {
  AppError,
  PickupAPI,
  Result,
  UpdateDownloadProgress,
} from "../shared/contracts";
import {
  getAvailableRelease,
  latestReleaseUrl,
  repositoryUrl,
  updateDownloadStalledMessage,
  type AvailableRelease,
} from "../shared/releases";

const androidUpdater = registerPlugin<{
  install(options: { version: string; sha256: string }): Promise<void>;
  cancelDownload(): Promise<void>;
  addListener(
    eventName: "downloadProgress",
    listener: (progress: UpdateDownloadProgress) => void,
  ): Promise<PluginListenerHandle>;
}>("PickupUpdater");

function result<T>(value: T): Result<T> {
  return { ok: true, value, revision: 0 };
}

function failure(
  message: string,
  code: AppError["code"] = "SYSTEM_SETTING_ERROR",
): AppError {
  return { ok: false, code, message, retryable: true };
}

function openExternal(url: string) {
  if (Capacitor.isNativePlatform()) window.location.assign(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

export function createMobileUpdates(): Pick<
  PickupAPI,
  | "checkForUpdate"
  | "applyUpdate"
  | "cancelUpdateDownload"
  | "onUpdateDownloadProgress"
  | "openRepository"
> {
  let available: AvailableRelease | null = null;
  return {
    onUpdateDownloadProgress(listener) {
      if (Capacitor.getPlatform() !== "android") return () => {};
      let active = true;
      const registration = androidUpdater
        .addListener("downloadProgress", (progress) => {
          if (active) listener(progress);
        })
        .catch(() => {
          console.error("update-progress-subscription-failed");
        });
      return () => {
        active = false;
        void registration
          .then((handle) => handle?.remove())
          .catch(() => {
            console.error("update-progress-unsubscribe-failed");
          });
      };
    },
    async checkForUpdate() {
      try {
        available = await getAvailableRelease(
          version,
          Capacitor.getPlatform() === "android" ? "android" : "browser",
        );
        return result(available?.offer ?? null);
      } catch {
        return failure("暂时无法检查更新，请检查网络后重试。");
      }
    },
    async applyUpdate() {
      try {
        if (available?.installer) {
          await androidUpdater.install({
            version: available.offer.version,
            sha256: available.installer.sha256,
          });
        } else {
          openExternal(available?.page ?? latestReleaseUrl);
        }
        return result(null);
      } catch (error) {
        switch ((error as { code?: string } | null)?.code) {
          case "UPDATE_DOWNLOAD_CANCELLED":
            return failure("下载已取消。", "UPDATE_DOWNLOAD_CANCELLED");
          case "UPDATE_DOWNLOAD_STALLED":
            return failure(updateDownloadStalledMessage);
          case "INSTALL_PERMISSION":
            return failure("请在系统设置中允许 PickUp 安装应用，再试一次。");
          default:
            return failure("无法下载或打开更新，请检查网络后重试。");
        }
      }
    },
    async cancelUpdateDownload() {
      try {
        if (Capacitor.getPlatform() === "android")
          await androidUpdater.cancelDownload();
        return result(null);
      } catch {
        return failure("暂时无法取消下载，请重试。");
      }
    },
    async openRepository() {
      try {
        openExternal(repositoryUrl);
        return result(null);
      } catch {
        return failure("无法打开 GitHub 仓库。");
      }
    },
  };
}
