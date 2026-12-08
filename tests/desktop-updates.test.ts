import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDesktop } from "../src/main/desktop";
import { createDesktopUpdates } from "../src/main/updates";
import type { StoreClient } from "../src/main/worker-client";

const mocks = vi.hoisted(() => ({
  closeStore: vi.fn(),
  fetch: vi.fn(),
  getPath: vi.fn(),
  quit: vi.fn(),
  spawn: vi.fn(),
  on: vi.fn(),
  contents: {
    focus: vi.fn(),
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    send: vi.fn(),
    on: vi.fn(),
    session: { setPermissionRequestHandler: vi.fn() },
    setWindowOpenHandler: vi.fn(),
  },
}));

vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    getPath: mocks.getPath,
    getVersion: () => "1.0.0",
    once: vi.fn(),
    quit: mocks.quit,
  },
  net: { fetch: mocks.fetch },
  shell: {},
  nativeImage: { createFromPath: vi.fn() },
  ipcMain: { on: mocks.on, removeListener: vi.fn() },
  BrowserWindow: class {
    webContents = mocks.contents;
    focus() {}
    isDestroyed() {
      return false;
    }
    isMinimized() {
      return false;
    }
    on() {}
    setAlwaysOnTop() {}
    setMenu() {}
    show() {}
  },
}));
vi.mock("node:child_process", () => ({
  default: { spawn: mocks.spawn },
  spawn: mocks.spawn,
}));

const installer = Buffer.from("installer bytes");
const name = "PickUp.Setup.1.1.0.exe";
const url = `https://github.com/yoob52/PickUp/releases/download/v1.1.0/${name}`;
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
let folder: string;

function signalWhenReady() {
  let signal!: () => void;
  const ready = new Promise<void>((resolve) => {
    signal = resolve;
  });
  return { ready, signal };
}

beforeEach(async () => {
  vi.clearAllMocks();
  Object.defineProperty(process, "platform", { value: "win32" });
  folder = await mkdtemp(join(tmpdir(), "pickup-update-test-"));
  mocks.getPath.mockReturnValue(folder);
  vi.stubGlobal("fetch", vi.fn());
  mocks.fetch.mockImplementation(async (input: string) =>
    input === url
      ? new Response(installer, {
          headers: { "Content-Length": String(installer.length) },
        })
      : Response.json({
          tag_name: "v1.1.0",
          draft: false,
          prerelease: false,
          assets: [
            {
              name,
              state: "uploaded",
              browser_download_url: url,
              digest: `sha256:${createHash("sha256").update(installer).digest("hex")}`,
            },
          ],
        }),
  );
});

afterEach(async () => {
  vi.useRealTimers();
  Object.defineProperty(process, "platform", platform);
  vi.unstubAllGlobals();
  await rm(folder, { recursive: true, force: true });
});

it.each(["cancel", "stall"] as const)(
  "cleans up a partial installer and allows retry after %s",
  async (reason) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const updates = createDesktopUpdates({ quit: vi.fn() });
    await updates.checkForUpdate();
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        stream = controller;
      },
      cancel,
    });
    mocks.fetch.mockResolvedValueOnce(new Response(body));
    const started = signalWhenReady();
    const pending = updates.applyUpdate(undefined, (progress) => {
      if (progress.receivedBytes === 0) started.signal();
    });
    await started.ready;
    expect(await updates.applyUpdate()).toMatchObject({ ok: false });
    await vi.advanceTimersByTimeAsync(29_000);
    stream.enqueue(installer.subarray(0, 1));
    const [partialFolder] = await readdir(folder);
    await vi.waitFor(
      async () =>
        expect(await readFile(join(folder, partialFolder, name))).toEqual(
          installer.subarray(0, 1),
        ),
      { interval: 10, timeout: 250 },
    );
    if (reason === "cancel") {
      expect(await updates.cancelUpdateDownload()).toMatchObject({ ok: true });
      expect(await pending).toMatchObject({
        ok: false,
        code: "UPDATE_DOWNLOAD_CANCELLED",
      });
    } else {
      await vi.advanceTimersByTimeAsync(1_000);
      expect(cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(29_000);
      expect(await pending).toMatchObject({
        ok: false,
        message: "下载长时间没有响应，已停止，请重试。",
      });
    }
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(await readdir(folder)).toEqual([]);
    expect(await updates.applyUpdate()).toMatchObject({
      ok: true,
      value: { action: "restart" },
    });
  },
);

it("stops waiting for an unresponsive installer connection", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const updates = createDesktopUpdates({ quit: vi.fn() });
  await updates.checkForUpdate();
  const connecting = signalWhenReady();
  mocks.fetch.mockImplementationOnce(
    (_url: string, { signal }: RequestInit) =>
      new Promise((_resolve, reject) => {
        signal!.addEventListener("abort", () => reject(signal!.reason));
        connecting.signal();
      }),
  );
  const pending = updates.applyUpdate();
  await connecting.ready;
  await vi.advanceTimersByTimeAsync(15_000);
  expect(await pending).toMatchObject({
    ok: false,
    message: "下载长时间没有响应，已停止，请重试。",
  });
  expect(await readdir(folder)).toEqual([]);
});

