// @vitest-environment node
import Database from "better-sqlite3";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import initSqlite from "@sqlite.org/sqlite-wasm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCommands } from "../src/worker/commands";
import { DEFAULT_PREFERENCES } from "../src/shared/contracts";
import { migrateSchema } from "../src/worker/migrate";
import { createQueries } from "../src/worker/queries";
import { SyncClient, syncBackoff } from "../src/worker/sync-client";
import {
  deriveSyncKeys,
  encryptChange,
  generateRootKey,
  parsePairingPayload,
  SyncDecryptionError,
} from "../src/worker/sync-crypto";
import { applyRemoteChanges, listChangesSince } from "../src/worker/sync";
import type { SqliteDatabase } from "../src/worker/sqlite";
import { SqliteWasmDriver } from "../src/worker/sqlite-wasm-driver";
import { startSyncRelay } from "./sync-relay";

const sqlite = await initSqlite();
const cleanup: (() => Promise<unknown> | void)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});
function open(wasm = false): SqliteDatabase {
  const db = wasm
    ? new SqliteWasmDriver(new sqlite.oo1.DB(":memory:", "c"))
    : new Database(":memory:");
  cleanup.push(() => {
    db.close();
  });
  migrateSchema(db);
  return db;
}
function client(
  db: SqliteDatabase,
  fetcher: typeof fetch = fetch,
  changed = vi.fn(),
) {
  const sync = new SyncClient(db, changed, fetcher);
  cleanup.push(() => sync.close());
  return sync;
}
function create(db: SqliteDatabase, title = "未完的事", note = "") {
  return createCommands(db).createTask({
    commandId: crypto.randomUUID(),
    title,
    note,
  }).value.taskId;
}
function ref(db: SqliteDatabase, taskId: string) {
  return {
    taskId,
    expectedVersion: (
      db.prepare("SELECT version FROM tasks WHERE id=?").get(taskId) as {
        version: number;
      }
    ).version,
  };
}
function seed(db: SqliteDatabase, url: string, root = generateRootKey()) {
  db.prepare(
    "INSERT INTO sync_config(singleton,server_url,root_key) VALUES(1,?,?)",
  ).run(url, root);
}
const cursor = (db: SqliteDatabase) =>
  db.prepare("SELECT pushed_cursor,pulled_cursor FROM sync_config").get() as {
    pushed_cursor: number;
    pulled_cursor: number;
  };
const uploadCursor = (db: SqliteDatabase) =>
  (
    db.prepare("SELECT coalesce(max(seq),0) AS seq FROM sync_outbox").get() as {
      seq: number;
    }
  ).seq;
const state = (db: SqliteDatabase) => ({
  tasks: db
    .prepare(
      "SELECT id,title,note,status,status_changed_at,ended_at,content_hlc,status_hlc FROM tasks ORDER BY id",
    )
    .all(),
  history: db
    .prepare(
      "SELECT id,hlc,payload FROM sync_changes WHERE entity='transition' ORDER BY id",
    )
    .all(),
});
async function relay() {
  const relay = await startSyncRelay();
  cleanup.push(() => relay.close());
  return relay;
}

it("keeps upgrade backups if the SQLite reset rolls back", async () => {
  const db = open();
  const task = create(db);
  db.exec(`
    CREATE TRIGGER prevent_reset BEFORE DELETE ON tasks
    BEGIN SELECT RAISE(ABORT, 'reset write failed'); END;
  `);
  const sync = client(db);
  const clearBackups = vi.fn();
  await expect(sync.clearLocalData(clearBackups)).rejects.toThrow(
    "reset write failed",
  );
  expect(clearBackups).not.toHaveBeenCalled();
  expect(db.prepare("SELECT id FROM tasks").all()).toEqual([{ id: task }]);
});

