import { describe, expect, it } from "vitest";
import {
  ENDED_STATUSES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_STATUS_LABEL,
  TASK_TRANSITIONS,
  UNFINISHED_STATUSES,
  canTransition,
  compareTasksByUrgency,
  dueCheckBacks,
  dueEtaReminders,
  emptyCounts,
  emptyWorkspaceSnapshot,
  getEtaUrgency,
  isEndedStatus,
  isStartableStatus,
  isUnfinishedStatus,
  isUrgentTask,
  nextCheckBackAt,
  nextEtaReminderAt,
  type TaskPriority,
  type TaskStatus,
} from "../src/shared/task";
import type { TaskSummary } from "../src/shared/contracts";

describe("状态定义", () => {
  it("覆盖 PRD 的六种状态且都有中文名称", () => {
    expect([...TASK_STATUSES]).toEqual([
      "todo",
      "doing",
      "paused",
      "waiting",
      "done",
      "cancelled",
    ]);
    for (const status of TASK_STATUSES)
      expect(TASK_STATUS_LABEL[status].length).toBeGreaterThan(0);
    expect([...ENDED_STATUSES]).toEqual(["done", "cancelled"]);
    expect([...UNFINISHED_STATUSES]).toEqual([
      "todo",
      "doing",
      "paused",
      "waiting",
    ]);
  });

  it("区分未结束、已结束与可开始状态", () => {
    for (const status of TASK_STATUSES) {
      expect(isEndedStatus(status)).toBe(
        status === "done" || status === "cancelled",
      );
      expect(isUnfinishedStatus(status)).toBe(!isEndedStatus(status));
      expect(isStartableStatus(status)).toBe(
        status === "todo" || status === "paused" || status === "waiting",
      );
    }
  });
});

describe("状态转换表", () => {
  const legal: [TaskStatus, TaskStatus][] = [
    ["todo", "doing"],
    ["todo", "waiting"],
    ["todo", "done"],
    ["todo", "cancelled"],
    ["doing", "paused"],
    ["doing", "waiting"],
    ["doing", "done"],
    ["doing", "cancelled"],
    ["paused", "doing"],
    ["paused", "waiting"],
    ["paused", "done"],
    ["paused", "cancelled"],
    ["waiting", "todo"],
    ["waiting", "doing"],
    ["waiting", "done"],
    ["waiting", "cancelled"],
    ["done", "todo"],
    ["cancelled", "todo"],
  ];

  it("允许 PRD 列出的转换", () => {
    for (const [from, to] of legal) expect(canTransition(from, to)).toBe(true);
  });

  it("拒绝表中不存在的转换", () => {
    const illegal = legal.map(([from, to]) => `${from}->${to}`);
    for (const from of TASK_STATUSES)
      for (const to of TASK_STATUSES)
        if (!illegal.includes(`${from}->${to}`))
          expect(canTransition(from, to)).toBe(false);
  });

  it("暂停任务不能直接回到待处理，只能通过开始或重新打开", () => {
    expect(canTransition("paused", "todo")).toBe(false);
    expect(canTransition("done", "doing")).toBe(false);
    expect(canTransition("cancelled", "doing")).toBe(false);
    expect(TASK_TRANSITIONS.waiting).toContain("todo");
  });
});

describe("空快照", () => {
  it("没有任务时没有当前任务，也不虚构推荐", () => {
    const snapshot = emptyWorkspaceSnapshot();
    expect(snapshot.revision).toBe(0);
    expect(snapshot.currentTask).toBeNull();
    expect(snapshot.resume).toBeNull();
    expect(snapshot.nextUp).toBeNull();
    expect(snapshot.unfinished).toEqual([]);
    expect(snapshot.counts).toEqual(emptyCounts());
    expect(snapshot.nextUpVersion).toBe(0);
  });

  it("每次返回独立对象，避免共享可变状态", () => {
    const first = emptyWorkspaceSnapshot();
    first.counts.todo = 5;
    expect(emptyWorkspaceSnapshot().counts.todo).toBe(0);
  });
});