it("reports progress when streaming the installer, not when reusing it", async () => {
  const updates = createDesktopUpdates({ quit: vi.fn() });
  await updates.checkForUpdate();
  const onProgress = vi.fn();
  expect(await updates.applyUpdate(undefined, onProgress)).toMatchObject({
    ok: true,
    value: { action: "restart" },
  });
  expect(onProgress).toHaveBeenNthCalledWith(1, {
    receivedBytes: 0,
    totalBytes: installer.length,
    bytesPerSecond: null,
  });
  expect(onProgress).toHaveBeenLastCalledWith({
    receivedBytes: installer.length,
    totalBytes: installer.length,
    bytesPerSecond: expect.any(Number),
  });
  onProgress.mockClear();
  await updates.applyUpdate(undefined, onProgress);
  expect(onProgress).not.toHaveBeenCalled();
});

it("can download a verified Windows installer when GitHub's API is rate limited", async () => {
  const sha256 = createHash("sha256").update(installer).digest("hex");
  mocks.fetch
    .mockResolvedValueOnce(
      new Response(null, {
        status: 403,
        headers: { "x-ratelimit-remaining": "0" },
      }),
    )
    .mockResolvedValueOnce(
      new Response(`\uFEFF${sha256}  PickUp Setup 1.1.0.exe\r\n`),
    );
  const updates = createDesktopUpdates({ quit: vi.fn() });
  await expect(updates.checkForUpdate()).resolves.toMatchObject({
    ok: true,
    value: { version: "1.1.0", action: "download" },
  });
  expect(mocks.fetch).toHaveBeenNthCalledWith(
    2,
    "https://github.com/yoob52/PickUp/releases/latest/download/SHA256SUMS.txt",
    { signal: expect.any(AbortSignal) },
  );
  await expect(updates.applyUpdate()).resolves.toMatchObject({
    ok: true,
    value: { version: "1.1.0", action: "restart" },
  });
  expect(mocks.fetch).toHaveBeenNthCalledWith(3, url, {
    signal: expect.any(AbortSignal),
  });
});

async function startApplying() {
  const desktop = createDesktop({
    store: { close: mocks.closeStore } as unknown as StoreClient,
    e2eMode: true,
    preload: "",
    loadURL: async () => undefined,
  });
  await desktop.showCapture();
  const updates = createDesktopUpdates(desktop);
  expect(await updates.checkForUpdate()).toMatchObject({
    ok: true,
    value: { action: "download" },
  });
  expect(await updates.applyUpdate("restart")).toMatchObject({ ok: false });
  const staged = {
    ok: true,
    value: { version: "1.1.0", action: "restart" },
  };
  expect(await updates.applyUpdate()).toMatchObject(staged);
  expect(await updates.checkForUpdate()).toMatchObject(staged);
  expect(await updates.applyUpdate()).toMatchObject(staged);
  expect(mocks.contents.send).not.toHaveBeenCalledWith("pickup:prepare-close");
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(mocks.quit).not.toHaveBeenCalled();
  const done = updates.applyUpdate("restart");
  await vi.waitFor(() =>
    expect(mocks.contents.send).toHaveBeenCalledWith("pickup:prepare-close"),
  );
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(mocks.quit).not.toHaveBeenCalled();
  const reply = (saved: boolean) =>
    mocks.on.mock.lastCall![1]({ sender: mocks.contents }, saved);
  return { desktop, done, reply };
}

it("waits for the draft to save, launches the verified installer detached, then quits normally", async () => {
  const unref = vi.fn();
  const child = Object.assign(new EventEmitter(), { unref });
  mocks.spawn.mockReturnValueOnce(child);
  const { done, reply } = await startApplying();
  reply(true);
  await vi.waitFor(() => expect(mocks.spawn).toHaveBeenCalledTimes(1));
  const [path] = mocks.spawn.mock.lastCall!;
  expect(mocks.spawn).toHaveBeenCalledWith(path, [], {
    detached: true,
    stdio: "ignore",
  });
  expect(await readFile(path)).toEqual(installer);
  expect(mocks.quit).not.toHaveBeenCalled();
  child.emit("spawn");
  expect(await done).toMatchObject({ ok: true });
  expect(unref).toHaveBeenCalledBefore(mocks.closeStore);
  expect(mocks.closeStore).toHaveBeenCalledBefore(mocks.quit);
});

it("leaves PickUp open and does not launch the installer when saving the draft fails", async () => {
  const { desktop, done, reply } = await startApplying();
  reply(false);
  expect(await done).toMatchObject({ ok: false, code: "STORAGE_ERROR" });
  expect(desktop.isQuitting()).toBe(false);
  expect(mocks.spawn).not.toHaveBeenCalled();
  expect(mocks.quit).not.toHaveBeenCalled();
});