it("reports a backup cleanup failure after committing the local reset", async () => {
  const db = open();
  create(db);
  const changed = vi.fn();
  const sync = client(db, fetch, changed);
  await expect(
    sync.clearLocalData(() => {
      expect(db.prepare("SELECT id FROM tasks").all()).toEqual([]);
      throw new Error("backup could not be removed");
    }),
  ).rejects.toMatchObject({ code: "RESET_BACKUP_CLEANUP_FAILED" });
  expect(db.prepare("SELECT id FROM tasks").all()).toEqual([]);
  expect(changed).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "clears local state only, including pending uploads and credentials (WASM: %s)",
  async (wasm) => {
    const server = await relay();
    const db = open(wasm);
    const fetcher = vi.fn<typeof fetch>(fetch);
    const sync = client(db, fetcher);
    const synced = create(db, "已同步的任务");
    await sync.enable({
      serverUrl: server.url,
      registrationToken: server.token,
    });
    await sync.syncNow();
    const pairing = parsePairingPayload(sync.pairing());
    const pending = create(db, "未同步的任务");
    const commands = createCommands(db);
    commands.saveDraft({ title: "草稿", note: "", expectedDraftVersion: 0 });
    commands.updatePreference({
      patch: { widgetEnabled: false },
      expectedVersion: 0,
    });
    db.exec(`
    UPDATE ai_config SET enabled=1, key_enc='test';
    UPDATE notion_config SET token_enc='test';
    UPDATE obsidian_config SET vault_path='test';
    UPDATE integration_settings SET enabled=1;
    INSERT INTO account_signup VALUES ('test','test','test','test');
    UPDATE sync_config SET session_token='test',account_email='test';
  `);
    expect(uploadCursor(db)).toBeGreaterThan(cursor(db).pushed_cursor);
    const oldDevice = db.prepare("SELECT id FROM sync_device").get();
    const revision = createQueries(db).revision();
    const clearBackups = vi.fn();
    fetcher.mockClear();
    await sync.clearLocalData(clearBackups);
    expect(fetcher).not.toHaveBeenCalled();
    expect(clearBackups).toHaveBeenCalledOnce();
    expect(sync.status()).toMatchObject({
      enabled: false,
      accountEmail: null,
      running: false,
    });
    const fresh = open(wasm);
    const tables = fresh
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { name: string }[];
    for (const { name } of tables) {
      if (name === "app_state" || name === "sync_device") continue;
      expect(
        db.prepare(`SELECT * FROM ${name} ORDER BY 1`).all(),
        name,
      ).toEqual(fresh.prepare(`SELECT * FROM ${name} ORDER BY 1`).all());
    }
    expect(db.prepare("SELECT id FROM sync_device").get()).not.toEqual(
      oldDevice,
    );
    expect(db.prepare("SELECT last_hlc FROM sync_device").get()).toMatchObject({
      last_hlc: null,
    });
    expect(createQueries(db).revision()).toBeGreaterThan(revision);
    expect(commands.getDraft()).toMatchObject({
      title: "",
      note: "",
      version: 2,
    });
    expect(commands.getPreferences()).toEqual({
      values: DEFAULT_PREFERENCES,
      version: 2,
    });
    const other = open(!wasm);
    seed(other, pairing.serverUrl, pairing.rootKey);
    await client(other).syncNow();
    expect(other.prepare("SELECT id FROM tasks").all()).toEqual([
      { id: synced },
    ]);
    expect(
      other.prepare("SELECT id FROM tasks WHERE id=?").get(pending),
    ).toBeUndefined();
  },
);

it("converges a native store and a WASM store through the real encrypted relay, including concurrent doing", async () => {
  const server = await relay(),
    a = open(),
    b = open(true),
    broadcast = vi.fn();
  const first = client(a),
    second = client(b, fetch, broadcast);
  const firstId = create(a, "电脑记录"),
    secondId = create(b, "移动端记录");
  expect(first.status().enabled).toBe(false);
  expect(() => first.pairing()).toThrow("请先启用同步");
  await expect(first.syncNow()).rejects.toThrow("请先启用同步");
  await first.enable({
    serverUrl: server.url,
    registrationToken: server.token,
  });
  const pairing = parsePairingPayload(first.pairing());
  seed(b, pairing.serverUrl, pairing.rootKey);
  expect(a.prepare("SELECT id FROM sync_device").get()).not.toEqual(
    b.prepare("SELECT id FROM sync_device").get(),
  );
  await first.syncNow();
  await second.syncNow();
  await first.syncNow();
  await second.syncNow();
  createCommands(a).startTask({
    commandId: crypto.randomUUID(),
    task: ref(a, firstId),
  });
  createCommands(b).startTask({
    commandId: crypto.randomUUID(),
    task: ref(b, secondId),
  });
  createCommands(a).updateTask({
    commandId: crypto.randomUUID(),
    ...ref(a, firstId),
    title: "电脑已编辑",
  });
  createCommands(b).updateTask({
    commandId: crypto.randomUUID(),
    ...ref(b, secondId),
    title: "移动端记录",
    note: "手机已编辑",
  });
  for (let round = 0; round < 3; round++) {
    await first.syncNow();
    await second.syncNow();
  }
  expect(state(a)).toEqual(state(b));
  expect(
    a.prepare("SELECT count(*) AS n FROM tasks WHERE status='doing'").get(),
  ).toEqual({ n: 1 });
  expect(
    a.prepare("SELECT count(*) AS n FROM tasks WHERE status='paused'").get(),
  ).toEqual({ n: 1 });
  expect(broadcast).toHaveBeenCalled();
  const before = cursor(a);
  const empty = await first.syncNow();
  expect(empty).toMatchObject({ running: false, error: null, stopped: false });
  expect(empty.lastSuccess).toBeTypeOf("number");
  expect(cursor(a)).toEqual(before);
  expect(
    JSON.stringify(a.prepare("SELECT * FROM sync_config").get()),
  ).not.toContain(server.token);
  const events = a.prepare("SELECT count(*) AS n FROM sync_changes").get();
  await first.disable();
  expect(first.status().enabled).toBe(false);
  expect(a.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({ n: 2 });
  expect(a.prepare("SELECT count(*) AS n FROM sync_changes").get()).toEqual(
    events,
  );
  expect(() => first.pairing()).toThrow();
});

it.each([false, true])(
  "pairs a phone (WASM=%s) without registration and can stop/re-pair without conflicting ciphertext",
  async (wasm) => {
    const server = await relay(),
      desktopDb = open(),
      phoneDb = open(wasm);
    const desktop = client(desktopDb),
      requests: { url: string; method?: string }[] = [];
    let denied = false;
    const phone = client(phoneDb, async (url, options) => {
      requests.push({ url: String(url), method: options?.method });
      if (denied) return new Response(null, { status: 401 });
      return fetch(url, options);
    });
    create(desktopDb, "桌面的任务");
    create(phoneDb, "配对前手机记录");
    await expect(phone.pair("pickup-sync:1:bad")).rejects.toThrow(
      "配对信息无效",
    );
    expect(phone.status().enabled).toBe(false);
    expect(createQueries(phoneDb).workspaceSnapshot().counts.todo).toBe(1);
    await desktop.enable({
      serverUrl: server.url,
      registrationToken: server.token,
    });
    await desktop.syncNow();
    await phone.pair(desktop.pairing());
    expect(phone.status()).toMatchObject({ enabled: true, error: null });
    expect(requests.some(({ url }) => url.endsWith("/v1/spaces"))).toBe(false);
    expect(
      JSON.stringify(phoneDb.prepare("SELECT * FROM sync_config").get()),
    ).not.toContain(server.token);
    await desktop.syncNow();
    await phone.syncNow();
    expect(state(phoneDb)).toEqual(state(desktopDb));
    await expect(phone.pair(desktop.pairing())).rejects.toThrow("先停止");
    await phone.disable();
    await phone.pair(desktop.pairing());
    denied = true;
    await expect(phone.syncNow()).rejects.toThrow("需要重新配对");
    expect(phone.status().stopped).toBe(true);
    denied = false;
    await phone.pair(desktop.pairing());
    await desktop.syncNow();
    await phone.syncNow();
    expect(state(phoneDb)).toEqual(state(desktopDb));
  },
);

it("suspends timers and requests when hidden, then syncs on visible without background retries", async () => {
  vi.useFakeTimers();
  const db = open(true);
  seed(db, "https://relay.example.com");
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async (_url, options) =>
      options?.method === "POST"
        ? Response.json({
            accepted: (
              JSON.parse(String(options.body)) as { changes: unknown[] }
            ).changes.length,
            lastServerSeq: 0,
          })
        : Response.json({ changes: [], lastServerSeq: 0, more: false }),
    );
  const sync = client(db, fetcher);
  await sync.setActive(false);
  create(db);
  sync.localCommitted();
  await vi.advanceTimersByTimeAsync(180_000);
  expect(fetcher).not.toHaveBeenCalled();
  await expect(sync.syncNow()).rejects.toThrow();
  await sync.setActive(true);
  await vi.advanceTimersByTimeAsync(0);
  await sync.syncNow();
  expect(fetcher).toHaveBeenCalled();
  fetcher.mockClear();
  let signal!: AbortSignal;
  fetcher.mockImplementation(
    async (_url, options) =>
      new Promise((_resolve, reject) => {
        signal = options!.signal!;
        signal.addEventListener("abort", () => reject(new Error("hidden")), {
          once: true,
        });
      }),
  );
  const running = expect(sync.syncNow()).rejects.toThrow();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  await sync.setActive(false);
  await running;
  expect(signal.aborted).toBe(true);
  expect(sync.status().error).toBe(null);
  await vi.advanceTimersByTimeAsync(180_000);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("calls fetch without a class receiver, as required by the browser WorkerGlobalScope transport", async () => {
  const db = open(true);
  seed(db, "https://relay.example.com");
  const fetcher = vi.fn(function (this: unknown) {
    expect(this).toBeUndefined();
    return Promise.resolve(
      Response.json({ changes: [], lastServerSeq: 0, more: false }),
    );
  });
  await client(db, fetcher).syncNow();
  expect(fetcher).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "migrates explicit local outbox provenance and retains only its ciphertext (WASM=%s)",
  (wasm) => {
    const db = open(wasm),
      other = open(!wasm);
    create(db, "本机");
    create(other, "远端");
    const own = listChangesSince(db, 0, 1000).changes;
    applyRemoteChanges(db, listChangesSince(other, 0, 1000).changes);
    db.exec(`DROP TABLE sync_uploads;DROP TABLE sync_outbox;DROP TABLE sync_destination;
      DROP TABLE obsidian_config;
      CREATE TABLE sync_uploads(seq INTEGER PRIMARY KEY REFERENCES sync_changes(seq),blob TEXT NOT NULL);
      INSERT INTO sync_uploads SELECT seq,'retained-ciphertext' FROM sync_changes;
      PRAGMA user_version=7;`);
    migrateSchema(db);
    const entries = db
      .prepare("SELECT origin,change_json FROM sync_outbox ORDER BY seq")
      .all() as { origin: string; change_json: string }[];
    expect(entries.map((row) => JSON.parse(row.change_json))).toEqual(own);
    expect(entries.every((row) => row.origin === "local")).toBe(true);
    expect(
      db
        .prepare(
          "SELECT count(*) AS n FROM sync_uploads WHERE blob='retained-ciphertext'",
        )
        .get(),
    ).toEqual({ n: own.length });
    create(db, "升级后的本机记录");
    expect(uploadCursor(db)).toBeGreaterThan(
      listChangesSince(db, 0, 1000).changes.length - 2,
    );
  },
);

it("rolls back the complete configuration and outbox when snapshot creation fails", async () => {
  const server = await relay(),
    db = open();
  create(db);
  const before = db.prepare("SELECT * FROM sync_outbox").all();
  const prepare = db.prepare.bind(db);
  const fault = vi.spyOn(db, "prepare").mockImplementation((sql) => {
    if (sql.includes("VALUES('snapshot',?)"))
      throw new Error("snapshot-failure");
    return prepare(sql);
  });
  const sync = client(db);
  await expect(
    sync.enable({ serverUrl: server.url, registrationToken: server.token }),
  ).rejects.toThrow("snapshot-failure");
  fault.mockRestore();
  expect(db.prepare("SELECT * FROM sync_config").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM sync_destination").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM sync_outbox").all()).toEqual(before);
});

it.each([false, true])(
  "snapshots remote tasks and causal status history when switching accounts, but never echoes on same-space login (WASM=%s)",
  async (wasm) => {
    const server = await relay(),
      sourceDb = open(!wasm),
      switchDb = open(wasm),
      freshDb = open(!wasm);
    server.setQuota(128 * 1024);
    const source = client(sourceDb),
      fetcher = vi.fn(fetch),
      switching = client(switchDb, fetcher),
      fresh = client(freshDb);
    const accountA = {
      serverUrl: server.url,
      email: "account-a@example.com",
      password: "a strong password",
    };
    const accountB = { ...accountA, email: "account-b@example.com" };
    const first = create(sourceDb, "被压制的开工"),
      second = create(sourceDb, "后来完成的胜者");
    for (let i = 0; i < 8; i++) create(sourceDb, `他人记录 ${i}`);
    await source.account({ action: "register", ...accountA });
    await source.syncNow();
    for (let i = 0; i < 20; i++)
      createCommands(sourceDb).updateTask({
        commandId: crypto.randomUUID(),
        ...ref(sourceDb, first),
        title: `当前内容 ${i}`,
        note: "线索".repeat(100),
      });
    await source.syncNow();
    await switching.account({ action: "login", ...accountA });
    await switching.syncNow();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(now + 100);
      createCommands(sourceDb).startTask({
        commandId: crypto.randomUUID(),
        task: ref(sourceDb, first),
      });
      clock.mockReturnValue(now + 200);
      createCommands(switchDb).startTask({
        commandId: crypto.randomUUID(),
        task: ref(switchDb, second),
      });
    } finally {
      clock.mockRestore();
    }
    await source.syncNow();
    await switching.syncNow();
    await source.syncNow();
    createCommands(switchDb).completeTask({
      commandId: crypto.randomUUID(),
      task: ref(switchDb, second),
    });
    await switching.syncNow();
    await source.syncNow();
    expect(
      switchDb.prepare("SELECT status FROM tasks WHERE id=?").get(first),
    ).toEqual({ status: "paused" });
    const original = listChangesSince(switchDb, 0, 1000).changes;
    await switching.account({ action: "logout" });
    await switching.account({ action: "register", ...accountB });
    const snapshot = switchDb
      .prepare("SELECT origin,change_json FROM sync_outbox ORDER BY seq")
      .all() as { origin: string; change_json: string }[];
    expect(snapshot.every((row) => row.origin === "snapshot")).toBe(true);
    expect(snapshot.length).toBeLessThan(original.length);
    const events = snapshot.map(
      (row) => JSON.parse(row.change_json) as (typeof original)[number],
    );
    for (const event of events) expect(original).toContainEqual(event);
    for (const event of original.filter((row) =>
      ["task-status", "breakpoint", "transition"].includes(row.entity),
    ))
      expect(events).toContainEqual(event);
    await switching.syncNow();
    await fresh.account({ action: "login", ...accountB });
    await fresh.syncNow();
    await switching.syncNow();
    expect(state(freshDb)).toEqual(state(switchDb));
    expect(state(freshDb)).toEqual(state(sourceDb));
    expect(
      freshDb.prepare("SELECT status FROM tasks WHERE id=?").get(first),
    ).toEqual({ status: "paused" });
    expect(
      freshDb
        .prepare("SELECT count(*) AS n FROM tasks WHERE status='doing'")
        .get(),
    ).toEqual({ n: 0 });
    expect(switching.status().error).toBeNull();
    const identity = switchDb
      .prepare("SELECT upload_device_id FROM sync_config")
      .get();
    await switching.account({ action: "logout" });
    fetcher.mockClear();
    await switching.account({ action: "login", ...accountB });
    await switching.syncNow();
    expect(
      switchDb.prepare("SELECT upload_device_id FROM sync_config").get(),
    ).toEqual(identity);
    expect(
      switchDb
        .prepare("SELECT origin,change_json FROM sync_outbox ORDER BY seq")
        .all(),
    ).toEqual(snapshot);
    expect(
      fetcher.mock.calls.filter(
        ([url, options]) =>
          String(url).endsWith("/changes") && options?.method === "POST",
      ),
    ).toHaveLength(0);
    await expect(
      switching.account({
        action: "login",
        ...accountB,
        password: "incorrect password",
      }),
    ).rejects.toThrow();
    expect(
      switchDb.prepare("SELECT upload_device_id FROM sync_config").get(),
    ).toEqual(identity);
  },
);

it.each([false, true])(
  "downloads every page of a full account without echoing remote history (pending local changes: %s)",
  async (pending) => {
    const server = await relay(),
      a = open(),
      b = open(true);
    const first = client(a),
      fetcher = vi.fn(fetch),
      second = client(b, fetcher);
    const input = {
      serverUrl: server.url,
      email: "full@example.com",
      password: "a strong password",
    };
    for (let i = 0; i < 35; i++) create(a, `远端记录 ${i}`);
    await first.account({ action: "register", ...input });
    await first.syncNow();
    const storage = new DatabaseSync(join(server.directory, "sync.sqlite"));
    let stored: { count: number; bytes: number };
    try {
      stored = storage
        .prepare(
          "SELECT count(*) AS count, sum(length(blob)) AS bytes FROM changes",
        )
        .get() as typeof stored;
    } finally {
      storage.close();
    }
    expect(stored.count).toBeGreaterThan(50);
    server.setQuota(stored.bytes);
    if (pending) create(b, "尚待上传的本地记录");
    await second.account({ action: "login", ...input });
    if (pending) await expect(second.syncNow()).rejects.toThrow("配额");
    else await second.syncNow();
    expect(cursor(b).pulled_cursor).toBe(stored.count);
    for (const row of a.prepare("SELECT id,title FROM tasks").all() as {
      id: string;
      title: string;
    }[])
      expect(
        b.prepare("SELECT title FROM tasks WHERE id=?").get(row.id),
      ).toEqual({ title: row.title });
    const posts = fetcher.mock.calls.filter(
      ([, options]) =>
        options?.method === "POST" &&
        String(options.body).includes("clientSeq"),
    );
    expect(posts).toHaveLength(pending ? 1 : 0);
    if (pending) {
      expect(second.status().error).toContain("配额");
      expect(cursor(b).pushed_cursor).toBe(0);
    } else {
      expect(second.status().error).toBeNull();
      expect(state(a)).toEqual(state(b));
    }
    expect(await second.syncNow().catch(() => second.status())).toMatchObject({
      error: pending ? expect.stringContaining("配额") : null,
    });
    expect(cursor(b).pulled_cursor).toBe(stored.count);
  },
);

it.each([false, true])(
  "registers on the phone, hands a separate session to desktop, recovers the same space (WASM=%s)",
  async (wasm) => {
    const server = await relay(),
      phoneDb = open(wasm),
      desktopDb = open(!wasm);
    const phone = client(phoneDb),
      desktop = client(desktopDb);
    const input = {
      serverUrl: server.url,
      email: "person@example.com",
      password: "a strong password",
    };
    create(phoneDb, "手机注册前的线索");
    const signup = await phone.account({ action: "register", ...input });
    expect(signup.recoveryCode).toMatch(/^pickup-recovery:1:/);
    await phone.syncNow();
    await expect(
      desktop.account({ action: "getHandoffPayload" }),
    ).rejects.toThrow("有效的电脑登录码");
    const qr = await desktop.account({
      action: "beginHandoff",
      serverUrl: server.url,
    });
    expect(
      (await desktop.account({ action: "getHandoffPayload" })).qrPayload,
    ).toBe(qr.qrPayload);
    expect((await desktop.account({ action: "pollHandoff" })).pending).toBe(
      true,
    );
    expect(
      (
        await phone.account({
          action: "inspectHandoff",
          payload: qr.qrPayload!,
        })
      ).confirmation?.email,
    ).toBe(input.email);
    expect(desktop.status().enabled).toBe(false);
    await phone.account({ action: "approveHandoff", payload: qr.qrPayload! });
    await desktop.account({ action: "pollHandoff" });
    await desktop.syncNow();
    expect(state(desktopDb)).toEqual(state(phoneDb));
    create(desktopDb, "电脑登录后补充的线索");
    await desktop.syncNow();
    await phone.syncNow();
    expect(state(phoneDb)).toEqual(state(desktopDb));
    await desktop.account({ action: "logout" });
    await phone.syncNow();
    await expect(
      desktop.account({
        action: "login",
        ...input,
        password: "wrong password",
      }),
    ).rejects.toThrow();
    await desktop.account({
      action: "recover",
      ...input,
      password: "new strong password",
      recoveryCode: signup.recoveryCode!,
    });
    await desktop.syncNow();
    expect(state(phoneDb)).toEqual(state(desktopDb));
    await expect(phone.syncNow()).rejects.toThrow("需要重新配对");
    const login = await phone.account({
      action: "login",
      ...input,
      password: "new strong password",
    });
    expect(phone.status().accountEmail).toBe(input.email);
    expect(login.recoveryCode).toBe(signup.recoveryCode);
    await phone.account({ action: "ackRecovery" });
    await phone.account({ action: "logout" });
    expect(
      (
        await phone.account({
          action: "login",
          ...input,
          password: "new strong password",
        })
      ).recoveryCode,
    ).toBeUndefined();
  },
);

it("reuses persisted ciphertext after a lost upload response, including a client restart", async () => {
  const server = await relay(),
    db = open();
  let lose = true;
  const bodies: string[] = [];
  const fetcher: typeof fetch = async (url, options) => {
    const response = await fetch(url, options);
    if (String(url).endsWith("/changes") && options?.method === "POST") {
      bodies.push(String(options.body));
      if (lose) {
        lose = false;
        throw new TypeError("lost response");
      }
    }
    return response;
  };
  const first = client(db, fetcher);
  create(db);
  const outbox = listChangesSince(db, 0, 1000);
  await first.enable({
    serverUrl: server.url,
    registrationToken: server.token,
  });
  await expect(first.syncNow()).rejects.toThrow("同步请求失败");
  expect(cursor(db).pushed_cursor).toBe(0);
  expect(db.prepare("SELECT count(*) AS n FROM sync_uploads").get()).toEqual({
    n: outbox.changes.length,
  });
  await first.close();
  const next = client(db, fetcher);
  await next.syncNow();
  expect(bodies[1]).toBe(bodies[0]);
  expect(cursor(db).pushed_cursor).toBe(uploadCursor(db));
  expect(db.prepare("SELECT count(*) AS n FROM sync_uploads").get()).toEqual({
    n: outbox.changes.length,
  });
});

describe.each([false, true])("%s WASM transactional pull", (wasm) => {
  it("restarts a pre-anchor cursor safely and keeps N=0 without an anchor", async () => {
    const db = open(wasm);
    seed(db, "https://relay.example.com");
    db.prepare("UPDATE sync_config SET pulled_cursor=7,pushed_cursor=7").run();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        Response.json({ changes: [], lastServerSeq: 0, more: false }),
      );
    const sync = client(db, fetcher);
    await sync.syncNow();
    expect(cursor(db)).toEqual({ pushed_cursor: 0, pulled_cursor: 0 });
    expect(
      db
        .prepare("SELECT pulled_device_id,pulled_client_seq FROM sync_config")
        .get(),
    ).toEqual({ pulled_device_id: null, pulled_client_seq: null });
    await sync.syncNow();
    expect(warning).toHaveBeenCalledTimes(1);
    for (const [url] of fetcher.mock.calls)
      expect(String(url)).toContain("after=0&");
  });
  it.each([false, true])(
    "replays identical ciphertext after restoring an older relay backup (refilled: %s)",
    async (refilled) => {
      const server = await relay(),
        a = open(wasm),
        b = open(!wasm);
      const first = client(a),
        second = client(b);
      create(a, "备份中的任务");
      await first.enable({
        serverUrl: server.url,
        registrationToken: server.token,
      });
      const pairing = parsePairingPayload(first.pairing());
      const keys = await deriveSyncKeys(pairing.rootKey);
      seed(b, server.url, pairing.rootKey);
      await first.syncNow();
      await second.syncNow();
      await first.syncNow();
      const snapshot = await server.backup();
      create(a, "备份后的电脑任务");
      create(b, "备份后的另一设备任务");
      for (let i = 0; i < 3; i++) {
        await first.syncNow();
        await second.syncNow();
      }
      const download = async () => {
        const response = await fetch(
          `${server.url}/v1/spaces/${keys.spaceId}/changes?limit=500`,
          { headers: { Authorization: `Bearer ${keys.authKey}` } },
        );
        const page = (await response.json()) as {
          changes: { deviceId: string; clientSeq: number; blob: string }[];
        };
        return page.changes
          .map(({ deviceId, clientSeq, blob }) => ({
            deviceId,
            clientSeq,
            blob,
          }))
          .sort(
            (a, b) =>
              a.deviceId.localeCompare(b.deviceId) || a.clientSeq - b.clientSeq,
          );
      };
      const before = await download();
      expect(before).toHaveLength(listChangesSince(a, 0, 1000).changes.length);
      const oldCursor = cursor(a).pulled_cursor;
      await server.restore(snapshot);
      const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
      if (refilled) {
        await second.syncNow();
        create(b, "另一设备重新填满中继");
        create(b, "另一设备补充记录");
        await second.syncNow();
        expect((await download()).length).toBeGreaterThanOrEqual(oldCursor);
        create(a, "恢复期间待上传的任务");
        warning.mockClear();
      }
      await first.syncNow();
      expect(warning).toHaveBeenCalledWith("sync-relay-continuity-reset");
      for (let i = 0; i < 3; i++) {
        await first.syncNow();
        await second.syncNow();
      }
      const restored = await download();
      for (const change of before) expect(restored).toContainEqual(change);
      if (!refilled) expect(restored).toEqual(before);
      create(a, "恢复后继续记录");
      for (let i = 0; i < 2; i++) {
        await first.syncNow();
        await second.syncNow();
      }
      expect(state(a)).toEqual(state(b));
      expect(createQueries(b).workspaceSnapshot().counts.todo).toBe(
        refilled ? 7 : 4,
      );
    },
  );
  it("never applies a partial page or advances the cursor on invalid ciphertext", async () => {
    const db = open(wasm),
      source = open(wasm),
      root = generateRootKey(),
      keys = await deriveSyncKeys(root);
    seed(db, "https://relay.example.com", root);
    create(source);
    const changes = listChangesSince(source).changes;
    const good = await encryptChange(keys, "remote", 1, changes[0]);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        changes: [
          { serverSeq: 1, deviceId: "remote", clientSeq: 1, blob: good },
          { serverSeq: 2, deviceId: "remote", clientSeq: 2, blob: "bad" },
        ],
        lastServerSeq: 2,
        more: false,
      }),
    );
    const sync = client(db, fetcher);
    await expect(sync.syncNow()).rejects.toBeInstanceOf(SyncDecryptionError);
    expect(cursor(db).pulled_cursor).toBe(0);
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({
      n: 0,
    });
  });
  it("rolls back remote materialization if cursor persistence fails", async () => {
    const db = open(wasm),
      source = open(wasm),
      root = generateRootKey(),
      keys = await deriveSyncKeys(root);
    seed(db, "https://relay.example.com", root);
    create(source);
    const blob = await encryptChange(
      keys,
      "remote",
      1,
      listChangesSince(source).changes[0],
    );
    db.exec(
      "CREATE TRIGGER cursor_failure BEFORE UPDATE OF pulled_cursor ON sync_config BEGIN SELECT RAISE(ABORT,'cursor failure'); END",
    );
    const sync = client(
      db,
      vi.fn<typeof fetch>().mockResolvedValue(
        Response.json({
          changes: [{ serverSeq: 1, deviceId: "remote", clientSeq: 1, blob }],
          lastServerSeq: 1,
          more: false,
        }),
      ),
    );
    await expect(sync.syncNow()).rejects.toThrow("cursor failure");
    expect(cursor(db).pulled_cursor).toBe(0);
    expect(db.prepare("SELECT count(*) AS n FROM tasks").get()).toEqual({
      n: 0,
    });
    expect(listChangesSince(db).changes).toEqual([]);
  });
});

