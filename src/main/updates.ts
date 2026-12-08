import { app, net, shell } from "electron";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createWriteStream, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import {
  getAvailableRelease,
  latestReleaseUrl,
  repositoryUrl,
  updateDownloadStalledMessage,
  type AvailableRelease,
  type UpdateOffer,
} from "../shared/releases";
import type {
  AppError,
  Result,
  UpdateDownloadProgress,
} from "../shared/contracts";
import type { DesktopHost } from "./desktop";

const connectTimeoutMs = 15_000;
const idleTimeoutMs = 30_000;
const downloadCancelled = Symbol("update-download-cancelled");
const downloadStalled = Symbol("update-download-stalled");

function updateError(
  message: string,
  code: AppError["code"] = "SYSTEM_SETTING_ERROR",
): AppError {
  return { ok: false, code, message, retryable: true };
}

export function createDesktopUpdates(desktop: Pick<DesktopHost, "quit">) {
  let available: AvailableRelease | null = null;
  let staged: { path: string; offer: UpdateOffer } | undefined;
  let applying = false;
  let download: AbortController | undefined;

  return {
    async cancelUpdateDownload(): Promise<Result<null>> {
      download?.abort(downloadCancelled);
      return { ok: true, value: null, revision: 0 };
    },
    async checkForUpdate(): Promise<Result<UpdateOffer | null>> {
      if (staged) return { ok: true, value: staged.offer, revision: 0 };
      try {
        available = await getAvailableRelease(
          app.getVersion(),
          process.platform === "win32" && app.isPackaged
            ? "windows"
            : "browser",
          net.fetch,
        );
        return {
          ok: true,
          value: available?.installer
            ? { ...available.offer, action: "download" }
            : (available?.offer ?? null),
          revision: 0,
        };
      } catch {
        return updateError("暂时无法检查更新，请检查网络后重试。");
      }
    },
    async applyUpdate(
      intent?: "restart",
      onProgress?: (progress: UpdateDownloadProgress) => void,
    ): Promise<Result<UpdateOffer | null>> {
      if (applying) return updateError("正在处理更新，请稍候。");
      applying = true;
      let folder: string | undefined;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        if (intent === "restart") {
          if (!staged) return updateError("请先下载更新。");
          const { path } = staged;
          const quit = await desktop.quit(async () => {
            const child = spawn(path, [], { detached: true, stdio: "ignore" });
            await once(child, "spawn");
            child.unref();
            staged = undefined;
          });
          if (!quit.ok) return quit;
          return { ok: true, value: null, revision: 0 };
        }
        if (staged) return { ok: true, value: staged.offer, revision: 0 };
        const version = available?.offer.version;
        const installer = available?.installer;
        if (!version || !installer) {
          await shell.openExternal(available?.page ?? latestReleaseUrl);
        } else {
          const controller = new AbortController();
          download = controller;
          const signal = AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(300_000),
          ]);
          const stopStalledDownload = () => controller.abort(downloadStalled);
          timeout = setTimeout(stopStalledDownload, connectTimeoutMs);
          folder = await mkdtemp(join(app.getPath("temp"), "pickup-update-"));
          const path = join(folder, basename(new URL(installer.url).pathname));
          signal.throwIfAborted();
          const response = await net.fetch(installer.url, { signal });
          if (!response.ok || !response.body)
            throw new Error("update-download-failed");
          clearTimeout(timeout);
          const idleTimeout = setTimeout(stopStalledDownload, idleTimeoutMs);
          timeout = idleTimeout;
          const length = Number(response.headers.get("content-length"));
          const encoding = response.headers.get("content-encoding");
          const totalBytes =
            Number.isSafeInteger(length) &&
            length > 0 &&
            (!encoding || encoding === "identity")
              ? length
              : null;
          const started = performance.now();
          let lastReport = started;
          let receivedBytes = 0;
          let reportedBytes = 0;
          function report(now: number) {
            const elapsed = now - started;
            onProgress?.({
              receivedBytes,
              totalBytes,
              bytesPerSecond:
                receivedBytes > 0 && elapsed > 0
                  ? (receivedBytes * 1000) / elapsed
                  : null,
            });
            lastReport = now;
            reportedBytes = receivedBytes;
          }
          report(started);
          const hash = createHash("sha256");
          const verify = new Transform({
            transform(chunk: Buffer, _encoding, done) {
              if (chunk.length > 0) idleTimeout.refresh();
              hash.update(chunk);
              receivedBytes += chunk.length;
              const now = performance.now();
              if (now - lastReport >= 200) report(now);
              done(null, chunk);
            },
          });
          await pipeline(
            Readable.fromWeb(
              response.body as unknown as ReadableStream<Uint8Array>,
            ),
            verify,
            createWriteStream(path, { flags: "wx" }),
            { signal },
          );
          signal.throwIfAborted();
          if (reportedBytes !== receivedBytes) report(performance.now());
          if (hash.digest("hex") !== installer.sha256)
            throw new Error("update-checksum-mismatch");
          const stagedFolder = folder;
          app.once("will-quit", () => {
            if (staged?.path !== path) return;
            try {
              rmSync(stagedFolder, { recursive: true, force: true });
            } catch {
              console.error("update-cleanup-failed");
            }
          });
          staged = { path, offer: { version, action: "restart" } };
          return { ok: true, value: staged.offer, revision: 0 };
        }
        return { ok: true, value: null, revision: 0 };
      } catch {
        if (download?.signal.reason === downloadCancelled)
          return updateError("下载已取消。", "UPDATE_DOWNLOAD_CANCELLED");
        if (download?.signal.reason === downloadStalled)
          return updateError(updateDownloadStalledMessage);
        return updateError("无法打开或安装更新，请检查网络后重试。");
      } finally {
        clearTimeout(timeout);
        download = undefined;
        if (folder && !staged)
          await rm(folder, { recursive: true, force: true }).catch(() => {
            console.error("update-cleanup-failed");
          });
        applying = false;
      }
    },
    async openRepository(): Promise<Result<null>> {
      try {
        await shell.openExternal(repositoryUrl);
        return { ok: true, value: null, revision: 0 };
      } catch {
        return updateError("无法打开 GitHub 仓库。");
      }
    },
  };
}
