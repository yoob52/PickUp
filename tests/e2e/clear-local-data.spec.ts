import { test, expect } from "@playwright/test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  captureTask,
  launch,
  launchEnvironment,
  tempData,
  windowByKind,
} from "./helpers";
import { DEFAULT_PREFERENCES } from "../../src/shared/contracts";

test("Settings confirms before clearing data and reloads a new local workspace", async ({}, info) => {
  const directory = await tempData();
  const screenshots = process.env.PICKUP_SCREENSHOT_DIR ?? info.outputDir;
  await mkdir(screenshots, { recursive: true });
  const application = await launch(launchEnvironment(directory));
  try {
    const main = await windowByKind(application, "main");
    await main.evaluate(() => window.pickup.showMain());
    const title = "整理本周的工作笔记";
    const capture = await captureTask(application, main, title);
    await expect(main.getByTitle(title, { exact: true })).toBeVisible();
    const settings = main.getByRole("dialog", { name: "让入口安静。" });
    const action = settings.getByRole("button", { name: "清空历史数据和配置" });
    const confirmation = main.getByRole("dialog", {
      name: "清空历史数据和配置",
    });
    await main.getByRole("button", { name: "打开设置" }).click();
    await settings.getByRole("button", { name: "切换开机启动" }).click();
    await expect(
      settings.getByRole("button", { name: "切换开机启动" }),
    ).toHaveAttribute("aria-pressed", "true");
    await settings.getByText("高级：旧版配对空间", { exact: true }).click();
    const address = settings.getByLabel("服务器地址");
    const token = settings.getByLabel("注册令牌");
    await address.fill("https://sync.example.test");
    await token.fill("unsaved-example-value");
    await action.scrollIntoViewIfNeeded();
    await main.screenshot({
      path: join(screenshots, "clear-data-settings.png"),
      animations: "disabled",
    });
    await action.click();
    await expect(
      confirmation.getByText(/同步服务器和其他设备上的数据不会被删除/),
    ).toBeVisible();
    await token.evaluate((input) => input.focus());
    await expect(
      confirmation.getByRole("button", { name: "取消" }),
    ).toBeFocused();
    await main.screenshot({
      path: join(screenshots, "clear-data-confirmation.png"),
      animations: "disabled",
    });
    await confirmation.getByRole("button", { name: "取消" }).click();
    await expect(settings).toBeVisible();
    await expect(action).toBeFocused();
    await expect(address).toHaveValue("https://sync.example.test");
    await expect(token).toHaveValue("unsaved-example-value");
    await expect(main.getByTitle(title, { exact: true })).toBeVisible();
    await action.click();
    await Promise.all([
      main.waitForEvent("load"),
      confirmation.getByRole("button", { name: "确认清空" }).click(),
    ]);
    await expect(
      main.getByRole("heading", { name: "现在准备做什么？" }),
    ).toBeVisible();
    await expect(main.getByText(title, { exact: true })).toHaveCount(0);
    expect(capture.isClosed()).toBe(true);
    expect(
      await main.evaluate(() => window.pickup.getPreferences()),
    ).toMatchObject({
      ok: true,
      value: { values: DEFAULT_PREFERENCES },
    });
    expect(
      await main.evaluate(() => window.pickup.getDesktopState()),
    ).toMatchObject({
      ok: true,
      value: { launchAtLogin: false, launchAtLoginApplied: true },
    });
    await main.screenshot({
      path: join(screenshots, "clear-data-empty-workspace.png"),
      animations: "disabled",
    });
  } finally {
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
});
