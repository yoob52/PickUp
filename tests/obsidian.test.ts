import fs from "node:fs";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { createCommands } from "../src/worker/commands";
import { migrateSchema } from "../src/worker/migrate";
import {
  buildDailyRelativePath,
  createObsidianService,
  existingDailyStandup,
  mergeDailyMarkdownContent,
  parseMarkdownTodos,
  renderDailyMarkdownSection,
  resolveInsideVault,
} from "../src/worker/obsidian";
import { createQueries } from "../src/worker/queries";
import type { SqliteDatabase } from "../src/worker/sqlite";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function openTestDb(): {
  db: SqliteDatabase;
  close: () => void;
} {
  const dir = makeTempDir("pickup-obsidian-db-");
  const raw = new Database(path.join(dir, "test.sqlite"));
  raw.pragma("foreign_keys = ON");
  const db = raw as unknown as SqliteDatabase;
  migrateSchema(db);
  return { db, close: () => raw.close() };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Obsidian vault path safety & helpers", () => {
  it("keeps relative paths inside the Vault and rejects traversal or external symlinks", () => {
    const vault = makeTempDir("pickup-vault-");
    const outside = makeTempDir("pickup-outside-");
    const vaultReal = fs.realpathSync(vault);
    const outsideFile = path.join(outside, "secret.md");
    fs.writeFileSync(outsideFile, "- [ ] secret\n", "utf8");
    const escapedLink = path.join(vaultReal, "escape.md");
    fs.symlinkSync(outsideFile, escapedLink);

    expect(resolveInsideVault(vaultReal, "Daily/2026-11-28.md")).toBe(
      path.join(vaultReal, "Daily", "2026-11-28.md"),
    );
    expect(() => resolveInsideVault(vaultReal, "../outside.md")).toThrow(
      /超出 Obsidian Vault/,
    );
    expect(() => resolveInsideVault(vaultReal, "/etc/passwd")).toThrow(
      /相对路径/,
    );
    expect(() => resolveInsideVault(vaultReal, "escape.md")).toThrow(
      /符号链接超出 Vault/,
    );
  });

  it("builds safe daily note paths and rejects traversal formats", () => {
    expect(buildDailyRelativePath("Daily", "YYYY-MM-DD", "2026-11-28")).toBe(
      "Daily/2026-11-28.md",
    );
    expect(
      buildDailyRelativePath("Notes/Journal", "YYYY-MM-DD 日记", "2026-11-28"),
    ).toBe("Notes/Journal/2026-11-28 日记.md");
    expect(() =>
      buildDailyRelativePath("Daily", "../YYYY-MM-DD", "2026-11-28"),
    ).toThrow();
  });

  it("parses unchecked Markdown todos, skips fenced code blocks, parses due dates and filters by tag", () => {
    const md = [
      "# Inbox",
      "- [x] 已经完成的任务",
      "- [ ] 写完 Obsidian 集成设计 #work 📅 2026-11-29",
      "* [ ] 整理同步日志 due:: 2026-11-30",
      "```markdown",
      "- [ ] 代码块里的示例待办 #work",
      "```",
      "+ [ ] 准备下周演示 @due(2026-12-01) #work",
    ].join("\n");

    const all = parseMarkdownTodos(md, "Inbox.md", "MyVault", "", new Set());
    expect(all).toHaveLength(3);
    expect(all[0]).toMatchObject({
      title: "写完 Obsidian 集成设计 #work",
      dueDate: "2026-11-29",
      filePath: "Inbox.md",
      alreadyImported: false,
    });
    expect(all[1]).toMatchObject({
      title: "整理同步日志",
      dueDate: "2026-11-30",
    });
    expect(all[2]).toMatchObject({
      title: "准备下周演示 #work",
      dueDate: "2026-12-01",
    });

    const filtered = parseMarkdownTodos(
      md,
      "Inbox.md",
      "MyVault",
      "work",
      new Set([all[0].externalId]),
    );
    expect(filtered).toHaveLength(2);
    expect(filtered[0].alreadyImported).toBe(true);
    expect(filtered[1].alreadyImported).toBe(false);
  });

  it("preserves manual notes around PickUp daily markers on repeat export", () => {
    const section1 = renderDailyMarkdownSection({
      dayKey: "2026-11-28",
      completedTasks: [],
      unfinishedCount: 2,
      currentTaskTitle: "排查同步问题",
    });
    const manual = "# 2026-11-28\n\n## 我的随手记\n今天喝了拿铁。\n";
    const first = mergeDailyMarkdownContent(manual, "2026-11-28", section1);
    expect(first.updated).toBe(true);
    expect(first.content).toContain("今天喝了拿铁。");
    expect(first.content).toContain('data-pickup-daily="2026-11-28:start"');

    const withFooter = `${first.content}\n## 晚间复盘\n继续保持。\n`;
    const section2 = renderDailyMarkdownSection({
      dayKey: "2026-11-28",
      completedTasks: [],
      unfinishedCount: 0,
      currentTaskTitle: null,
    });
    const second = mergeDailyMarkdownContent(
      withFooter,
      "2026-11-28",
      section2,
    );
    expect(second.content).toContain("今天喝了拿铁。");
    expect(second.content).toContain("继续保持。");
    expect(second.content).toContain("今天还没有已完成的事项。");
    expect(second.content).toContain("未结束 0 项");
    expect(
      second.content.match(/data-pickup-daily="2026-11-28:start"/g),
    ).toHaveLength(1);
  });

  it("replaces a legacy block without touching surrounding content or its line endings", () => {
    const dayKey = "2026-11-28";
    const before = "# 手写标题\r\n\r\n";
    const after = "\r\n\r\n> 手写结语  \r\n";
    const legacy = [
      "<!-- pickup:daily:start:2026-11-28 -->",
      "## 旧版总结",
      "",
      "> 由 PickUp 自动同步",
      "<!-- pickup:daily:end:2026-11-28 -->",
    ].join("\r\n");
    const section = renderDailyMarkdownSection({
      dayKey,
      completedTasks: [],
      unfinishedCount: 0,
      currentTaskTitle: null,
    });
    const { content } = mergeDailyMarkdownContent(
      before + legacy + after,
      dayKey,
      section,
    );
    expect(content).toBe(before + section.replace(/\n/g, "\r\n") + after);
    expect(content).not.toContain("<!--");
  });

  it("refuses to replace a broken same-day block or cross another block's boundary", () => {
    const dayKey = "2026-11-28";
    const section = renderDailyMarkdownSection({
      dayKey,
      completedTasks: [],
      unfinishedCount: 0,
      currentTaskTitle: null,
    });
    const open = section.slice(0, section.lastIndexOf("\n"));
    const end = section.slice(section.lastIndexOf("\n") + 1);
    const manual = "## 手写复盘\n\n这行不得丢失。";
    const anotherDay = section.replaceAll(dayKey, "2026-11-29");
    for (const existing of [
      `${open}\n\n${manual}\n`,
      `${open}\n\n${manual}\n\n${section}\n`,
      `${open}\n\n${manual}\n\n${anotherDay}\n\n${end}\n`,
    ]) {
      expect(() =>
        mergeDailyMarkdownContent(existing, dayKey, section),
      ).toThrow(/总结边界不完整或重复.*原笔记未修改/);
    }
  });
});

