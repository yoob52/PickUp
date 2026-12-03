import type { TaskSummary, WorkspaceSnapshot } from "./contracts";

/** 任务状态；界面中文名称与 PRD 7.2 对应。 */
export type TaskStatus =
  "todo" | "doing" | "paused" | "waiting" | "done" | "cancelled";

export const TASK_STATUSES = [
  "todo",
  "doing",
  "paused",
  "waiting",
  "done",
  "cancelled",
] as const satisfies readonly TaskStatus[];

export const UNFINISHED_STATUSES = [
  "todo",
  "doing",
  "paused",
  "waiting",
] as const satisfies readonly TaskStatus[];

export const ENDED_STATUSES = [
  "done",
  "cancelled",
] as const satisfies readonly TaskStatus[];

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  todo: "待处理",
  doing: "进行中",
  paused: "已暂停",
  waiting: "等待中",
  done: "已完成",
  cancelled: "已取消",
};

/** PRD 7.3 状态转换表；这里是唯一的转换规则来源，worker 按此校验。 */
export const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  todo: ["doing", "waiting", "done", "cancelled"],
  doing: ["paused", "waiting", "done", "cancelled"],
  paused: ["doing", "waiting", "done", "cancelled"],
  waiting: ["todo", "doing", "done", "cancelled"],
  done: ["todo"],
  cancelled: ["todo"],
};

export function isEndedStatus(status: TaskStatus): boolean {
  return status === "done" || status === "cancelled";
}

export function isUnfinishedStatus(status: TaskStatus): boolean {
  return !isEndedStatus(status);
}

/** 可以进入 doing 的状态：todo / paused / waiting。 */
export function isStartableStatus(status: TaskStatus): boolean {
  return status === "todo" || status === "paused" || status === "waiting";
}

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}