it.each([401, 403])(
  "stops automatically on %i, persists re-pair status and never retries",
  async (status) => {
    vi.useFakeTimers();
    const db = open();
    seed(db, "https://relay.example.com");
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(null, { status }));
    const sync = client(db, fetcher);
    sync.start();
    await expect(sync.syncNow()).rejects.toThrow("需要重新配对");
    expect(sync.status()).toMatchObject({
      stopped: true,
      error: "需要重新配对",
      retryAt: null,
    });
    create(db);
    sync.localCommitted();
    await vi.advanceTimersByTimeAsync(600_000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(sync.syncNow()).rejects.toThrow("需要重新配对");
  },
);

it("debounces committed changes, runs every minute, prevents overlapping cycles and resets bounded backoff", async () => {
  vi.useFakeTimers();
  const db = open();
  seed(db, "https://relay.example.com");
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async (url, options) =>
      options?.method === "POST"
        ? Response.json({
            accepted: (
              JSON.parse(String(options.body)) as { changes: unknown[] }
            ).changes.length,
            lastServerSeq: 0,
          })
        : Response.json({
            changes: [],
            lastServerSeq: Number(
              new URL(String(url)).searchParams.get("after"),
            ),
            more: false,
          }),
    );
  const sync = client(db, fetcher);
  sync.start();
  await sync.syncNow();
  fetcher.mockClear();
  create(db);
  sync.localCommitted();
  await vi.advanceTimersByTimeAsync(1000);
  create(db);
  sync.localCommitted();
  await vi.advanceTimersByTimeAsync(1999);
  expect(fetcher).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalled());
  await sync.syncNow();
  expect(fetcher).toHaveBeenCalled();
  fetcher.mockClear();
  await vi.advanceTimersByTimeAsync(57_000);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalled());
  await sync.syncNow();
  expect(fetcher).toHaveBeenCalled();
  fetcher.mockResolvedValue(new Response(null, { status: 503 }));
  for (let failures = 1; failures <= 10; failures++) {
    await expect(sync.syncNow()).rejects.toThrow();
    expect(sync.status().retryAt! - Date.now()).toBe(syncBackoff(failures));
  }
  expect(syncBackoff(1)).toBe(5000);
  expect(syncBackoff(2)).toBe(10000);
  expect(syncBackoff(50)).toBe(300000);
  fetcher.mockResolvedValue(
    Response.json({ changes: [], lastServerSeq: 0, more: false }),
  );
  await sync.syncNow();
  expect(sync.status()).toMatchObject({ error: null, retryAt: null });
  let release!: (response: Response) => void;
  fetcher.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  fetcher.mockClear();
  const first = sync.syncNow(),
    second = sync.syncNow();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  release(Response.json({ changes: [], lastServerSeq: 0, more: false }));
  expect(await first).toEqual(await second);
  expect(sync.status().running).toBe(false);
});

