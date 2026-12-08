import { Fragment, useMemo, useState } from "react";
import { AlertTriangle, ArrowDownUp, ArrowUpRight, Play } from "lucide-react";
import type { Page, TaskSummary } from "../../../shared/contracts";
import type { TaskStatus } from "../../../shared/task";
import {
  TASK_STATUS_LABEL,
  compareTasksByUrgency,
  getEtaUrgency,
  isUrgentTask,
} from "../../../shared/task";
import { formatDateTime, formatDay, nextStepText } from "../lib/format";
import { EtaBadge, PriorityBadge, useNowTick } from "../ui/PriorityEtaBadges";
import {
  EmptyState,
  IconButton,
  StatusDot,
  StatusMark,
} from "../ui/primitives";

type SortMode = "urgency" | "recent";

export type ListFilter = "unfinished" | "todo" | "paused" | "waiting" | "ended";

type Props = {
  filter: ListFilter;
  unfinished: TaskSummary[];
  ended: Page<TaskSummary> | null;
  endedLoading: boolean;
  onFilter: (filter: ListFilter) => void;
  onOpen: (task: TaskSummary) => void;
  onStart: (task: TaskSummary) => void;
  onLoadMore: () => void;
};

const FILTERS: { id: ListFilter; label: string }[] = [
  { id: "unfinished", label: "未结束" },
  { id: "todo", label: "待处理" },
  { id: "paused", label: "暂停" },
  { id: "waiting", label: "等待" },
  { id: "ended", label: "已结束" },
];

