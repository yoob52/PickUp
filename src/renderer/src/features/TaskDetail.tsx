import { useEffect, useRef, useState } from "react";
import { ArchiveX, Check, Clock3, Pencil, Play, RotateCcw } from "lucide-react";
import type {
  BreakpointDraft,
  BreakpointRecord,
  BreakpointSummary,
  TaskDetail as TaskDetailDto,
} from "../../../shared/contracts";
import {
  BREAKPOINT_FIELD_MAX_LENGTH,
  NOTE_MAX_LENGTH,
  TITLE_MAX_LENGTH,
  type TaskSummary,
} from "../../../shared/contracts";
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_LABEL,
  TASK_STATUS_LABEL,
  type TaskPriority,
} from "../../../shared/task";
import {
  createPending,
  emptyBreakpoint,
  invokeCommand,
  taskRef,
} from "../lib/command";
import { formatDateTime } from "../lib/format";
import { DateTimePicker } from "../ui/DateTimePicker";
import {
  EtaBadge,
  PriorityBadge,
  computeEtaPreset,
  useNowTick,
} from "../ui/PriorityEtaBadges";
import { Button, Field, StatusDot } from "../ui/primitives";
import { Modal } from "../ui/Modal";

type Props = {
  taskId: string;
  revision: number;
  stacked?: boolean;
  onClose: () => void;
  onStart: (task: TaskSummary) => void;
  onWait: (task: TaskSummary) => void;
  onComplete: (task: TaskSummary) => void;
  onRefresh: () => Promise<boolean>;
  onNotice: (text: string, tone?: "ok" | "error") => void;
};

