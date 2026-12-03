import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Calendar, ChevronLeft, ChevronRight, X } from "lucide-react";

type Props = {
  value: number | null;
  onChange: (next: number | null) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
};

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"] as const;
const QUICK_TIMES = [
  "10:00",
  "12:00",
  "14:00",
  "16:00",
  "18:00",
  "20:00",
  "22:00",
  "23:30",
] as const;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatTriggerValue(ts: number): string {
  const d = new Date(ts);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const datePart = sameYear
    ? `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
    : `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return `${datePart} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function DateTimePicker({
  value,
  onChange,
  placeholder = "自定义日期与时间",
  disabled = false,
  ariaLabel = "选择预计截止时间",
}: Props) {
  const [open, setOpen] = useState(false);
  const [placeAbove, setPlaceAbove] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();

  const initialDate = useMemo(() => {
    if (value !== null) return new Date(value);
    const d = new Date(Date.now() + 2 * 60 * 60 * 1000);
    d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
    return d;
  }, [value]);

  const [viewYear, setViewYear] = useState(() => initialDate.getFullYear());
  const [viewMonth, setViewMonth] = useState(() => initialDate.getMonth());
  const [draftDate, setDraftDate] = useState<Date>(() =>
    startOfDay(initialDate),
  );
  const [hour, setHour] = useState(() => initialDate.getHours());
  const [minute, setMinute] = useState(() => initialDate.getMinutes());

  function openPopover() {
    if (disabled) return;
    const base =
      value !== null
        ? new Date(value)
        : (() => {
            const d = new Date(Date.now() + 2 * 60 * 60 * 1000);
            d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
            return d;
          })();
    setViewYear(base.getFullYear());
    setViewMonth(base.getMonth());
    setDraftDate(startOfDay(base));
    setHour(base.getHours());
    setMinute(base.getMinutes());
    if (rootRef.current) {
      const rect = rootRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      setPlaceAbove(spaceBelow < 320 && rect.top > 280);
    }
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const calendarDays = useMemo(() => {
    const firstOfMonth = new Date(viewYear, viewMonth, 1);
    const firstWeekday = (firstOfMonth.getDay() + 6) % 7; // Mon=0..Sun=6
    const start = new Date(viewYear, viewMonth, 1 - firstWeekday);
    const cells: { date: Date; inMonth: boolean }[] = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(
        start.getFullYear(),
        start.getMonth(),
        start.getDate() + i,
      );
      cells.push({ date: d, inMonth: d.getMonth() === viewMonth });
    }
    return cells;
  }, [viewYear, viewMonth]);

  const today = useMemo(() => startOfDay(new Date()), []);

  function shiftMonth(delta: number) {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  }

  function stepHour(delta: number) {
    const next = new Date(
      draftDate.getFullYear(),
      draftDate.getMonth(),
      draftDate.getDate(),
      hour + delta,
      minute,
      0,
      0,
    );
    const nextDay = startOfDay(next);
    setDraftDate(nextDay);
    setViewYear(nextDay.getFullYear());
    setViewMonth(nextDay.getMonth());
    setHour(next.getHours());
    setMinute(next.getMinutes());
  }

  function stepMinute(delta: number) {
    const next = new Date(
      draftDate.getFullYear(),
      draftDate.getMonth(),
      draftDate.getDate(),
      hour,
      minute + delta,
      0,
      0,
    );
    const nextDay = startOfDay(next);
    setDraftDate(nextDay);
    setViewYear(nextDay.getFullYear());
    setViewMonth(nextDay.getMonth());
    setHour(next.getHours());
    setMinute(next.getMinutes());
  }

  function commit(d: Date, h: number, m: number) {
    const ts = new Date(
      d.getFullYear(),
      d.getMonth(),
      d.getDate(),
      h,
      m,
      0,
      0,
    ).getTime();
    onChange(ts);
    setOpen(false);
  }

  const activeTimeKey = `${pad2(hour)}:${pad2(minute)}`;

  return (
    <div className="dtp-root" ref={rootRef}>
      <div className={`dtp-trigger-wrap${open ? " is-open" : ""}`}>
        <button
          type="button"
          className={`dtp-trigger${value === null ? " is-placeholder" : ""}`}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-controls={open ? popoverId : undefined}
          onClick={() => (open ? setOpen(false) : openPopover())}
        >
          <Calendar size={14} className="dtp-trigger-icon" aria-hidden="true" />
          <span className="dtp-trigger-text">
            {value !== null ? formatTriggerValue(value) : placeholder}
          </span>
        </button>
        {value !== null && !disabled ? (
          <button
            type="button"
            className="dtp-clear"
            aria-label="清除预计截止时间"
            onClick={(e) => {
              e.stopPropagation();
              onChange(null);
              setOpen(false);
            }}
          >
            <X size={13} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {open ? (
        <div
          id={popoverId}
          className={`dtp-popover${placeAbove ? " is-above" : ""}`}
          role="dialog"
          aria-label="选择日期与时间"
        >
          <div className="dtp-body">
            <div className="dtp-cal-pane">
              <div className="dtp-cal-head">
                <button
                  type="button"
                  className="dtp-nav-btn"
                  aria-label="上个月"
                  onClick={() => shiftMonth(-1)}
                >
                  <ChevronLeft size={14} />
                </button>
                <div className="dtp-month-label">
                  {viewYear} 年 {viewMonth + 1} 月
                </div>
                <button
                  type="button"
                  className="dtp-nav-btn"
                  aria-label="下个月"
                  onClick={() => shiftMonth(1)}
                >
                  <ChevronRight size={14} />
                </button>
              </div>

              <div className="dtp-weekdays" aria-hidden="true">
                {WEEKDAYS.map((w) => (
                  <span key={w}>{w}</span>
                ))}
              </div>

              <div className="dtp-days">
                {calendarDays.map(({ date, inMonth }) => {
                  const isSelected = sameDay(date, draftDate);
                  const isToday = sameDay(date, today);
                  return (
                    <button
                      key={`${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`}
                      type="button"
                      className={`dtp-day${inMonth ? "" : " is-muted"}${isToday ? " is-today" : ""}${isSelected ? " is-selected" : ""}`}
                      onClick={() => {
                        setDraftDate(startOfDay(date));
                        if (!inMonth) {
                          setViewYear(date.getFullYear());
                          setViewMonth(date.getMonth());
                        }
                      }}
                    >
                      {date.getDate()}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="dtp-time-section">
              <div className="dtp-time-head">
                <span className="dtp-time-title">时间</span>
                <div className="dtp-steppers">
                  <div className="dtp-stepper" aria-label="小时">
                    <button
                      type="button"
                      aria-label="减少一小时"
                      onClick={() => stepHour(-1)}
                    >
                      −
                    </button>
                    <span>{pad2(hour)}</span>
                    <button
                      type="button"
                      aria-label="增加一小时"
                      onClick={() => stepHour(1)}
                    >
                      +
                    </button>
                  </div>
                  <span className="dtp-colon">:</span>
                  <div className="dtp-stepper" aria-label="分钟">
                    <button
                      type="button"
                      aria-label="减少 15 分钟"
                      onClick={() => stepMinute(-15)}
                    >
                      −
                    </button>
                    <span>{pad2(minute)}</span>
                    <button
                      type="button"
                      aria-label="增加 15 分钟"
                      onClick={() => stepMinute(15)}
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>
              <div className="dtp-quick-times">
                {QUICK_TIMES.map((slot) => {
                  const [hStr, mStr] = slot.split(":");
                  const isSelected = activeTimeKey === slot;
                  return (
                    <button
                      key={slot}
                      type="button"
                      className={`dtp-time-slot${isSelected ? " is-selected" : ""}`}
                      onClick={() => {
                        setHour(Number(hStr));
                        setMinute(Number(mStr));
                      }}
                    >
                      {slot}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="dtp-footer">
            <button
              type="button"
              className="dtp-link-btn"
              onClick={() => {
                const now = startOfDay(new Date());
                setDraftDate(now);
                setViewYear(now.getFullYear());
                setViewMonth(now.getMonth());
              }}
            >
              今天
            </button>
            <div className="dtp-footer-right">
              <button
                type="button"
                className="dtp-link-btn"
                onClick={() => {
                  onChange(null);
                  setOpen(false);
                }}
              >
                清除
              </button>
              <button
                type="button"
                className="dtp-confirm-btn"
                onClick={() => commit(draftDate, hour, minute)}
              >
                确定
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
