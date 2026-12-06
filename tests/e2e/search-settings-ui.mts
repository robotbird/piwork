// Isolated UI contract: no real identity, database, provider or global settings mutation.
// Set PIWORK_SEARCH_SETTINGS_SCREENSHOT_DIR to keep pictures of the page at key steps.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import tailwindcss from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

const SECRET = "sk-ui-secret-not-for-the-dom";
const capabilities = {
  expandsBracketedQuery: false,
  hasPublishedDates: true,
  internalRetry: "none",
  maxExternalRequests: 1,
  maxQueryLength: 500,
  recency: "strict",
  timeoutMs: 12_000,
};

function channel(id: string, overrides: Record<string, unknown> = {}) {
  return {
    access: "ready",
    capabilities,
    credential: { ref: null, source: "dedicated", status: "missing" },
    diagnostic: {
      durationMs: null,
      errorCode: null,
      status: "untested",
      testedAt: null,
    },
    enabled: false,
    id,
    providers: [],
    publicConfig: {},
    reason: "channel_disabled",
    revision: 0,
    valid: false,
    ...overrides,
  };
}

/** Never saved: every channel at its defaults and the migration hint shown. */
const EMPTY_VIEW = {
  channels: [
    channel("deepseek"),
    channel("tavily"),
    channel("pi-web-access-mcp", {
      access: "incomplete",
      // Results of the plugin channel are text only: no publication dates.
      capabilities: { ...capabilities, hasPublishedDates: false },
      providers: ["brave", "deepseek", "exa", "tavily"],
    }),
  ],
  credentialRefs: [],
  policy: null,
  revision: 0,
  status: "disabled",
  updatedAt: null,
};

const SAVED_ROW = channel("deepseek", {
  credential: { ref: null, source: "dedicated", status: "configured" },
  enabled: true,
  reason: null,
  revision: 1,
  valid: true,
});

const READY_VIEW = {
  channels: [SAVED_ROW, EMPTY_VIEW.channels[1], EMPTY_VIEW.channels[2]],
  credentialRefs: [],
  policy: {
    enabled: true,
    fallbackChannelId: null,
    fallbackEnabled: false,
    primaryChannelId: "deepseek",
  },
  revision: 1,
  status: "ready",
  updatedAt: "2026-12-06T08:00:00.000Z",
};

/** Another administrator enabled the fallback while this page was open. */
const MOVED_ON_VIEW = {
  ...READY_VIEW,
  channels: [
    SAVED_ROW,
    channel("tavily", {
      credential: { ref: null, source: "dedicated", status: "configured" },
      enabled: true,
      reason: null,
      revision: 1,
      valid: true,
    }),
    READY_VIEW.channels[2],
  ],
  policy: {
    ...READY_VIEW.policy,
    fallbackChannelId: "tavily",
    fallbackEnabled: true,
  },
  revision: 2,
};