it("splits uploads at the one MiB wire limit rather than skipping large valid batches", async () => {
  const server = await relay(),
    db = open(),
    sizes: number[] = [];
  const sync = client(db, async (url, options) => {
    if (String(url).endsWith("/changes") && options?.body)
      sizes.push(new TextEncoder().encode(String(options.body)).length);
    return fetch(url, options);
  });
  for (let i = 0; i < 80; i++) create(db, `任务 ${i}`, "中".repeat(4000));
  await sync.enable({ serverUrl: server.url, registrationToken: server.token });
  await sync.syncNow();
  expect(sizes.length).toBeGreaterThan(1);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(1024 * 1024);
  expect(cursor(db).pushed_cursor).toBe(uploadCursor(db));
});

it.each(["headers", "body"])(
  "aborts stalled %s after twenty seconds and records the timeout without moving cursors",
  async (phase) => {
    vi.useFakeTimers();
    const db = open();
    seed(db, "https://relay.example.com");
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), ms);
        return controller.signal;
      });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_url, options) => {
        if (phase === "body")
          return new Response(
            new ReadableStream({
              start(controller) {
                options!.signal!.addEventListener(
                  "abort",
                  () => controller.error(new Error("aborted")),
                  { once: true },
                );
              },
            }),
          );
        return new Promise((_resolve, reject) => {
          options!.signal!.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          );
        });
      });
    const sync = client(db, fetcher);
    const pending = expect(sync.syncNow()).rejects.toThrow("超时");
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    expect(timeout).toHaveBeenCalledWith(20000);
    await vi.advanceTimersByTimeAsync(20000);
    await pending;
    expect(cursor(db)).toEqual({ pushed_cursor: 0, pulled_cursor: 0 });
    expect(sync.status().error).toContain("超时");
  },
);

