import { useEffect, useState } from "react";
import { AlertTriangle, Clock3 } from "lucide-react";
import {
  TASK_PRIORITY_LABEL,
  TASK_PRIORITY_NAME,
  getEtaUrgency,
  type EtaUrgency,
  type TaskPriority,
} from "../../../shared/task";

export type EtaPresetId = "2h" | "eod" | "tomorrow" | "friday";

export const ETA_PRESETS: readonly { id: EtaPresetId; label: string }[] = [
  { id: "2h", label: "2 小时内" },
  { id: "eod", label: "今天下班" },
  { id: "tomorrow", label: "明天上午" },
  { id: "friday", label: "本周五" },
];

export function computeEtaPreset(
  preset: EtaPresetId,
  now = Date.now(),
): number {
  const base = new Date(now);
  base.setSeconds(0, 0);
  if (preset === "2h") {
    return base.getTime() + 2 * 60 * 60 * 1000;
  }
  if (preset === "eod") {
    const target = new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate(),
      18,
      0,
      0,
      0,
    );
    if (target.getTime() <= now + 15 * 60 * 1000) {
      return base.getTime() + 2 * 60 * 60 * 1000;
    }
    return target.getTime();
  }
  if (preset === "tomorrow") {
    return new Date(
      base.getFullYear(),
      base.getMonth(),
      base.getDate() + 1,
      10,
      0,
      0,
      0,
    ).getTime();
  }
  // This Friday 18:00 (if already past Friday 18:00, next Friday 18:00)
  const day = base.getDay(); // 0=Sun..6=Sat
  const daysUntilFri = (5 - day + 7) % 7;
  const target = new Date(
    base.getFullYear(),
    base.getMonth(),
    base.getDate() + daysUntilFri,
    18,
    0,
    0,
    0,
  );
  if (target.getTime() <= now) {
    target.setDate(target.getDate() + 7);
  }
  return target.getTime();
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatDurationCompact(ms: number): string {
  const totalMins = Math.max(1, Math.round(ms / 60_000));
  if (totalMins < 60) return `${totalMins} 分钟`;
  const hours = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours} 小时`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days} 天 ${remHours}h` : `${days} 天`;
}

export function formatEtaLabel(
  etaAt: number,
  now: number,
): { text: string; urgency: EtaUrgency; title: string } {
  const urgency = getEtaUrgency(etaAt, now) ?? "later";
  const d = new Date(etaAt);
  const full = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

  if (urgency === "overdue") {
    return {
      text: `已逾期 ${formatDurationCompact(now - etaAt)}`,
      urgency,
      title: `预计截止 ${full}`,
    };
  }
  if (urgency === "imminent") {
    return {
      text: `剩 ${formatDurationCompact(etaAt - now)}`,
      urgency,
      title: `预计截止 ${full}`,
    };
  }
  if (urgency === "today") {
    return { text: `今天 ${hm}`, urgency, title: `预计截止 ${full}` };
  }
  const nowDate = new Date(now);
  const tomorrow = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() + 1,
  );
  if (
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate()
  ) {
    return { text: `明天 ${hm}`, urgency, title: `预计截止 ${full}` };
  }
  return {
    text: `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${hm}`,
    urgency,
    title: `预计截止 ${full}`,
  };
}

export function useNowTick(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function PriorityBadge({
  priority,
  showName = false,
}: {
  priority: TaskPriority | null;
  showName?: boolean;
}) {
  if (priority === null) return null;
  const label = TASK_PRIORITY_LABEL[priority];
  return (
    <span
      className={`prio-badge is-p${priority}`}
      title={`优先级 ${label} · ${TASK_PRIORITY_NAME[priority]}`}
    >
      {showName ? `${label} · ${TASK_PRIORITY_NAME[priority]}` : label}
    </span>
  );
}

export function EtaBadge({
  etaAt,
  now,
  onDark = false,
}: {
  etaAt: number | null;
  now: number;
  onDark?: boolean;
}) {
  if (etaAt === null) return null;
  const { text, urgency, title } = formatEtaLabel(etaAt, now);
  return (
    <span
      className={`eta-badge is-${urgency}${onDark ? " is-on-dark" : ""}`}
      title={title}
    >
      {urgency === "overdue" ? (
        <AlertTriangle size={11} aria-hidden="true" />
      ) : (
        <Clock3 size={11} aria-hidden="true" />
      )}
      <span>{text}</span>
    </span>
  );
}