const dir = await mkdtemp(join(tmpdir(), "search-settings-ui-"));
const server = createServer(async (request, response) => {
  const file =
    request.url === "/preview.js"
      ? "preview.js"
      : request.url === "/preview.css"
        ? "preview.css"
        : "index.html";
  response.setHeader(
    "content-type",
    file.endsWith("js")
      ? "text/javascript"
      : file.endsWith("css")
        ? "text/css"
        : "text/html"
  );
  response.end(await readFile(join(dir, file)));
});
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let view: unknown = EMPTY_VIEW;
let loadFails = 1;
const patches: unknown[] = [];
let patchStatus = 503;
let testStatus = 200;
let testResult: unknown = {
  applied: true,
  channelRevision: 1,
  durationMs: 1200,
  errorCode: "provider_auth_rejected",
  provider: null,
  status: "failed",
};
let tests = 0;
/** Optional pictures for reviewing the layout; off unless a directory is given. */
const shots = process.env.PIWORK_SEARCH_SETTINGS_SCREENSHOT_DIR;
const shoot = async (target: Page, name: string) => {
  if (shots) {
    await target.screenshot({
      fullPage: true,
      path: join(shots, `search-settings-${name}.png`),
    });
  }
};
try {
  await build({
    bundle: true,
    define: {
      "process.env": "{}",
      "process.env.NEXT_PUBLIC_BASE_PATH": '""',
      "process.env.NODE_ENV": '"development"',
    },
    entryPoints: ["tests/support/search-settings-preview.tsx"],
    jsx: "automatic",
    outfile: join(dir, "preview.js"),
    platform: "browser",
  });
  const css = await postcss([tailwindcss()]).process(
    await readFile("app/globals.css", "utf8"),
    { from: "app/globals.css" }
  );
  await writeFile(join(dir, "preview.css"), css.css);
  await writeFile(
    join(dir, "index.html"),
    '<!doctype html><html lang="zh"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/preview.css"></head><body><div id="root"></div><script src="/preview.js"></script></body></html>'
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { height: 900, width: 1280 },
  });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  // Registered first, so the more specific diagnostic route wins.
  await page.route(
    "**/api/admin/search-settings/channels/*/test",
    async (route) => {
      tests += 1;
      assert.equal(route.request().method(), "POST");
      assert.deepEqual(route.request().postDataJSON(), {
        expectedRevision: 1,
      });
      if (testStatus === 200) {
        await route.fulfill({ json: testResult });
        return;
      }
      await route.fulfill({
        json: {
          error:
            testStatus === 409
              ? "search-settings:revision-conflict"
              : testStatus === 429
                ? "search-settings:rate-limited"
                : "search-settings:unavailable",
        },
        status: testStatus,
      });
    }
  );
  await page.route("**/api/admin/search-settings", async (route) => {
    if (route.request().method() === "PATCH") {
      patches.push(route.request().postDataJSON());
      if (patchStatus !== 200) {
        await route.fulfill({
          json:
            patchStatus === 409
              ? { error: "search-settings:revision-conflict" }
              : patchStatus === 400
                ? {
                    error: "search-settings:invalid-policy",
                    issues: [{ code: "primary_unavailable" }],
                  }
                : { error: "search-settings:unavailable" },
          status: patchStatus,
        });
        return;
      }
      await route.fulfill({ json: view });
      return;
    }
    if (loadFails > 0) {
      loadFails -= 1;
      await route.fulfill({
        json: { error: "search-settings:unavailable" },
        status: 503,
      });
      return;
    }
    await route.fulfill({ json: view });
  });

  const row = (id: string) => `#search-channel-${id}`;
  const save = page.locator("#search-save");
  const testButton = page.locator(`${row("deepseek")}-test`);
  /** Opens a channel's panel unless it is open already. */
  const expand = async (id: string) => {
    const toggle = page.locator(`${row(id)}-configure`);
    if ((await toggle.getAttribute("aria-expanded")) !== "true") {
      await toggle.click();
    }
    await expect(page.locator(`${row(id)}-panel`)).toBeVisible();
  };

  // Loading: a failed read is reported and can be retried.
  await page.goto(`http://127.0.0.1:${address.port}`);
  await expect(page.getByRole("alert")).toContainText("无法读取搜索设置");
  await page.getByRole("button", { exact: true, name: "重试" }).click();
  await expect(page.getByRole("heading", { name: "联网搜索" })).toBeVisible();
  await expect(page.getByText("已关闭", { exact: true })).toBeVisible();
  await expect(page.getByTestId("search-summary")).toHaveText(
    "尚未保存过配置。"
  );
  // Nothing is saved yet: the migration hint is shown and nothing can be tested.
  await expect(page.getByText(/pnpm search:migrate/)).toBeVisible();
  await expect(testButton).toBeDisabled();
  await expect(
    page.getByText("请先保存该通道的更改，再测试连接。")
  ).toHaveCount(3);
  await expect(save).toBeDisabled();

  // First configuration: switch, the channel and its switch, the primary
  // channel and a dedicated key.
  await page.getByRole("switch", { name: "搜索总开关" }).click();
  await page.getByRole("switch", { exact: true, name: "启用" }).first().click();
  await page.getByLabel("主通道", { exact: true }).selectOption("deepseek");
  await expand("deepseek");
  const key = page.locator(`${row("deepseek")}-key`);
  await expect(key).toHaveAttribute("type", "password");
  await expect(key).toHaveAttribute("placeholder", "输入该通道的 API Key");
  await key.fill(SECRET);
  await expect(page.getByText("有尚未保存的更改。")).toBeVisible();
  await expect(save).toBeEnabled();
  // The secret is what the admin typed; the page never shows it as text.
  assert.equal(await page.getByText(SECRET).count(), 0);

  // Saving fails first: the input is kept and nothing is claimed as saved.
  patchStatus = 503;
  await save.click();
  await expect(page.getByRole("alert")).toContainText("保存失败");
  await expect(key).toHaveValue(SECRET);
  assert.equal(patches.length, 1);

  // The second save succeeds and the page shows the view the server returned.
  patchStatus = 200;
  view = READY_VIEW;
  await save.click();
  await expect(page.getByText("已就绪", { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  await expect(key).toHaveValue("");
  await expect(key).toHaveAttribute("placeholder", "留空表示保留已保存的凭据");
  await expect(page.getByText(/pnpm search:migrate/)).toHaveCount(0);
  await expect(testButton).toBeEnabled();
  await expect(
    page.getByText("请先保存该通道的更改，再测试连接。")
  ).toHaveCount(0);
  await expect(page.getByTestId("search-summary")).toContainText(
    "主通道 DeepSeek"
  );
  // One request: the policy, every channel, the key only as a replacement.
  assert.equal(patches.length, 2);
  const [request] = patches;
  assert.deepEqual(request, {
    channels: [
      {
        credential: { action: "replace", apiKey: SECRET },
        credentialRef: null,
        credentialSource: "dedicated",
        enabled: true,
        id: "deepseek",
        publicConfig: {},
      },
      {
        credential: { action: "keep" },
        credentialRef: null,
        credentialSource: "dedicated",
        enabled: false,
        id: "tavily",
        publicConfig: {},
      },
      {
        credential: { action: "keep" },
        credentialRef: null,
        credentialSource: "dedicated",
        enabled: false,
        id: "pi-web-access-mcp",
        publicConfig: {},
      },
    ],
    expectedRevision: 0,
    settings: {
      enabled: true,
      fallbackChannelId: null,
      fallbackEnabled: false,
      primaryChannelId: "deepseek",
    },
  });

  await expand("deepseek");
  await shoot(page, "desktop-light");

  // The diagnostic: a failure is reported with its class, never a provider body.
  await testButton.click();
  await expect(page.getByRole("status")).toHaveText(
    "本次测试失败（供应商拒绝了凭据），耗时 1200 毫秒。"
  );
  assert.equal(tests, 1);
  testStatus = 409;
  await testButton.click();
  await expect(page.getByRole("status")).toHaveText(
    "该通道的配置已变更，请重新加载后再测试。"
  );
  testStatus = 429;
  await testButton.click();
  await expect(page.getByRole("status")).toHaveText(/测试过于频繁/);
  assert.equal(tests, 3);

  // A passing test that arrived after a change is not presented as current.
  testStatus = 200;
  testResult = {
    applied: false,
    channelRevision: 1,
    durationMs: 900,
    errorCode: null,
    provider: "deepseek",
    status: "passed",
  };
  await testButton.click();
  await expect(page.getByRole("status")).toContainText("本次结果未记录");

  // An unsaved change to a channel blocks its test until it is saved or dropped.
  await page.getByRole("switch", { exact: true, name: "启用" }).first().click();
  await expect(testButton).toBeDisabled();
  await expect(
    page.getByText("请先保存该通道的更改，再测试连接。")
  ).toHaveCount(1);
  await page.getByRole("button", { exact: true, name: "放弃更改" }).click();
  await expect(testButton).toBeEnabled();

  // Clearing a credential is a separate intent, never an empty key box.
  await expand("deepseek");
  await page.getByRole("button", { exact: true, name: "清除凭据" }).click();
  await expect(page.getByText("保存后将清除已保存的凭据。")).toBeVisible();
  await expect(key).toBeDisabled();
  await page.getByRole("button", { exact: true, name: "撤销清除" }).click();
  await expect(key).toBeEnabled();
  assert.equal(patches.length, 2, "clearing and undoing it saved nothing");

  // A policy that cannot serve is refused with its reason.
  await page.getByLabel("主通道", { exact: true }).selectOption("");
  patchStatus = 400;
  await save.click();
  const rejected = page.getByRole("alert");
  await expect(rejected).toContainText("保存被拒绝");
  await expect(rejected).toContainText(
    "总开关开启时，主通道必须已选择且当前有效。"
  );
  await page.getByRole("button", { exact: true, name: "放弃更改" }).click();

  // Revision conflict: the draft is kept until the administrator reloads.
  await page.getByRole("switch", { name: "启用备用通道" }).click();
  patchStatus = 409;
  await save.click();
  await expect(page.getByRole("alert")).toContainText("配置已被其他人修改");
  await expect(
    page.getByRole("switch", { name: "启用备用通道" })
  ).toHaveAttribute("aria-checked", "true");
  assert.equal(patches.length, 4);
  view = MOVED_ON_VIEW;
  await page.getByRole("button", { exact: true, name: "重新加载" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(save).toBeDisabled();
  await expect(page.getByLabel("备用通道", { exact: true })).toHaveValue(
    "tavily"
  );
  await expect(page.getByTestId("search-summary")).toContainText(
    "备用通道 Tavily"
  );

  // Every channel keeps its own panel; the plugin channel pins one provider.
  await expand("pi-web-access-mcp");
  await expect(page.getByText("结果不含发布日期。")).toBeVisible();
  await page.getByLabel("供应商", { exact: true }).selectOption("brave");
  await expect(page.getByLabel("插件包名")).toHaveAttribute(
    "placeholder",
    "pi-web-access"
  );
  await expect(save).toBeEnabled();
  await page.getByRole("button", { exact: true, name: "放弃更改" }).click();

  const fits = async (target: Page) =>
    target.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  assert.equal(await fits(page), true);
  await page.setViewportSize({ height: 844, width: 390 });
  await expand("deepseek");
  await expect(page.getByText("结果带发布日期。")).toBeVisible();
  assert.equal(await fits(page), true, "no horizontal overflow on mobile");
  await page.evaluate(() =>
    document.documentElement.classList.toggle("dark", true)
  );
  const heading = page.getByRole("heading", { name: "联网搜索" });
  await heading.scrollIntoViewIfNeeded();
  await expect(heading).toBeInViewport();
  assert.equal(await fits(page), true, "no horizontal overflow in dark theme");
  await shoot(page, "mobile-dark");
  assert.deepEqual(pageErrors, []);
  console.log(
    "Search settings UI: load/retry, first configuration, failed and saved requests, diagnostic outcomes, policy rejection, revision conflict, reload, mobile and dark theme passed."
  );
} finally {
  await browser?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(dir, { force: true, recursive: true });
}