it.each([false, true])(
  "uploads local commits before a pull times out (WASM: %s)",
  async (wasm) => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    const db = open(wasm);
    seed(db, "https://relay.example.com");
    create(db, "拉取故障时仍需上传");
    const outbox = listChangesSince(db, 0, 1000);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_url, options) => {
        if (options?.method === "POST")
          return Response.json({
            accepted: outbox.changes.length,
            lastServerSeq: outbox.cursor,
          });
        return new Promise((_resolve, reject) => {
          options!.signal!.addEventListener(
            "abort",
            () => reject(new Error("aborted")),
            { once: true },
          );
        });
      });
    const sync = client(db, fetcher);
    const pending = expect(sync.syncNow()).rejects.toThrow("超时");
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    const [url, options] = fetcher.mock.calls[0];
    expect(String(url)).toContain("/changes");
    expect(options?.method).toBe("POST");
    expect(
      (JSON.parse(String(options?.body)) as { changes: unknown[] }).changes,
    ).toHaveLength(outbox.changes.length);
    expect(String(fetcher.mock.calls[1][0])).toContain("after=0&limit=50");
    expect(cursor(db)).toEqual({
      pushed_cursor: uploadCursor(db),
      pulled_cursor: 0,
    });
    await vi.advanceTimersByTimeAsync(20_000);
    await pending;
    expect(cursor(db)).toEqual({
      pushed_cursor: uploadCursor(db),
      pulled_cursor: 0,
    });
    expect(sync.status().error).toContain("超时");
  },
);