export function TaskDetailDialog({
  taskId,
  revision,
  stacked,
  onClose,
  onStart,
  onWait,
  onComplete,
  onRefresh,
  onNotice,
}: Props) {
  const [detail, setDetail] = useState<TaskDetailDto | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const now = useNowTick();
  const [bp, setBp] = useState<BreakpointDraft>(emptyBreakpoint());
  const seq = useRef(0);
  const editingRef = useRef(false);
  const detailRef = useRef<TaskDetailDto | null>(null);
  editingRef.current = editing;
  const pendingUpdate =
    useRef(
      createPending<{
        commandId: string;
        taskId: string;
        expectedVersion: number;
        title: string;
        note?: string;
        priority?: TaskPriority | null;
        etaAt?: number | null;
      }>(),
    );
  const pendingAction = useRef(createPending<{ commandId: string }>());
  const pendingBreakpoint =
    useRef(
      createPending<{
        commandId: string;
        taskId: string;
        expectedVersion: number;
        breakpoint: BreakpointDraft;
      }>(),
    );

  async function load(kind: "full" | "breakpoints" | "transitions" = "full") {
    const current = ++seq.current;
    const prev = detailRef.current;
    const result = await window.pickup.getTaskDetail({
      taskId,
      breakpointOffset:
        kind === "breakpoints" && prev
          ? prev.breakpoints.offset + prev.breakpoints.limit
          : 0,
      breakpointLimit: 10,
      transitionOffset:
        kind === "transitions" && prev
          ? prev.transitions.offset + prev.transitions.limit
          : 0,
      transitionLimit: 20,
    });
    if (current !== seq.current) return;
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setError("");
    setDetail((currentDetail) => {
      let next = result.value;
      if (kind === "breakpoints" && currentDetail) {
        next = {
          ...result.value,
          breakpoints: {
            ...result.value.breakpoints,
            items: [
              ...currentDetail.breakpoints.items,
              ...result.value.breakpoints.items,
            ],
          },
          transitions: currentDetail.transitions,
        };
      } else if (kind === "transitions" && currentDetail) {
        next = {
          ...result.value,
          transitions: {
            ...result.value.transitions,
            items: [
              ...currentDetail.transitions.items,
              ...result.value.transitions.items,
            ],
          },
          breakpoints: currentDetail.breakpoints,
        };
      }
      detailRef.current = next;
      return next;
    });
    if (!editingRef.current) {
      setTitle(result.value.task.title);
      setNote(result.value.task.note);
    }
  }

  useEffect(() => {
    void load("full");
    return () => {
      seq.current += 1;
    };
  }, [taskId, revision]);

  async function saveEdit() {
    if (!detail || busy) return;
    const trimmed = title.trim();
    if (!trimmed) {
      setError("请填写任务标题");
      return;
    }
    setBusy(true);
    const input = pendingUpdate.current.take(
      (commandId) => ({
        commandId,
        taskId: detail.task.id,
        expectedVersion: detail.task.version,
        title: trimmed,
        note,
      }),
      (current) =>
        current.expectedVersion === detail.task.version &&
        current.title === trimmed &&
        current.note === note,
    );
    try {
      const result = await invokeCommand(input.commandId, () =>
        window.pickup.updateTask(input),
      );
      if (!result.ok) {
        setError(result.message);
        onNotice(result.message, "error");
        if (result.code === "STATE_CONFLICT") {
          pendingUpdate.current.clear();
          await load("full");
        }
        return;
      }
      pendingUpdate.current.clear();
      setEditing(false);
      editingRef.current = false;
      const refreshed = await onRefresh();
      await load("full");
      onNotice(
        refreshed ? "任务内容已更新，状态保持不变。" : "已保存，但界面未刷新。",
      );
    } finally {
      setBusy(false);
    }
  }

  async function saveMeta(patch: {
    priority?: TaskPriority | null;
    etaAt?: number | null;
  }) {
    if (!detail || busy) return;
    setBusy(true);
    const input = pendingUpdate.current.take(
      (commandId) => ({
        commandId,
        taskId: detail.task.id,
        expectedVersion: detail.task.version,
        title: detail.task.title,
        priority: patch.priority,
        etaAt: patch.etaAt,
      }),
      (current) =>
        current.expectedVersion === detail.task.version &&
        current.priority === patch.priority &&
        current.etaAt === patch.etaAt,
    );
    try {
      const result = await invokeCommand(input.commandId, () =>
        window.pickup.updateTask(input),
      );
      if (!result.ok) {
        setError(result.message);
        onNotice(result.message, "error");
        if (result.code === "STATE_CONFLICT") {
          pendingUpdate.current.clear();
          await load("full");
        }
        return;
      }
      pendingUpdate.current.clear();
      const refreshed = await onRefresh();
      await load("full");
      if (result.value.changed) {
        onNotice(
          refreshed ? "优先级与 ETA 已更新。" : "已保存，但界面未刷新。",
          refreshed ? "ok" : "error",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  async function savePoint() {
    if (!detail || busy) return;
    setBusy(true);
    const input = pendingBreakpoint.current.take(
      (commandId) => ({
        commandId,
        taskId: detail.task.id,
        expectedVersion: detail.task.version,
        breakpoint: bp,
      }),
      (current) =>
        current.expectedVersion === detail.task.version &&
        JSON.stringify(current.breakpoint) === JSON.stringify(bp),
    );
    try {
      const result = await invokeCommand(input.commandId, () =>
        window.pickup.saveBreakpoint({
          commandId: input.commandId,
          task: {
            taskId: input.taskId,
            expectedVersion: input.expectedVersion,
          },
          breakpoint: input.breakpoint,
        }),
      );
      if (!result.ok) {
        setError(result.message);
        onNotice(result.message, "error");
        if (result.code === "STATE_CONFLICT") {
          pendingBreakpoint.current.clear();
          await load("full");
        }
        return;
      }
      pendingBreakpoint.current.clear();
      setBp(emptyBreakpoint());
      const refreshed = await onRefresh();
      await load("full");
      onNotice(
        result.value.saved
          ? refreshed
            ? "已保存断点。"
            : "已保存，但界面未刷新。"
          : "空断点未写入，历史保持不变。",
      );
    } finally {
      setBusy(false);
    }
  }

  async function runStatus(
    kind: "cancel" | "reopen" | "resolve",
    task: TaskSummary,
  ) {
    if (busy) return;
    setBusy(true);
    const input = pendingAction.current.take(
      (commandId) => ({ commandId }),
      () => true,
    );
    const payload = {
      commandId: input.commandId,
      task: taskRef(task),
    };
    try {
      const result =
        kind === "cancel"
          ? await invokeCommand(input.commandId, () =>
              window.pickup.cancelTask(payload),
            )
          : kind === "reopen"
            ? await invokeCommand(input.commandId, () =>
                window.pickup.reopenTask(payload),
              )
            : await invokeCommand(input.commandId, () =>
                window.pickup.resolveWaiting(payload),
              );
      if (!result.ok) {
        setError(result.message);
        onNotice(result.message, "error");
        if (result.code === "STATE_CONFLICT") await load("full");
        pendingAction.current.clear();
        return;
      }
      pendingAction.current.clear();
      await onRefresh();
      onNotice(
        kind === "cancel"
          ? "已取消这件事。需要时可从已结束重新打开。"
          : kind === "reopen"
            ? "已重新打开，断点历史仍然保留。"
            : "等待条件已记下满足，任务回到待处理。",
      );
      onClose();
    } finally {
      setBusy(false);
    }
  }

  const task = detail?.task;
  const unfinished =
    task && task.status !== "done" && task.status !== "cancelled";

  return (
    <Modal
      wide
      stacked={stacked}
      eyebrow="任务详情"
      title={task?.title ?? "任务详情"}
      onClose={onClose}
    >
      {task ? (
        <div className="detail-status">
          <StatusDot status={task.status} />
          <span>{TASK_STATUS_LABEL[task.status]}</span>
          <PriorityBadge priority={task.priority} showName />
          {unfinished ? <EtaBadge etaAt={task.etaAt} now={now} /> : null}
        </div>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {!detail ? (
        <p className="helper">正在读取详情…</p>
      ) : (
        <div className="detail-grid">
          <div>
            <section className="detail-section">
              <div className="detail-section-head">
                <h4>{editing ? "编辑内容" : "备注"}</h4>
                {unfinished ? (
                  <button
                    type="button"
                    className="expand-link"
                    onClick={() => {
                      const next = !editing;
                      setEditing(next);
                      editingRef.current = next;
                      if (!next && detail) {
                        setTitle(detail.task.title);
                        setNote(detail.task.note);
                      }
                    }}
                  >
                    <Pencil size={13} />
                    {editing ? "返回" : "编辑"}
                  </button>
                ) : null}
              </div>
              {editing ? (
                <>
                  <Field id="edit-title" label="标题">
                    <input
                      id="edit-title"
                      maxLength={TITLE_MAX_LENGTH}
                      value={title}
                      disabled={busy}
                      onChange={(event) => setTitle(event.target.value)}
                    />
                  </Field>
                  <Field id="edit-note" label="备注">
                    <textarea
                      id="edit-note"
                      maxLength={NOTE_MAX_LENGTH}
                      value={note}
                      disabled={busy}
                      onChange={(event) => setNote(event.target.value)}
                    />
                  </Field>
                  <Button onClick={() => void saveEdit()} disabled={busy}>
                    保存修改
                  </Button>
                </>
              ) : (
                <p className="detail-copy">{task?.note || "还没有备注。"}</p>
              )}
            </section>
            <section className="detail-section">
              <h4>最新断点</h4>
              {task?.latestBreakpoint ? (
                <BreakpointCopy point={task.latestBreakpoint} />
              ) : (
                <p className="detail-copy">尚未留下断点。</p>
              )}
            </section>
            {unfinished ? (
              <section className="detail-section">
                <h4>补一条断点</h4>
                <Field id="detail-next" label="下一步">
                  <textarea
                    id="detail-next"
                    maxLength={BREAKPOINT_FIELD_MAX_LENGTH}
                    value={bp.nextStep}
                    disabled={busy}
                    onChange={(event) =>
                      setBp((current) => ({
                        ...current,
                        nextStep: event.target.value,
                      }))
                    }
                  />
                </Field>
                <Field id="detail-progress" label="已做进展">
                  <textarea
                    id="detail-progress"
                    maxLength={BREAKPOINT_FIELD_MAX_LENGTH}
                    value={bp.progress}
                    disabled={busy}
                    onChange={(event) =>
                      setBp((current) => ({
                        ...current,
                        progress: event.target.value,
                      }))
                    }
                  />
                </Field>
                <Field id="detail-ref" label="参考文本">
                  <textarea
                    id="detail-ref"
                    maxLength={BREAKPOINT_FIELD_MAX_LENGTH}
                    value={bp.referenceText}
                    disabled={busy}
                    onChange={(event) =>
                      setBp((current) => ({
                        ...current,
                        referenceText: event.target.value,
                      }))
                    }
                  />
                </Field>
                <Button onClick={() => void savePoint()} disabled={busy}>
                  保存断点
                </Button>
              </section>
            ) : null}
            <section className="detail-section">
              <h4>断点历史</h4>
              {detail.breakpoints.items.length === 0 ? (
                <p className="detail-copy">
                  尚未留下断点。下一次暂停时，一句话就够。
                </p>
              ) : (
                detail.breakpoints.items.map((item) => (
                  <div className="breakpoint-item" key={item.seq}>
                    <div className="breakpoint-time">
                      {formatDateTime(item.savedAt)}
                    </div>
                    <BreakpointCopy point={item} />
                  </div>
                ))
              )}
              {detail.breakpoints.hasMore ? (
                <button
                  type="button"
                  className="expand-link"
                  onClick={() => void load("breakpoints")}
                >
                  加载更早的断点（{detail.breakpoints.items.length} /{" "}
                  {detail.breakpoints.total}）
                </button>
              ) : null}
            </section>
            <section className="detail-section">
              <h4>状态历史</h4>
              {detail.transitions.items.map((item) => (
                <p className="helper" key={item.seq}>
                  {item.fromStatus
                    ? TASK_STATUS_LABEL[item.fromStatus]
                    : "新建"}{" "}
                  → {TASK_STATUS_LABEL[item.toStatus]} ·{" "}
                  {formatDateTime(item.changedAt)}
                </p>
              ))}
              {detail.transitions.hasMore ? (
                <button
                  type="button"
                  className="expand-link"
                  onClick={() => void load("transitions")}
                >
                  加载更早的状态变化（{detail.transitions.items.length} /{" "}
                  {detail.transitions.total}）
                </button>
              ) : null}
            </section>
          </div>
          <aside className="detail-side">
            {unfinished && task ? (
              <div className="detail-meta-block">
                <div className="detail-meta-head">
                  <label>优先级</label>
                  {task.priority !== null ? (
                    <button
                      type="button"
                      className="meta-clear-link"
                      disabled={busy}
                      onClick={() => void saveMeta({ priority: null })}
                    >
                      清除
                    </button>
                  ) : null}
                </div>
                <div
                  className="detail-prio-row"
                  role="group"
                  aria-label="修改优先级"
                >
                  {TASK_PRIORITIES.map((level) => {
                    const selected = task.priority === level;
                    return (
                      <button
                        key={level}
                        type="button"
                        disabled={busy}
                        aria-pressed={selected}
                        className={`detail-prio-btn is-p${level}${selected ? " is-selected" : ""}`}
                        onClick={() =>
                          void saveMeta({ priority: selected ? null : level })
                        }
                      >
                        {TASK_PRIORITY_LABEL[level]}
                      </button>
                    );
                  })}
                </div>
                <div className="detail-meta-head" style={{ marginTop: 14 }}>
                  <label>预计截止（ETA）</label>
                  {task.etaAt !== null ? (
                    <button
                      type="button"
                      className="meta-clear-link"
                      disabled={busy}
                      onClick={() => void saveMeta({ etaAt: null })}
                    >
                      清除
                    </button>
                  ) : null}
                </div>
                <DateTimePicker
                  value={task.etaAt}
                  disabled={busy}
                  placeholder="设置预计截止时间"
                  onChange={(next) => void saveMeta({ etaAt: next })}
                />
                <div className="detail-eta-shortcuts">
                  <button
                    type="button"
                    className="detail-eta-btn"
                    disabled={busy}
                    onClick={() => {
                      const base = Math.max(
                        task.etaAt ?? Date.now(),
                        Date.now(),
                      );
                      void saveMeta({ etaAt: base + 2 * 60 * 60 * 1000 });
                    }}
                  >
                    {task.etaAt !== null ? "顺延 2 小时" : "2 小时内"}
                  </button>
                  <button
                    type="button"
                    className="detail-eta-btn"
                    disabled={busy}
                    onClick={() =>
                      void saveMeta({ etaAt: computeEtaPreset("tomorrow") })
                    }
                  >
                    明天 10:00
                  </button>
                </div>
              </div>
            ) : null}
            <label>创建时间</label>
            <div className="side-stat">
              {task ? formatDateTime(task.createdAt) : ""}
            </div>
            <p>
              {task?.endedAt
                ? `${formatDateTime(task.endedAt)} 结束`
                : "仍在工作区里"}
            </p>
            {task?.waitReason ? (
              <div className="detail-section">
                <h4>等待原因</h4>
                <p className="detail-copy">{task.waitReason}</p>
              </div>
            ) : null}
            {task?.checkBackAt != null ? (
              <div className="detail-section">
                <h4>何时回看</h4>
                <p className="detail-copy">
                  {formatDateTime(task.checkBackAt)}
                </p>
              </div>
            ) : null}
            <div className="detail-actions">
              {unfinished ? (
                <>
                  {task.status !== "doing" ? (
                    <Button
                      icon={<Play size={15} />}
                      onClick={() => onStart(task)}
                    >
                      继续处理
                    </Button>
                  ) : (
                    <Button kind="secondary" disabled>
                      正在处理
                    </Button>
                  )}
                  {task.status === "waiting" ? (
                    <Button
                      kind="secondary"
                      onClick={() => void runStatus("resolve", task)}
                    >
                      条件已满足
                    </Button>
                  ) : (
                    <Button
                      kind="secondary"
                      icon={<Clock3 size={15} />}
                      onClick={() => onWait(task)}
                    >
                      标记等待
                    </Button>
                  )}
                  <Button
                    kind="secondary"
                    icon={<Check size={15} />}
                    onClick={() => onComplete(task)}
                  >
                    完成
                  </Button>
                  <Button
                    kind="danger"
                    icon={<ArchiveX size={15} />}
                    onClick={() => void runStatus("cancel", task)}
                  >
                    取消这件事
                  </Button>
                </>
              ) : task ? (
                <Button
                  icon={<RotateCcw size={15} />}
                  onClick={() => void runStatus("reopen", task)}
                >
                  重新打开
                </Button>
              ) : null}
            </div>
          </aside>
        </div>
      )}
    </Modal>
  );
}

function BreakpointCopy({
  point,
}: {
  point: BreakpointSummary | BreakpointRecord;
}) {
  const reference = "referenceText" in point ? point.referenceText : undefined;
  if (!point.nextStep && !point.progress && !reference) {
    return <p className="detail-copy">尚未留下断点。</p>;
  }
  return (
    <div className="detail-copy">
      {point.nextStep ? (
        <p>
          <strong>下一步：</strong>
          {point.nextStep}
        </p>
      ) : null}
      {point.progress ? (
        <p>
          <strong>进展：</strong>
          {point.progress}
        </p>
      ) : null}
      {reference ? <p className="muted">{reference}</p> : null}
    </div>
  );
}
