import type { AiReportStyle } from "./ai-contracts";
import type { NextUpRef, TaskSummary } from "./contracts";
import { TASK_STATUS_LABEL } from "./task";

const FIELD_MAX = 300;
const COMPLETED_MAX = 60;
const UNFINISHED_MAX = 40;

const STYLE_INSTRUCTIONS: Record<AiReportStyle, string> = {
  zhStandup: [
    "你是用户的工作助理。根据用户今天在 PickUp 中的任务记录，写一份明天早上站会用的简短汇报。",
    "使用中文，严格按以下格式输出，不加标题、开场白或总结：",
    "昨天",
    "· 已完成的事项",
    "",
    "今天",
    "· 计划要做的事项",
    "",
    "阻塞",
    "· 阻塞或需要协助的事项",
    "",
    "规则：站会在明天，所以今天完成的事写在「昨天」；「今天」优先写「下一次开工第一件事」，再写未完成事项的下一步；「阻塞」写等待中的事项及原因，没有则写「· 无」。",
    "每条一行、不超过 40 个字，合并相近事项，只使用记录中的信息，不编造进度、人名或数字。",
  ].join("\n"),
  zhBrief: [
    "你是用户的工作助理。根据用户今天在 PickUp 中的任务记录，写一段明天早上站会用的中文口头简报。",
    "3 到 5 句话，依次说明今天完成了什么、明天先做什么、有什么阻塞（没有就不提）。",
    "只使用记录中的信息，不编造进度、人名或数字，不加标题或客套话。",
  ].join("\n"),
  enStandup: [
    "You are the user's work assistant. Using the user's task records from PickUp today, write a short update for tomorrow morning's standup.",
    "Write in English and output exactly this format with no title, greeting or summary:",
    "Yesterday",
    "- completed items",
    "",
    "Today",
    "- planned items",
    "",
    "Blockers",
    "- blocked items",
    "",
    'The standup is tomorrow, so work completed today goes under "Yesterday". Under "Today", put the item marked as first thing next session first, then the next steps of unfinished items. Under "Blockers", list waiting items with their reasons, or "- None".',
    "One line per item, at most 15 words. Merge similar items and only use facts from the records; never invent progress, names or numbers.",
  ].join("\n"),
};

function clip(value: string): string {
  const flat = value.trim().replace(/\s+/g, " ");
  return flat.length > FIELD_MAX ? `${flat.slice(0, FIELD_MAX)}…` : flat;
}

function pushField(lines: string[], label: string, value: string) {
  const text = clip(value);
  if (text) lines.push(`   ${label}：${text}`);
}

export type StandupSource = {
  dayKey: string;
  completed: TaskSummary[];
  unfinished: TaskSummary[];
  nextUp: NextUpRef | null;
};

/** 只发送生成汇报所需的标题、备注、最近断点与等待原因；不含 Obsidian 笔记或任务 ID。 */
export function buildStandupPrompt(
  source: StandupSource,
  style: AiReportStyle,
): { system: string; user: string } {
  const lines: string[] = [`日期：${source.dayKey}`, ""];
  const completed = source.completed.slice(0, COMPLETED_MAX);
  const omitted = (total: number, shown: number) => {
    if (total > shown) lines.push(`（另有 ${total - shown} 项未列出）`);
  };
  lines.push(`今天已完成（${source.completed.length} 项）：`);
  if (completed.length === 0) lines.push("（无）");
  completed.forEach((task, index) => {
    lines.push(`${index + 1}. ${clip(task.title)}`);
    pushField(lines, "备注", task.note);
    pushField(lines, "最后进展", task.latestBreakpoint?.progress ?? "");
  });
  omitted(source.completed.length, completed.length);

  // 超出上限时优先保留下一件事与等待中的阻塞项。
  const rank = (task: TaskSummary) =>
    task.id === source.nextUp?.taskId ? 0 : task.status === "waiting" ? 1 : 2;
  const unfinished = [...source.unfinished]
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, UNFINISHED_MAX);
  lines.push("", `未完成（${source.unfinished.length} 项）：`);
  if (unfinished.length === 0) lines.push("（无）");
  unfinished.forEach((task, index) => {
    const marks = [TASK_STATUS_LABEL[task.status]];
    if (task.id === source.nextUp?.taskId) marks.push("下一次开工第一件事");
    if (task.priority !== null) marks.push(`P${task.priority}`);
    lines.push(`${index + 1}. [${marks.join(" · ")}] ${clip(task.title)}`);
    pushField(lines, "备注", task.note);
    pushField(lines, "最后进展", task.latestBreakpoint?.progress ?? "");
    pushField(lines, "下一步", task.latestBreakpoint?.nextStep ?? "");
    if (task.status === "waiting")
      pushField(lines, "等待原因", task.waitReason);
  });
  omitted(source.unfinished.length, unfinished.length);

  return { system: STYLE_INSTRUCTIONS[style], user: lines.join("\n") };
}