describe("createObsidianService (SQLite + Vault filesystem)", () => {
  it("appends separate dates to a fixed note and refreshes one date with its full checkpoint history", async () => {
    const { db, close } = openTestDb();
    try {
      const vaultPath = makeTempDir("pickup-fixed-vault-");
      const commands = createCommands(db);
      const queries = createQueries(db);
      const service = createObsidianService(db, {
        createTask: (input) => commands.createTask(input).value,
        dailyReview: queries.dailyReview,
      });
      const dailyFixedPath = "Daily/每日总结.md";
      const dailyFileMode = "fixed";
      await expect(
        service.handle({
          input: {
            action: "saveConfig",
            vaultPath,
            dailyFileMode,
            dailyFixedPath: "../逃逸.md",
          },
        }),
      ).rejects.toThrow(/文件相对路径/);
      await expect(
        service.handle({
          input: {
            action: "saveConfig",
            vaultPath,
            dailyFileMode,
            dailyFixedPath,
          },
        }),
      ).resolves.toMatchObject({ config: { dailyFileMode, dailyFixedPath } });

      const {
        value: { taskId },
      } = commands.createTask({
        commandId: randomUUID(),
        title: "回顾商家迁移",
        note: "迁移项目备注\n保留第二行",
      });
      const taskRef = () => ({
        taskId,
        expectedVersion: queries
          .workspaceSnapshot()
          .unfinished.find((task) => task.id === taskId)!.version,
      });
      for (const progress of ["开始通知商家", "商家通知已完成"]) {
        commands.saveBreakpoint({
          commandId: randomUUID(),
          task: taskRef(),
          breakpoint: {
            progress,
            nextStep: "核对发送结果",
            referenceText:
              progress === "开始通知商家"
                ? "services:\n  worker:\n    image: pickup"
                : "批次 A\n批次 B",
          },
        });
      }
      commands.completeTask({ commandId: randomUUID(), task: taskRef() });

      const boundary = Date.now() + 60_000;
      const firstDay = { dayKey: "2026-11-28", startUtc: 0, endUtc: boundary };
      const nextDay = {
        dayKey: "2026-11-29",
        startUtc: boundary,
        endUtc: boundary + 86_400_000,
      };
      const notePath = path.join(vaultPath, dailyFixedPath);
      fs.mkdirSync(path.dirname(notePath));
      const manual = "# 工作记录\n\n此处为手写内容。  \n";
      fs.writeFileSync(notePath, manual, "utf8");
      await expect(
        service.handle({
          input: { action: "getDailyExportStatus" },
          dayRange: firstDay,
        }),
      ).resolves.toMatchObject({ targetPath: dailyFixedPath, record: null });
      const exportDay = (
        dayRange: typeof firstDay,
        includeBreakpoints: boolean,
      ) =>
        service.handle({
          input: { action: "exportDailyReview", includeBreakpoints },
          dayRange,
        });

      await exportDay(firstDay, false);
      expect(fs.readFileSync(notePath, "utf8")).not.toContain("断点历史");
      await exportDay(nextDay, true);
      const before = fs.readFileSync(notePath, "utf8");
      expect(before.startsWith(manual)).toBe(true);
      const secondSection = before.slice(
        before.indexOf('<div hidden data-pickup-daily="2026-11-29:start">'),
      );
      expect(secondSection).toContain("## 每日总结 · 2026-11-29");
      await exportDay(firstDay, true);
      const after = fs.readFileSync(notePath, "utf8");
      expect(after.startsWith(manual)).toBe(true);
      expect(after.endsWith(secondSection)).toBe(true);
      expect(after.match(/## 每日总结 · 2026-11-28/g)).toHaveLength(1);
      expect(after).toContain("#### 回顾商家迁移");
      expect(after).toContain("- **备注**：迁移项目备注  \n  保留第二行");
      expect(after).toContain("**断点历史**");
      expect(after).toMatch(
        /- \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}\n  - \*\*进展\*\*：商家通知已完成/,
      );
      expect(after.indexOf("商家通知已完成")).toBeLessThan(
        after.indexOf("开始通知商家"),
      );
      expect(after).toContain("**下一步**：核对发送结果");
      expect(after).toContain("**参考文本**：批次 A  \n    批次 B");
      expect(after).toContain(
        "  - **参考文本**：\n    ```\n    services:\n      worker:\n        image: pickup\n    ```",
      );
      await exportDay(firstDay, true);
      expect(fs.readFileSync(notePath, "utf8")).toBe(after);
    } finally {
      close();
    }
  });

  it("scans Vault, deduplicates imports, exports daily notes preserving manual content, and writes back", async () => {
    const { db, close } = openTestDb();
    try {
      const vault = makeTempDir("pickup-obsidian-vault-");
      fs.mkdirSync(path.join(vault, ".obsidian"), { recursive: true });
      fs.mkdirSync(path.join(vault, "Projects"), { recursive: true });
      fs.writeFileSync(
        path.join(vault, ".obsidian", "ignored.md"),
        "- [ ] 内部配置不应被扫描\n",
        "utf8",
      );
      const todoFile = path.join(vault, "Projects", "pickup.md");
      fs.writeFileSync(
        todoFile,
        "# PickUp\r\n- [ ] 完成 Obsidian 集成 #pickup 📅 2026-11-29\r\n- [ ] 另一件待办\r\n",
        "utf8",
      );

      const commands = createCommands(db);
      const queries = createQueries(db);
      const service = createObsidianService(db, {
        createTask: (input) => commands.createTask(input).value,
        dailyReview: queries.dailyReview,
      });

      const initial = await service.handle({ input: { action: "getConfig" } });
      expect(initial.action).toBe("getConfig");
      if (initial.action === "getConfig") {
        expect(initial.config.enabled).toBe(false);
        expect(initial.config.configured).toBe(false);
        expect(initial.config.dailyFileMode).toBe("perDate");
      }

      const tested = await service.handle({
        input: { action: "testVault", vaultPath: vault },
      });
      expect(tested).toMatchObject({
        action: "testVault",
        vaultName: path.basename(fs.realpathSync(vault)),
        markdownCount: 1,
      });

      const saved = await service.handle({
        input: {
          action: "saveConfig",
          enabled: true,
          vaultPath: vault,
          dailyFolder: "Daily",
          dailyFilenameFormat: "YYYY-MM-DD",
          todoSourcePath: "Projects",
          todoTag: "#pickup",
          autoWriteback: false,
        },
      });
      expect(saved.action).toBe("saveConfig");
      if (saved.action === "saveConfig") {
        expect(saved.config.enabled).toBe(true);
        expect(saved.config.configured).toBe(true);
      }

      const outboxAfterConfig = db
        .prepare("SELECT COUNT(*) AS count FROM sync_outbox")
        .get() as { count: number };
      expect(outboxAfterConfig.count).toBe(0);

      const fetched = await service.handle({
        input: { action: "fetchImportItems" },
      });
      expect(fetched.action).toBe("fetchImportItems");
      if (fetched.action !== "fetchImportItems") return;
      expect(fetched.items).toHaveLength(1);
      expect(fetched.items[0].title).toBe("完成 Obsidian 集成 #pickup");

      const firstImport = await service.handle({
        input: {
          action: "importItems",
          items: [
            {
              externalId: fetched.items[0].externalId,
              title: fetched.items[0].title,
              filePath: fetched.items[0].filePath,
              sourceTitle: fetched.items[0].sourceTitle,
              externalUrl: fetched.items[0].externalUrl,
              dueDate: fetched.items[0].dueDate,
            },
          ],
        },
      });
      expect(firstImport).toMatchObject({
        action: "importItems",
        importedCount: 1,
        skippedCount: 0,
      });

      const duplicateImport = await service.handle({
        input: {
          action: "importItems",
          items: [
            {
              externalId: fetched.items[0].externalId,
              title: fetched.items[0].title,
              filePath: fetched.items[0].filePath,
              sourceTitle: fetched.items[0].sourceTitle,
              externalUrl: fetched.items[0].externalUrl,
              dueDate: fetched.items[0].dueDate,
            },
          ],
        },
      });
      expect(duplicateImport).toMatchObject({
        action: "importItems",
        importedCount: 0,
        skippedCount: 1,
      });

      const snapshot = queries.workspaceSnapshot();
      expect(snapshot.unfinished).toHaveLength(1);
      expect(snapshot.unfinished[0].externalLink).toMatchObject({
        provider: "obsidian",
        externalType: "markdown_todo",
        dueDate: "2026-11-29",
      });

      const taskId = snapshot.unfinished[0].id;
      const wbOff = await service.handle({
        input: { action: "writeBackTask", taskId },
      });
      expect(wbOff).toMatchObject({
        action: "writeBackTask",
        synced: false,
      });

      await service.handle({
        input: { action: "saveConfig", autoWriteback: true },
      });
      const wbOn = await service.handle({
        input: { action: "writeBackTask", taskId },
      });
      expect(wbOn).toEqual({ action: "writeBackTask", synced: true });
      const updatedTodoFile = fs.readFileSync(todoFile, "utf8");
      expect(updatedTodoFile).toContain(
        "- [x] 完成 Obsidian 集成 #pickup 📅 2026-11-29\r\n",
      );
      expect(updatedTodoFile).toContain("- [ ] 另一件待办\r\n");

      // Pre-populate a manual daily note and export PickUp summary into it
      const dailyPath = path.join(vault, "Daily", "2026-11-28.md");
      fs.mkdirSync(path.dirname(dailyPath), { recursive: true });
      fs.writeFileSync(
        dailyPath,
        "# 2026-11-28\n\n手写内容必须保留。\n",
        "utf8",
      );

      const dayRange = {
        dayKey: "2026-11-28",
        startUtc: 0,
        endUtc: Date.now() + 60_000,
      };
      const [exp1, exp2] = await Promise.all([
        service.handle({
          input: { action: "exportDailyReview", includeBreakpoints: true },
          dayRange,
        }),
        service.handle({
          input: { action: "exportDailyReview", includeBreakpoints: true },
          dayRange,
        }),
      ]);
      expect(exp1.action).toBe("exportDailyReview");
      expect(exp2.action).toBe("exportDailyReview");

      const dailyContent = fs.readFileSync(dailyPath, "utf8");
      expect(dailyContent).toContain("手写内容必须保留。");
      expect(dailyContent).toContain('data-pickup-daily="2026-11-28:start"');
      expect(
        dailyContent.match(/data-pickup-daily="2026-11-28:start"/g),
      ).toHaveLength(1);
    } finally {
      close();
    }
  });

  it("handles symlink daily dirs, file permissions, vault switching, duplicate titles, nested fences, and invalid formats", async () => {
    // 1. Nested 4-backtick fence containing 3-backtick inner lines & duplicate titles with different due dates
    const md = [
      "````markdown",
      "```",
      "- [ ] 嵌套代码块里的示例任务",
      "```",
      "````",
      "- [ ] 重复标题 📅 2026-11-29",
      "- [ ] 重复标题 📅 2026-11-30",
      "- [ ] 完全相同",
      "- [ ] 完全相同",
    ].join("\n");
    const parsed = parseMarkdownTodos(
      md,
      "notes.md",
      "V",
      "",
      new Set(),
      "vaultA",
    );
    expect(parsed).toHaveLength(4);
    expect(new Set(parsed.map((p) => p.externalId)).size).toBe(4);

    // 2. Symlink daily dir must not create subdirectories outside Vault & 0600 permissions preserved
    const { db, close } = openTestDb();
    try {
      const vaultA = makeTempDir("pickup-vault-a-");
      const vaultB = makeTempDir("pickup-vault-b-");
      const outside = makeTempDir("pickup-outside-daily-");
      fs.symlinkSync(outside, path.join(vaultA, "DailyLink"));
      const noteA = path.join(vaultA, "same.md");
      const noteB = path.join(vaultB, "same.md");
      fs.writeFileSync(noteA, "- [ ] 跨库防误改\n", {
        encoding: "utf8",
        mode: 0o600,
      });
      fs.writeFileSync(noteB, "- [ ] 跨库防误改\n", "utf8");

      const commands = createCommands(db);
      const queries = createQueries(db);
      const service = createObsidianService(db, {
        createTask: (input) => commands.createTask(input).value,
        dailyReview: queries.dailyReview,
      });

      // Invalid filename format rejected at saveConfig time
      await expect(
        service.handle({
          input: {
            action: "saveConfig",
            vaultPath: vaultA,
            dailyFilenameFormat: "YYYY/MM/YYYY-MM-DD",
          },
        }),
      ).rejects.toThrow(/路径分隔符/);

      // Symlinked daily folder must not create directories outside vault
      await service.handle({
        input: {
          action: "saveConfig",
          enabled: true,
          vaultPath: vaultA,
          dailyFolder: "DailyLink/nested-should-not-exist",
          dailyFilenameFormat: "YYYY-MM-DD",
          autoWriteback: true,
        },
      });
      await expect(
        service.handle({
          input: { action: "exportDailyReview", includeBreakpoints: false },
          dayRange: {
            dayKey: "2026-11-28",
            startUtc: 0,
            endUtc: Date.now() + 60_000,
          },
        }),
      ).rejects.toThrow(/符号链接/);
      expect(fs.existsSync(path.join(outside, "nested-should-not-exist"))).toBe(
        false,
      );

      // Import from vaultA, verify 0600 preserved on write-back, and switching to vaultB skips cross-vault write-back
      await service.handle({
        input: {
          action: "saveConfig",
          dailyFolder: "Daily",
        },
      });
      const fetched = await service.handle({
        input: { action: "fetchImportItems" },
      });
      expect(fetched.action).toBe("fetchImportItems");
      if (fetched.action !== "fetchImportItems") return;
      const imp = await service.handle({
        input: {
          action: "importItems",
          items: [
            {
              externalId: fetched.items[0].externalId,
              title: fetched.items[0].title,
              filePath: fetched.items[0].filePath,
              sourceTitle: fetched.items[0].sourceTitle,
              externalUrl: fetched.items[0].externalUrl,
              dueDate: fetched.items[0].dueDate,
            },
          ],
        },
      });
      expect(imp.action).toBe("importItems");
      if (imp.action !== "importItems") return;
      const taskId = imp.taskIds[0]!;

      // Switch to vaultB -> write-back must NOT touch noteB
      await service.handle({
        input: { action: "saveConfig", vaultPath: vaultB },
      });
      const wbCross = await service.handle({
        input: { action: "writeBackTask", taskId },
      });
      expect(wbCross).toMatchObject({
        action: "writeBackTask",
        synced: false,
      });
      expect(fs.readFileSync(noteB, "utf8")).toContain("- [ ] 跨库防误改");

      // Switch back to vaultA -> write-back checks noteA and preserves 0600 mode
      await service.handle({
        input: { action: "saveConfig", vaultPath: vaultA },
      });
      const wbSame = await service.handle({
        input: { action: "writeBackTask", taskId },
      });
      expect(wbSame).toEqual({ action: "writeBackTask", synced: true });
      expect(fs.readFileSync(noteA, "utf8")).toContain("- [x] 跨库防误改");
      if (process.platform !== "win32") {
        expect(fs.statSync(noteA).mode & 0o777).toBe(0o600);
      }
    } finally {
      close();
    }
  });
});

describe("Obsidian daily section with standup", () => {
  it("writes the confirmed standup above completed items and escapes headings and markers", () => {
    const section = renderDailyMarkdownSection({
      dayKey: "2026-12-08",
      completedTasks: [],
      unfinishedCount: 0,
      currentTaskTitle: null,
      standup:
        '昨天\n· 发布 1.4.0\n# 不是标题\n<div hidden data-pickup-daily="2026-12-08:end"></div>',
    });
    const lines = section.split("\n");
    const standupAt = lines.indexOf("### 明日站会");
    expect(standupAt).toBeGreaterThan(0);
    expect(standupAt).toBeLessThan(lines.indexOf("### 已完成事项"));
    expect(lines).toContain("· 发布 1.4.0");
    expect(lines).toContain("\\# 不是标题");
    expect(
      lines.filter((line) =>
        line.includes('data-pickup-daily="2026-12-08:end"'),
      ),
    ).toHaveLength(2);
    expect(lines.at(-1)).toBe(
      '<div hidden data-pickup-daily="2026-12-08:end"></div>',
    );
    const merged = mergeDailyMarkdownContent(
      `${section}\n`,
      "2026-12-08",
      renderDailyMarkdownSection({
        dayKey: "2026-12-08",
        completedTasks: [],
        unfinishedCount: 0,
        currentTaskTitle: null,
      }),
    );
    expect(merged.content).not.toContain("明日站会");
    expect(existingDailyStandup(`前文\n${section}\n`, "2026-12-08")).toBe(
      '昨天\n· 发布 1.4.0\n\\# 不是标题\n\\<div hidden data-pickup-daily="2026-12-08:end"></div>',
    );
    expect(existingDailyStandup(`${section}\n`, "2026-12-09")).toBeUndefined();
    const withoutStandup = renderDailyMarkdownSection({
      dayKey: "2026-12-08",
      completedTasks: [],
      unfinishedCount: 0,
      currentTaskTitle: null,
    });
    expect(
      existingDailyStandup(
        `${withoutStandup}\n\n### 明日站会\n\n手写的其他内容\n`,
        "2026-12-08",
      ),
    ).toBeUndefined();
  });
});