it.each([false, true])(
  "bounds streamed responses at 48 MiB (oversized: %s)",
  async (oversized) => {
    const db = open();
    seed(db, "https://relay.example.com");
    const cancel = vi.fn();
    const chunk = new Uint8Array(1024 * 1024).fill(32);
    const json = new TextEncoder().encode(
      JSON.stringify({ changes: [], lastServerSeq: 0, more: false }),
    );
    let remaining = 48 * 1024 * 1024 + (oversized ? 1 : 0);
    let signal!: AbortSignal;
    let reads = 0;
    const sync = client(db, async (_url, options) => {
      signal = options!.signal!;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            reads++;
            if (!remaining) {
              if (oversized) return controller.enqueue(chunk);
              return controller.close();
            }
            if (remaining > 48 * 1024 * 1024 - json.length) {
              controller.enqueue(json);
              remaining -= json.length;
            } else {
              const value = chunk.subarray(
                0,
                Math.min(chunk.length, remaining),
              );
              remaining -= value.length;
              controller.enqueue(value);
            }
          },
          cancel,
        }),
      );
    });
    if (oversized) {
      await expect(sync.syncNow()).rejects.toMatchObject({
        code: "SYNC_ERROR",
        message: expect.stringContaining("48 MiB"),
      });
      expect(cancel).toHaveBeenCalledOnce();
      expect(signal.aborted).toBe(true);
      expect(sync.status().error).toContain("48 MiB");
      expect(cursor(db)).toEqual({ pushed_cursor: 0, pulled_cursor: 0 });
    } else {
      await expect(sync.syncNow()).resolves.toMatchObject({ error: null });
    }
    expect(reads).toBeLessThanOrEqual(51);
  },
);