export function TaskBoard({
  filter,
  unfinished,
  ended,
  endedLoading,
  onFilter,
  onOpen,
  onStart,
  onLoadMore,
}: Props) {
  const [sortMode, setSortMode] = useState<SortMode>("urgency");
  const [onlyUrgent, setOnlyUrgent] = useState(false);
  const now = useNowTick();

  const urgentStats = useMemo(() => {
    let overdue = 0;
    let p0 = 0;
    let imminent = 0;
    let total = 0;
    for (const task of unfinished) {
      if (!isUrgentTask(task, now)) continue;
      total += 1;
      const u = getEtaUrgency(task.etaAt, now);
      if (u === "overdue") overdue += 1;
      else if (u === "imminent") imminent += 1;
      if (task.priority === 0) p0 += 1;
    }
    return { overdue, p0, imminent, total };
  }, [unfinished, now]);

  const items = useMemo(() => {
    if (filter === "ended") return ended?.items ?? [];
    let base =
      filter === "unfinished"
        ? unfinished
        : unfinished.filter((task) => task.status === filter);
    if (onlyUrgent) {
      base = base.filter((task) => isUrgentTask(task, now));
    }
    if (sortMode === "urgency") {
      return [...base].sort((a, b) => compareTasksByUrgency(a, b, now));
    }
    return [...base].sort(
      (a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id),
    );
  }, [ended, filter, onlyUrgent, sortMode, unfinished, now]);

  const topUrgentTask = useMemo(() => {
    if (urgentStats.total === 0) return null;
    const sorted = unfinished
      .filter((t) => isUrgentTask(t, now))
      .sort((a, b) => compareTasksByUrgency(a, b, now));
    return sorted[0] ?? null;
  }, [unfinished, urgentStats.total, now]);

  const meta =
    filter === "ended"
      ? ended
        ? `${ended.items.length} / ${ended.total} 条已结束`
        : "正在读取已结束事项"
      : `${items.length} 条记录 / ${onlyUrgent ? "仅看紧急" : labelOf(filter)}`;

  const urgentParts: string[] = [];
  if (urgentStats.overdue > 0)
    urgentParts.push(`${urgentStats.overdue} 条已逾期`);
  if (urgentStats.p0 > 0) urgentParts.push(`${urgentStats.p0} 条 P0`);
  if (urgentStats.imminent > 0)
    urgentParts.push(`${urgentStats.imminent} 条 2 小时内到期`);

  return (
    <article className="task-board">
      <div className="section-head">
        <div>
          <h3>所有线程</h3>
          <span className="section-meta">{meta}</span>
        </div>
        <div className="board-controls">
          {filter !== "ended" ? (
            <button
              type="button"
              className="sort-toggle"
              title="切换排序方式"
              onClick={() =>
                setSortMode((m) => (m === "urgency" ? "recent" : "urgency"))
              }
            >
              <ArrowDownUp size={12} aria-hidden="true" />
              <span>{sortMode === "urgency" ? "紧急度优先" : "最近更新"}</span>
            </button>
          ) : null}
          <div className="filter-tabs" role="tablist" aria-label="任务筛选">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={filter === item.id && !onlyUrgent}
                className={
                  filter === item.id && !onlyUrgent
                    ? "filter-tab active"
                    : "filter-tab"
                }
                onClick={() => {
                  setOnlyUrgent(false);
                  onFilter(item.id);
                }}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      {filter !== "ended" && urgentStats.total > 0 ? (
        <div className="urgent-strip" role="status">
          <div className="urgent-strip-main">
            <AlertTriangle
              size={14}
              className="urgent-strip-icon"
              aria-hidden="true"
            />
            <span>{urgentParts.join(" · ")}</span>
          </div>
          <div className="urgent-strip-actions">
            <button
              type="button"
              className={`urgent-strip-btn${onlyUrgent ? " is-active" : ""}`}
              onClick={() => setOnlyUrgent((v) => !v)}
            >
              {onlyUrgent ? "显示全部" : "仅看紧急"}
            </button>
            {topUrgentTask ? (
              <button
                type="button"
                className="urgent-strip-btn is-primary"
                onClick={() => onOpen(topUrgentTask)}
              >
                查看最紧急
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="task-list">
        {items.length === 0 ? (
          <EmptyState>
            {endedLoading
              ? "正在读取列表…"
              : onlyUrgent
                ? "当前筛选下没有紧急任务。"
                : "这里暂时没有记录。先记下一件新事。"}
          </EmptyState>
        ) : (
          items.map((task, index) => {
            const day =
              filter === "ended" && task.endedAt !== null
                ? new Date(task.endedAt)
                : null;
            const previous = items[index - 1]?.endedAt;
            const startsDay =
              day &&
              (previous == null ||
                day.toDateString() !== new Date(previous).toDateString());
            return (
              <Fragment key={task.id}>
                {startsDay ? (
                  <h4 className="task-day-heading">
                    {formatEndedDay(day, now)}
                  </h4>
                ) : null}
                <TaskRow
                  task={task}
                  now={now}
                  onOpen={() => onOpen(task)}
                  onStart={() => onStart(task)}
                />
              </Fragment>
            );
          })
        )}
      </div>
      {filter === "ended" && ended?.hasMore ? (
        <button type="button" className="load-more" onClick={onLoadMore}>
          加载更多（还有 {ended.total - ended.items.length} 条，不是全部）
        </button>
      ) : null}
    </article>
  );
}

function formatEndedDay(day: Date, now: number): string {
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const year = day.getFullYear();
  const monthDay = formatDay(day.getTime());
  const dateLabel =
    year === today.getFullYear() ? monthDay : `${year}年${monthDay}`;
  if (day.toDateString() === today.toDateString()) return `今天 · ${dateLabel}`;
  if (day.toDateString() === yesterday.toDateString())
    return `昨天 · ${dateLabel}`;
  return `${dateLabel} ${day.toLocaleDateString("zh-CN", { weekday: "short" })}`;
}

function TaskRow({
  task,
  now,
  onOpen,
  onStart,
}: {
  task: TaskSummary;
  now: number;
  onOpen: () => void;
  onStart: () => void;
}) {
  const sub =
    task.status === "waiting"
      ? waitingLine(task)
      : nextStepText(task) || task.note || "尚未留下说明";
  const startable =
    task.status === "todo" ||
    task.status === "paused" ||
    task.status === "waiting";
  const ended = task.status === "done" || task.status === "cancelled";
  const etaUrgency = ended ? null : getEtaUrgency(task.etaAt, now);
  const tierClass = ended
    ? ""
    : task.priority === 0 || etaUrgency === "overdue"
      ? " is-tier-critical"
      : task.priority === 1 && etaUrgency === "imminent"
        ? " is-tier-high"
        : task.priority === 3
          ? " is-tier-low"
          : "";

  return (
    <article
      className={`task-row${tierClass}`}
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter") onOpen();
      }}
    >
      <StatusDot status={task.status} />
      <div className="task-main">
        <div className="task-title">
          <PriorityBadge priority={task.priority} />
          <span className="task-title-text">{task.title}</span>
          {!ended ? <EtaBadge etaAt={task.etaAt} now={now} /> : null}
          {task.externalLink?.provider === "notion" ? (
            <span className="notion-badge">Notion</span>
          ) : null}
          {task.externalLink?.provider === "obsidian" ? (
            <span className="notion-badge">Obsidian</span>
          ) : null}
          {task.externalLink?.dueDate ? (
            <span className="notion-badge date-pill">
              {task.externalLink.dueDate}
            </span>
          ) : null}
        </div>
        <div className="task-sub">{sub}</div>
      </div>
      <div className="row-actions">
        <IconButton
          label="打开详情"
          onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}
        >
          <ArrowUpRight size={14} />
        </IconButton>
        {startable ? (
          <IconButton
            label="开始或继续"
            onClick={(event) => {
              event.stopPropagation();
              onStart();
            }}
          >
            <Play size={14} />
          </IconButton>
        ) : null}
      </div>
      {ended && task.endedAt !== null ? (
        <div className="task-end">
          <StatusMark status={task.status} />
          <time
            className="task-ended-at"
            dateTime={new Date(task.endedAt).toISOString()}
          >
            {task.status === "done" ? "完成于" : "取消于"}{" "}
            {formatDateTime(task.endedAt)}
          </time>
        </div>
      ) : (
        <StatusMark status={task.status} />
      )}
    </article>
  );
}

function labelOf(filter: ListFilter): string {
  if (filter === "unfinished") return "当前工作区";
  if (filter === "ended") return "已结束";
  return TASK_STATUS_LABEL[filter as TaskStatus];
}

function waitingLine(task: TaskSummary): string {
  const reason = task.waitReason || "等待条件";
  if (task.checkBackAt === null) return reason;
  return `${reason} · ${formatDateTime(task.checkBackAt)} 回看`;
}