/** 已到回看时间的等待事项，按回看时间从早到晚、id 升序。 */
export function dueCheckBacks(
  tasks: readonly TaskSummary[],
  now: number,
): TaskSummary[] {
  return tasks
    .filter(
      (task) =>
        task.status === "waiting" &&
        task.checkBackAt !== null &&
        task.checkBackAt <= now,
    )
    .sort(
      (a, b) =>
        (a.checkBackAt ?? 0) - (b.checkBackAt ?? 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

/** 下一个尚未到达的回看时间；没有则为 null。 */
export function nextCheckBackAt(
  tasks: readonly TaskSummary[],
  now: number,
): number | null {
  let next: number | null = null;
  for (const task of tasks) {
    if (task.status !== "waiting" || task.checkBackAt === null) continue;
    if (task.checkBackAt <= now) continue;
    if (next === null || task.checkBackAt < next) next = task.checkBackAt;
  }
  return next;
}

/** 任务优先级：0=P0 紧急，1=P1 重要，2=P2 常规，3=P3 低优；null 表示未设置。 */
export type TaskPriority = 0 | 1 | 2 | 3;

export const TASK_PRIORITIES = [
  0, 1, 2, 3,
] as const satisfies readonly TaskPriority[];

export const TASK_PRIORITY_LABEL: Record<TaskPriority, string> = {
  0: "P0",
  1: "P1",
  2: "P2",
  3: "P3",
};

export const TASK_PRIORITY_NAME: Record<TaskPriority, string> = {
  0: "紧急",
  1: "重要",
  2: "常规",
  3: "低优",
};

export type EtaUrgency = "overdue" | "imminent" | "today" | "soon" | "later";

/** 临近截止阈值：2 小时内。 */
export const ETA_IMMINENT_MS = 2 * 60 * 60 * 1000;
/** 到期前桌面提醒提前量：30 分钟。 */
export const ETA_REMINDER_LEAD_MS = 30 * 60 * 1000;

export function getEtaUrgency(
  etaAt: number | null,
  now: number,
): EtaUrgency | null {
  if (etaAt === null) return null;
  const diff = etaAt - now;
  if (diff < 0) return "overdue";
  if (diff <= ETA_IMMINENT_MS) return "imminent";
  const nowDate = new Date(now);
  const etaDate = new Date(etaAt);
  if (
    nowDate.getFullYear() === etaDate.getFullYear() &&
    nowDate.getMonth() === etaDate.getMonth() &&
    nowDate.getDate() === etaDate.getDate()
  ) {
    return "today";
  }
  const endOfDay = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
    23,
    59,
    59,
    999,
  ).getTime();
  if (etaAt <= endOfDay + 3 * 24 * 60 * 60 * 1000) return "soon";
  return "later";
}

/** 是否属于需要界面重点提示的紧急任务（已逾期、P0 或 2 小时内到期）。 */
export function isUrgentTask(
  task: Pick<TaskSummary, "status" | "priority" | "etaAt">,
  now: number,
): boolean {
  if (isEndedStatus(task.status)) return false;
  if (task.priority === 0) return true;
  const urgency = getEtaUrgency(task.etaAt, now);
  return urgency === "overdue" || urgency === "imminent";
}

function urgencySortTier(
  task: Pick<TaskSummary, "priority" | "etaAt">,
  now: number,
): number {
  const urgency = getEtaUrgency(task.etaAt, now);
  if (urgency === "overdue") return 0;
  if (urgency === "imminent" && (task.priority === 0 || task.priority === 1))
    return 1;
  if (task.priority === 0) return 2;
  if (urgency === "imminent") return 3;
  if (task.priority === 1) return 4;
  if (task.priority === 2) return 5;
  if (task.priority === 3) return 6;
  return 7;
}

const STATUS_SORT_WEIGHT: Record<TaskStatus, number> = {
  doing: 0,
  paused: 1,
  todo: 2,
  waiting: 3,
  done: 4,
  cancelled: 5,
};

/**
 * 紧急度优先排序（方案 B）：
 * 已逾期 > 2h 内临近 P0/P1（P1 临近排在无 ETA 的 P0 之前）> 其余 P0 > 2h 内其余任务 > P1 > P2 > P3 > 未设置。
 * 同档内按 ETA 从早到晚（有 ETA 优先于无 ETA），再按状态权重、更新时间降序、id 升序稳定排列。
 */
export function compareTasksByUrgency(
  a: Pick<TaskSummary, "id" | "status" | "priority" | "etaAt" | "updatedAt">,
  b: Pick<TaskSummary, "id" | "status" | "priority" | "etaAt" | "updatedAt">,
  now: number,
): number {
  const tierDiff = urgencySortTier(a, now) - urgencySortTier(b, now);
  if (tierDiff !== 0) return tierDiff;

  // Overdue tier: prioritize higher priority (P0 before P1 before null), then most overdue first
  if (urgencySortTier(a, now) === 0) {
    const pa = a.priority ?? 99;
    const pb = b.priority ?? 99;
    if (pa !== pb) return pa - pb;
  }

  // Within same tier: earlier ETA first, tasks with ETA before tasks without ETA
  if (a.etaAt !== null && b.etaAt !== null && a.etaAt !== b.etaAt) {
    return a.etaAt - b.etaAt;
  }
  if (a.etaAt !== null && b.etaAt === null) return -1;
  if (a.etaAt === null && b.etaAt !== null) return 1;

  // Within imminent P0/P1 tier with identical ETA: P0 before P1
  const pa = a.priority ?? 99;
  const pb = b.priority ?? 99;
  if (pa !== pb) return pa - pb;

  const statusDiff =
    STATUS_SORT_WEIGHT[a.status] - STATUS_SORT_WEIGHT[b.status];
  if (statusDiff !== 0) return statusDiff;
  if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** 处于 ETA 前 30 分钟提醒窗口内（未结束、未逾期）的任务。 */
export function dueEtaReminders(
  tasks: readonly TaskSummary[],
  now: number,
): TaskSummary[] {
  return tasks
    .filter(
      (task) =>
        !isEndedStatus(task.status) &&
        task.etaAt !== null &&
        task.etaAt > now &&
        task.etaAt - ETA_REMINDER_LEAD_MS <= now,
    )
    .sort(
      (a, b) =>
        (a.etaAt ?? 0) - (b.etaAt ?? 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

/** 下一个尚未到达的 ETA 提前提醒触发时间；没有则为 null。 */
export function nextEtaReminderAt(
  tasks: readonly TaskSummary[],
  now: number,
): number | null {
  let next: number | null = null;
  for (const task of tasks) {
    if (isEndedStatus(task.status) || task.etaAt === null) continue;
    const triggerAt = task.etaAt - ETA_REMINDER_LEAD_MS;
    if (triggerAt <= now) continue;
    if (next === null || triggerAt < next) next = triggerAt;
  }
  return next;
}

export type StatusCounts = Record<TaskStatus, number> & {
  unfinished: number;
};

export function emptyCounts(): StatusCounts {
  return {
    todo: 0,
    doing: 0,
    paused: 0,
    waiting: 0,
    done: 0,
    cancelled: 0,
    unfinished: 0,
  };
}

export function emptyWorkspaceSnapshot(): WorkspaceSnapshot {
  return {
    revision: 0,
    currentTask: null,
    counts: emptyCounts(),
    unfinished: [],
    resume: null,
    nextUp: null,
    nextUpVersion: 0,
  };
}