it("rejects invalid registration and preserves the disabled state and local data", async () => {
  const server = await relay(),
    db = open(),
    sync = client(db);
  create(db);
  await expect(
    sync.enable({
      serverUrl: "http://example.com",
      registrationToken: server.token,
    }),
  ).rejects.toThrow("有效");
  await expect(
    sync.enable({ serverUrl: server.url, registrationToken: "x".repeat(40) }),
  ).rejects.toThrow("需要重新配对");
  expect(sync.status().enabled).toBe(false);
  expect(createQueries(db).workspaceSnapshot().counts.todo).toBe(1);
});

it("drains a local commit made while an otherwise empty pull is in flight", async () => {
  const db = open();
  seed(db, "https://relay.example.com");
  let release!: (response: Response) => void;
  let hold = true;
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(async (_url, options) => {
      if (options?.method === "POST")
        return Response.json({
          accepted: (JSON.parse(String(options.body)) as { changes: unknown[] })
            .changes.length,
          lastServerSeq: 0,
        });
      if (hold) {
        hold = false;
        return new Promise((resolve) => {
          release = resolve;
        });
      }
      return Response.json({ changes: [], lastServerSeq: 0, more: false });
    });
  const sync = client(db, fetcher);
  const cycle = sync.syncNow();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
  create(db);
  sync.localCommitted();
  release(Response.json({ changes: [], lastServerSeq: 0, more: false }));
  await cycle;
  expect(cursor(db).pushed_cursor).toBe(uploadCursor(db));
  expect(cursor(db).pushed_cursor).toBeGreaterThan(0);
});
