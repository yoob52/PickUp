import { useCallback, useEffect, useRef, useState } from "react";
import { Download, ExternalLink, RefreshCw } from "lucide-react";
import type { UpdateDownloadProgress } from "../../../shared/contracts";
import type { UpdateOffer } from "../../../shared/releases";
import { Button, IconButton } from "../ui/primitives";
import { useToast } from "../ui/Toast";

const updateLabels: Record<UpdateOffer["action"], [string, string]> = {
  download: ["下载更新", "正在下载…"],
  restart: ["重启并安装", "正在启动安装…"],
  install: ["下载并安装", "正在准备安装…"],
  release: ["查看发布页", "正在打开…"],
};

const startingProgress: UpdateDownloadProgress = {
  receivedBytes: 0,
  totalBytes: null,
  bytesPerSecond: null,
};

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function DownloadProgress({
  receivedBytes,
  totalBytes,
  bytesPerSecond,
}: UpdateDownloadProgress) {
  const percent =
    totalBytes === null
      ? undefined
      : Math.min(100, Math.floor((receivedBytes / totalBytes) * 100));
  return (
    <div className="update-progress">
      <div className="update-progress-details">
        <span>
          已下载 {formatBytes(receivedBytes)}
          {totalBytes !== null && ` / ${formatBytes(totalBytes)}`}
        </span>
        {bytesPerSecond !== null && (
          <span>{formatBytes(bytesPerSecond)}/s</span>
        )}
        {percent !== undefined && <b>{percent}%</b>}
      </div>
      <div
        className="update-progress-track"
        role="progressbar"
        aria-label="更新下载进度"
        aria-valuenow={percent}
      >
        <div
          style={percent === undefined ? undefined : { width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

export function useUpdateControls() {
  const notify = useToast();
  const [offer, setOffer] = useState<UpdateOffer | null>(null);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [progress, setProgress] = useState<UpdateDownloadProgress | null>(null);
  const downloading = useRef<{ cancelling: boolean } | null>(null);
  const busy = useRef(false);

  const check = useCallback(
    async (manual: boolean) => {
      if (busy.current) return;
      busy.current = true;
      setChecking(true);
      try {
        const result = await window.pickup.checkForUpdate();
        if (result.ok) {
          setOffer(result.value);
          if (manual && !result.value) notify("当前已是最新版本。");
        } else if (manual) {
          notify(result.message, "error");
        }
      } catch {
        if (manual) notify("暂时无法检查更新，请稍后重试。", "error");
      } finally {
        busy.current = false;
        setChecking(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    const unsubscribe = window.pickup.onUpdateDownloadProgress((update) => {
      if (downloading.current && !downloading.current.cancelling)
        setProgress(update);
    });
    void check(false);
    return unsubscribe;
  }, [check]);

  async function apply() {
    if (!offer || busy.current) return;
    busy.current = true;
    downloading.current =
      offer.action === "download" || offer.action === "install"
        ? { cancelling: false }
        : null;
    setProgress(offer.action === "download" ? startingProgress : null);
    setApplying(true);
    try {
      const result =
        offer.action === "restart"
          ? await window.pickup.applyUpdate("restart")
          : await window.pickup.applyUpdate();
      if (!result.ok) {
        if (result.code !== "UPDATE_DOWNLOAD_CANCELLED")
          notify(result.message, "error");
      } else if (result.value) setOffer(result.value);
      else if (offer.action === "install")
        notify("安装程序已打开，请按提示完成更新。");
    } catch {
      notify("无法打开更新，请稍后重试。", "error");
    } finally {
      busy.current = false;
      downloading.current = null;
      setProgress(null);
      setCancelling(false);
      setApplying(false);
    }
  }

  async function cancelDownload() {
    const attempt = downloading.current;
    if (!attempt || attempt.cancelling) return;
    attempt.cancelling = true;
    setCancelling(true);
    let message: string;
    try {
      const result = await window.pickup.cancelUpdateDownload();
      if (result.ok) return;
      message = result.message;
    } catch {
      message = "暂时无法取消下载，请重试。";
    }
    if (downloading.current !== attempt) return;
    attempt.cancelling = false;
    setCancelling(false);
    notify(message, "error");
  }

  async function openRepository() {
    try {
      const result = await window.pickup.openRepository();
      if (!result.ok) notify(result.message, "error");
    } catch {
      notify("无法打开 GitHub 仓库。", "error");
    }
  }

  return {
    buttons: (
      <>
        <IconButton
          label={checking ? "正在检查更新" : "检查更新"}
          onClick={() => void check(true)}
          disabled={checking || applying}
        >
          <RefreshCw size={17} aria-hidden="true" />
        </IconButton>
        <IconButton
          label="打开 GitHub 仓库"
          onClick={() => void openRepository()}
        >
          <svg
            viewBox="0 0 16 16"
            width="18"
            height="18"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38l-.01-1.49c-2.23.48-2.7-.95-2.7-.95-.37-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.22.82 1.22.82.71 1.22 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.65-.89-3.65-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.22 2.2.82A7.63 7.63 0 0 1 8 3.85c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.28.82 2.15 0 3.07-1.88 3.75-3.67 3.95.29.25.55.73.55 1.48l-.01 2.21c0 .21.15.46.55.38A8 8 0 0 0 8 0Z" />
          </svg>
        </IconButton>
      </>
    ),
    notice: offer && (
      <div className="update-notice">
        <span role="status">
          {offer.action === "restart" ? "已下载" : "发现新版本"}{" "}
          <strong>v{offer.version}</strong>
          {offer.action === "restart" && "，请先保存修改。"}
        </span>
        <div className="update-notice-actions">
          <Button
            kind="secondary"
            icon={
              offer.action === "release" ? (
                <ExternalLink size={15} />
              ) : (
                <Download size={15} />
              )
            }
            disabled={checking || applying}
            onClick={() => void apply()}
          >
            {progress
              ? "正在下载…"
              : updateLabels[offer.action][applying ? 1 : 0]}
          </Button>
          {progress && (
            <Button
              kind="secondary"
              disabled={cancelling}
              onClick={() => void cancelDownload()}
            >
              {cancelling ? "正在取消…" : "取消下载"}
            </Button>
          )}
        </div>
        {progress && <DownloadProgress {...progress} />}
      </div>
    ),
  };
}
