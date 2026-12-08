import { test, expect } from "@playwright/test";
import { rm } from "node:fs/promises";
import { launch, launchEnvironment, tempData, windowByKind } from "./helpers";

test("已结束按页码读取，每页 20 条，窄窗口可前后翻页", async ({}, info) => {
  const directory = await tempData();
  const application = await launch(launchEnvironment(directory));
  try {
    const page = await windowByKind(application, "main");
    await page.emulateMedia({ reducedMotion: "reduce" });
    const native = await application.browserWindow(page);
    await native.evaluate((window) => window.setContentSize(1120, 720));
    const board = page.locator(".task-board");
    const rows = board.locator(".task-row");
    const ended = board.getByRole("tab", { name: "已结束" });
    const pagination = board.getByRole("navigation", {
      name: "已结束列表分页",
    });
    const range = pagination.getByRole("status");
    const previous = pagination.getByRole("button", { name: "上一页" });
    const next = pagination.getByRole("button", { name: "下一页" });
    const number = (n: number) =>
      pagination.getByRole("button", { name: `第 ${n} 页`, exact: true });

    await ended.click();
    await expect(board.getByText(/这里暂时没有记录/)).toBeVisible();
    await expect(pagination).toHaveCount(0);
    await board.getByRole("tab", { name: "未结束" }).click();
    await page.evaluate(async () => {
      const samples = [
        ["归档用户访谈记录", "按主题补上结论摘要"],
        ["提交项目周报", "补齐本周里程碑与下周计划"],
        ["校对上线公告", "修正日期和功能说明"],
        ["备份本周项目文件", "源文件已按版本归档"],
        ["复核移动端导出样式", "修正了页脚的间距"],
        ["确认评审待办", "跟进会议记录中的安排"],
        ["核对采购清单", "合并重复条目，补齐规格"],
      ];
      for (let i = 1; i <= 161; i++) {
        const [title, note] = samples[(i - 1) % samples.length];
        const created = await window.pickup.createTask({
          commandId: crypto.randomUUID(),
          title: `${title} · ${i}`,
          note,
        });
        if (!created.ok) throw new Error(created.message);
        const reference = {
          commandId: crypto.randomUUID(),
          task: { taskId: created.value.taskId, expectedVersion: 1 },
        };
        const closed =
          i % 7 === 0
            ? await window.pickup.cancelTask(reference)
            : await window.pickup.completeTask(reference);
        if (!closed.ok) throw new Error(closed.message);
      }
    });

    await ended.click();
    await expect(range).toHaveText("第 1–20 条，共 161 条");
    await expect(rows).toHaveCount(20);
    await expect(previous).toBeDisabled();
    await expect(number(1)).toHaveAttribute("aria-current", "page");
    await expect(pagination.getByText("…")).toBeVisible();

    await next.focus();
    await page.keyboard.press("Enter");
    await expect(range).toHaveText("第 21–40 条，共 161 条");
    await expect(
      board.getByRole("heading", { name: "所有线程" }),
    ).toBeFocused();
    await number(3).click();
    await expect(range).toHaveText("第 41–60 条，共 161 条");
    await number(4).click();
    await expect(range).toHaveText("第 61–80 条，共 161 条");
    await expect(rows).toHaveCount(20);
    await expect(number(4)).toHaveAttribute("aria-current", "page");
    await pagination.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath("ended-pagination-desktop.png"),
    });

    await native.evaluate((window) => window.setContentSize(680, 720));
    await expect(number(4)).toBeHidden();
    await expect(pagination.locator(".pagination-indicator")).toHaveText(
      "第 4 页，共 9 页4 / 9",
    );
    await expect(next).toHaveCSS("min-width", "44px");
    await pagination.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: info.outputPath("ended-pagination-narrow.png"),
    });
    await previous.click();
    await expect(range).toHaveText("第 41–60 条，共 161 条");

    await native.evaluate((window) => window.setContentSize(1120, 720));
    await number(9).click();
    await expect(range).toHaveText("第 161–161 条，共 161 条");
    await expect(rows).toHaveCount(1);
    await expect(next).toBeDisabled();
    await page.evaluate(async () => {
      const page = await window.pickup.listTasks({
        statuses: ["done", "cancelled"],
        offset: 160,
        limit: 20,
      });
      if (!page.ok) throw new Error(page.message);
      const task = page.value.items[0];
      const reopened = await window.pickup.reopenTask({
        commandId: crypto.randomUUID(),
        task: { taskId: task.id, expectedVersion: task.version },
      });
      if (!reopened.ok) throw new Error(reopened.message);
    });
    await expect(range).toHaveText("第 141–160 条，共 160 条");
    await expect(number(8)).toHaveAttribute("aria-current", "page");
    await expect(rows).toHaveCount(20);
  } finally {
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
});