describe("何时回看", () => {
  function summary(
    id: string,
    status: TaskStatus,
    checkBackAt: number | null,
    priority: TaskPriority | null = null,
    etaAt: number | null = null,
  ): TaskSummary {
    return {
      id,
      title: id,
      note: "",
      priority,
      etaAt,
      status,
      waitReason: "",
      checkBackAt,
      createdAt: 1,
      updatedAt: 1,
      statusChangedAt: 1,
      statusRevision: 1,
      endedAt: null,
      version: 1,
      breakpointCount: 0,
      latestBreakpoint: null,
    };
  }

  const tasks = [
    summary("b", "waiting", 100),
    summary("later", "waiting", 300),
    summary("a", "waiting", 100),
    summary("early", "waiting", 50),
    summary("none", "waiting", null),
    summary("todo", "todo", null),
  ];

  it("只返回已到时间的等待事项，按回看时间与 id 稳定排序", () => {
    expect(dueCheckBacks(tasks, 99).map((task) => task.id)).toEqual(["early"]);
    expect(dueCheckBacks(tasks, 100).map((task) => task.id)).toEqual([
      "early",
      "a",
      "b",
    ]);
    expect(dueCheckBacks(tasks, 49)).toEqual([]);
  });

  it("给出下一个尚未到达的回看时间", () => {
    expect(nextCheckBackAt(tasks, 0)).toBe(50);
    expect(nextCheckBackAt(tasks, 100)).toBe(300);
    expect(nextCheckBackAt(tasks, 300)).toBeNull();
  });
});

describe("优先级与 ETA 规则", () => {
  const now = new Date(2026, 11, 3, 14, 0, 0, 0).getTime();
  const min = 60_000;
  const hour = 60 * min;

  function makeTask(
    id: string,
    priority: TaskPriority | null,
    etaAt: number | null,
    status: TaskStatus = "todo",
    updatedAt = now,
  ): TaskSummary {
    return {
      id,
      title: id,
      note: "",
      priority,
      etaAt,
      status,
      waitReason: "",
      checkBackAt: null,
      createdAt: now - hour,
      updatedAt,
      statusChangedAt: now - hour,
      statusRevision: 1,
      endedAt: status === "done" || status === "cancelled" ? now : null,
      version: 1,
      breakpointCount: 0,
      latestBreakpoint: null,
    };
  }

  it("按剩余时间准确分级 ETA 紧迫度", () => {
    expect(TASK_PRIORITIES).toEqual([0, 1, 2, 3]);
    expect(getEtaUrgency(null, now)).toBeNull();
    expect(getEtaUrgency(now - 5 * min, now)).toBe("overdue");
    expect(getEtaUrgency(now + 45 * min, now)).toBe("imminent");
    expect(getEtaUrgency(now + 4 * hour, now)).toBe("today");
    expect(getEtaUrgency(now + 24 * hour, now)).toBe("soon");
    expect(getEtaUrgency(now + 7 * 24 * hour, now)).toBe("later");
  });

  it("紧急度排序：已逾期 > 2h 内 P1/P0（P1 临近排在无 ETA 的 P0 之前）> 其余 P0 > P1 > P2 > P3 > 未设置", () => {
    const overdueP1 = makeTask("overdue-p1", 1, now - 15 * min);
    const imminentP1 = makeTask("imminent-p1", 1, now + 45 * min);
    const p0NoEta = makeTask("p0-no-eta", 0, null);
    const p0Later = makeTask("p0-later", 0, now + 5 * hour);
    const imminentP2 = makeTask("imminent-p2", 2, now + 30 * min);
    const p1Later = makeTask("p1-later", 1, now + 6 * hour);
    const p2NoEta = makeTask("p2-no-eta", 2, null);
    const p3NoEta = makeTask("p3-no-eta", 3, null);
    const plain = makeTask("plain", null, null);

    const sorted = [
      plain,
      p3NoEta,
      p2NoEta,
      p1Later,
      p0NoEta,
      p0Later,
      imminentP2,
      imminentP1,
      overdueP1,
    ].sort((a, b) => compareTasksByUrgency(a, b, now));

    expect(sorted.map((t) => t.id)).toEqual([
      "overdue-p1",
      "imminent-p1",
      "p0-later",
      "p0-no-eta",
      "imminent-p2",
      "p1-later",
      "p2-no-eta",
      "p3-no-eta",
      "plain",
    ]);
  });

  it("正确识别需要重点提示的紧急任务与 30 分钟前桌面提醒窗口", () => {
    const doneP0 = makeTask("done-p0", 0, now + 10 * min, "done");
    const dueSoon = makeTask("due-soon", 1, now + 20 * min);
    const later = makeTask("later", 2, now + 90 * min);

    expect(isUrgentTask(doneP0, now)).toBe(false);
    expect(isUrgentTask(dueSoon, now)).toBe(true);
    expect(isUrgentTask(later, now)).toBe(true);

    expect(
      dueEtaReminders([doneP0, dueSoon, later], now).map((t) => t.id),
    ).toEqual(["due-soon"]);
    expect(nextEtaReminderAt([doneP0, dueSoon, later], now)).toBe(
      later.etaAt! - 30 * min,
    );
  });
});
