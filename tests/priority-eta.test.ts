import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { createCommands } from "../src/worker/commands";
import { migrateSchema } from "../src/worker/migrate";
import { createQueries } from "../src/worker/queries";
import { applyRemoteChanges, listChangesSince } from "../src/worker/sync";

function openDb() {
  const db = new Database(":memory:");
  migrateSchema(db);
  return db;
}

describe("优先级与 ETA 持久化及同步", () => {
  it("创建、更新、清除 priority 与 etaAt 并能同步到另一设备", () => {
    const dbA = openDb();
    const dbB = openDb();
    const cmdA = createCommands(dbA);
    const qA = createQueries(dbA);
    const qB = createQueries(dbB);

    const eta1 = Date.now() + 90 * 60 * 1000;
    const created = cmdA.createTask({
      commandId: globalThis.crypto.randomUUID(),
      title: "修复生产支付超时告警",
      note: "检查网关重试策略",
      priority: 0,
      etaAt: eta1,
    });

    const snap1 = qA.workspaceSnapshot();
    expect(snap1.unfinished).toHaveLength(1);
    expect(snap1.unfinished[0]?.priority).toBe(0);
    expect(snap1.unfinished[0]?.etaAt).toBe(eta1);

    // Sync to device B
    const changes1 = listChangesSince(dbA, 0, 100);
    applyRemoteChanges(dbB, changes1.changes);
    const snapB1 = qB.workspaceSnapshot();
    expect(snapB1.unfinished).toHaveLength(1);
    expect(snapB1.unfinished[0]?.priority).toBe(0);
    expect(snapB1.unfinished[0]?.etaAt).toBe(eta1);

    // Update priority to P1 and clear ETA
    const task = snap1.unfinished[0]!;
    const updated = cmdA.updateTask({
      commandId: globalThis.crypto.randomUUID(),
      taskId: task.id,
      expectedVersion: task.version,
      title: task.title,
      priority: 1,
      etaAt: null,
    });
    expect(updated.value.changed).toBe(true);

    const detail = qA.taskDetail({
      taskId: created.value.taskId,
      breakpointOffset: 0,
      breakpointLimit: 10,
      transitionOffset: 0,
      transitionLimit: 10,
    });
    expect(detail.task.priority).toBe(1);
    expect(detail.task.etaAt).toBeNull();

    // Sync update to device B
    const changes2 = listChangesSince(dbA, changes1.cursor, 100);
    applyRemoteChanges(dbB, changes2.changes);
    const snapB2 = qB.workspaceSnapshot();
    expect(snapB2.unfinished[0]?.priority).toBe(1);
    expect(snapB2.unfinished[0]?.etaAt).toBeNull();

    dbA.close();
    dbB.close();
  });
});
