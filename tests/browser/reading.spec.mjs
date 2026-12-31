import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";

const runtimeErrors = new WeakMap();

async function openMoreMenu(page) {
  const more = page.locator("#btn-more");
  if ((await more.getAttribute("aria-expanded")) !== "true") await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#btn-checklist")).toBeVisible();
  await expect(page.locator("#btn-calendar")).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  const errors = [];
  runtimeErrors.set(page, errors);
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });

  await mockExternalRequests(page);
});

async function mockExternalRequests(page) {
  await page.route(/^https:\/\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const bibleRequest = /^\/get-(?:text|chapter)\/([^/]+)\/(\d+)\/(\d+)\/(?:(\d+(?:-\d+)?)\/?)?$/.exec(
      url.pathname
    );
    if (url.hostname === "bolls.life" && bibleRequest) {
      const [, translation, bookId, chapter] = bibleRequest;
      if (translation === "WEB" && bookId === "41" && chapter === "1") {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      const verses = Array.from({ length: 120 }, (_, index) => ({
        verse: index + 1,
        text: `<b>${translation}</b> book ${bookId} chapter ${chapter} verse ${index + 1}`,
      }));
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(verses),
      });
      return;
    }

    const resourceType = request.resourceType();
    const contentType = resourceType === "stylesheet"
      ? "text/css"
      : resourceType === "document"
        ? "text/html"
        : "application/javascript";
    await route.fulfill({ status: 200, contentType, body: "" });
  });
}

test.afterEach(async ({ page }) => {
  await page.waitForTimeout(100);
  expect(runtimeErrors.get(page), "unexpected browser runtime errors").toEqual([]);
});

test("boots, navigates, and keeps the newest translation", async ({ page }) => {
  await page.goto("./", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#site-version")).not.toHaveText("—");
  await expect(page.locator("#fatal")).toBeHidden();
  await expect(page.locator("main .hero")).toHaveCount(0);
  await expect(page.locator(".top-nav a[href='#about']")).toBeVisible();
  await expect(page.locator(".top-nav a[href*='http']")).toHaveCount(0);
  await expect(page.locator("#date-pick")).toBeVisible();
  await expect(page.locator("#translation")).toBeVisible();

  const datePicker = page.locator("#date-pick");
  const slowWebRequest = page.waitForRequest((request) =>
    /\/get-(?:text|chapter)\/WEB\/41\/1\//.test(request.url())
  );
  await datePicker.fill("2026-06-16");
  await datePicker.dispatchEvent("change");

  await expect(page.locator("#reading-panel")).toBeVisible();
  await openMoreMenu(page);
  await expect(page.locator("#btn-copy")).toBeVisible();
  await expect(page.locator("#btn-share")).toBeVisible();
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  await expect(page.locator("#passage-tr-label")).toHaveText("WEB");
  await expect(page.locator("#passage-body")).toContainText("WEB book 40 chapter 1 verse 1");
  await expect(page.locator("#passage-body .verse")).toHaveCount(17);
  await expect(page.locator("#passage-body .vnum").first()).toBeVisible();
  await expect(page).toHaveURL(/d=2026-06-16/);

  await slowWebRequest;
  await page.locator("#btn-next").click();
  await expect(datePicker).toHaveValue("2026-06-17");
  await expect(page.locator("#passage-ref")).toHaveText("Mark 1:1-8");
  await expect(page).toHaveURL(/d=2026-06-17/);

  await page.locator("#translation").selectOption("ESV");
  await expect(page.locator("#passage-tr-label")).toHaveText("ESV");
  await expect(page.locator("#passage-body")).toContainText("ESV book 41 chapter 1 verse 1");
  await expect(page).toHaveURL(/tr=ESV/);

  await page.waitForTimeout(600);
  await expect(page.locator("#passage-tr-label")).toHaveText("ESV");
  await expect(page.locator("#passage-body")).toContainText("ESV book 41 chapter 1 verse 1");
  await expect(page.locator("#passage-status")).toBeHidden();

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("christoday.v1")));
  expect(saved.translation).toBe("ESV");
  expect(saved.days["2026-06-17"].translation).toBe("ESV");
});

test("keeps the last good passage painted while the next fetch runs", async ({ page }) => {
  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  await expect(page.locator("#passage-body")).toContainText("WEB book 40 chapter 1 verse 1");
  const priorHtml = await page.locator("#passage-body").innerHTML();
  expect(priorHtml.trim().length).toBeGreaterThan(0);

  await page.route(/^https:\/\/bolls\.life\/get-(?:text|chapter)\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const bibleRequest = /^\/get-(?:text|chapter)\/([^/]+)\/(\d+)\/(\d+)\/(?:(\d+(?:-\d+)?)\/?)?$/.exec(
      url.pathname
    );
    if (!bibleRequest) {
      await route.continue();
      return;
    }
    const [, translation, bookId, chapter] = bibleRequest;
    await new Promise((resolve) => setTimeout(resolve, 800));
    const verses = Array.from({ length: 120 }, (_, index) => ({
      verse: index + 1,
      text: `<b>${translation}</b> book ${bookId} chapter ${chapter} verse ${index + 1}`,
    }));
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(verses),
    });
  });

  const statusVisible = page.waitForFunction(() => {
    const status = document.querySelector("#passage-status");
    return status && !status.hidden && /Updating/.test(status.textContent || "");
  });
  await page.locator("#translation").selectOption("ESV");
  await statusVisible;
  await expect(page.locator("#passage-status")).toHaveText("Updating…");
  expect(await page.locator("#passage-body").innerHTML()).toBe(priorHtml);
  await expect(page.locator("#passage-body")).toHaveAttribute("aria-busy", "true");
  await expect(page.locator("#passage-body")).toHaveAttribute("inert", "");
  await expect(page.locator("#btn-copy")).toBeDisabled();
  await expect(page.locator("#btn-listen")).toBeDisabled();
  await expect(page.locator("#btn-share")).toBeDisabled();

  await expect(page.locator("#passage-body")).toContainText("ESV book 40 chapter 1 verse 1");
  await expect(page.locator("#passage-tr-label")).toHaveText("ESV");
  await expect(page.locator("#passage-status")).toBeHidden();
  await expect(page.locator("#passage-body")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("#passage-body")).not.toHaveAttribute("inert", "");
  await expect(page.locator("#btn-copy")).toBeEnabled();
  await expect(page.locator("#btn-listen")).toBeEnabled();
  await expect(page.locator("#btn-share")).toBeEnabled();
});

async function downloadJournalState(page) {
  const pending = page.waitForEvent("download");
  await page.locator("#btn-backup").click();
  const download = await pending;
  return JSON.parse(await readFile(await download.path(), "utf8")).state;
}

test("exports both tabs' notes and keeps unsaved edits without writing storage", async ({ page, context }) => {
  const other = await context.newPage();
  await mockExternalRequests(other);
  await page.goto("./?d=2026-12-28&tr=WEB");
  await other.goto("./?d=2026-12-29&tr=WEB");
  await page.locator("#journal").fill("Monday");
  await page.locator("#btn-complete").click();
  await other.locator("#journal").fill("Tuesday");
  const stored = await page.evaluate(() => localStorage.getItem("christoday.v1"));
  const saved = await downloadJournalState(page);
  expect(saved.days["2026-12-28"].journal).toBe("Monday");
  expect(saved.days["2026-12-29"].journal).toBe("Tuesday");

  await page.evaluate(() => {
    Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); };
  });
  await page.locator("#journal").fill("Monday draft");
  const draft = await downloadJournalState(page);
  expect(draft.days["2026-12-28"].journal).toBe("Monday draft");
  expect(draft.days["2026-12-29"].journal).toBe("Tuesday");
  expect(await page.evaluate(() => localStorage.getItem("christoday.v1"))).toBe(stored);

  await page.evaluate(() => {
    Storage.prototype.getItem = () => { throw new DOMException("Denied", "SecurityError"); };
  });
  const local = await downloadJournalState(page);
  expect(local.days["2026-12-28"].journal).toBe("Monday draft");
  expect(local.days["2026-12-28"].completed).toBe(true);
  expect(local.days["2026-12-29"]).toBeUndefined();
});

test("downloads and safely restores the private journal", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("./?d=2026-06-16&tr=ESV", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  const journal = page.locator("#journal");
  const originalNote = "Christ keeps every part of this story.";
  await journal.fill(originalNote);
  await page.locator("#btn-complete").click();
  await openMoreMenu(page);
  await page.locator("#include-share-note").click();
  await openMoreMenu(page);
  await page.locator("#btn-type-larger").click();

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#btn-backup").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^christoday-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const downloadPath = await download.path();
  const backup = JSON.parse(await readFile(downloadPath, "utf8"));
  expect(backup.product).toBe("ChristoDay");
  expect(backup.schemaVersion).toBe(1);
  expect(backup.state.days["2026-06-16"].journal).toBe(originalNote);
  expect(backup.state.days["2026-06-16"].completed).toBe(true);

  await journal.fill("Temporary replacement");
  await page.locator("#btn-complete").click();
  await openMoreMenu(page);
  await page.locator("#include-share-note").click();
  await page.locator("#translation").selectOption("WEB");
  await openMoreMenu(page);
  await page.locator("#btn-type-smaller").click();

  const dialogPromise = page.waitForEvent("dialog");
  await page.locator("#backup-file").setInputFiles(downloadPath);
  const dialog = await dialogPromise;
  const restoreMessage = dialog.message();
  await dialog.accept();
  expect(restoreMessage).toContain("1 journal note");
  expect(restoreMessage).toContain("1 completed reading");
  expect(restoreMessage).toContain("This replaces, not merges, this device's history.");
  await expect(page.locator("#backup-status")).toHaveText("Backup restored.");
  await expect(journal).toHaveValue(originalNote);
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#include-share-note")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#translation")).toHaveValue("ESV");
  await expect(page.locator("html")).toHaveAttribute("data-passage-size", "lg");
  await expect(page).toHaveURL(/tr=ESV/);

  const restored = await page.evaluate(() => JSON.parse(localStorage.getItem("christoday.v1")));
  expect(restored.days["2026-06-16"].journal).toBe(originalNote);
  expect(restored.days["2026-06-16"].completed).toBe(true);

  await page.locator("#backup-file").setInputFiles({
    name: "not-a-backup.json",
    mimeType: "application/json",
    buffer: Buffer.from("{bad-json"),
  });
  await expect(page.locator("#backup-status")).toHaveText("Choose a valid JSON backup.");
  await expect(journal).toHaveValue(originalNote);
});

test("cancels restore and leaves the changed journal in place", async ({ page }) => {
  await page.goto("./?d=2026-06-16&tr=ESV", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");

  const journal = page.locator("#journal");
  await journal.fill("Christ keeps every part of this story.");
  await page.locator("#btn-complete").click();

  const downloadPromise = page.waitForEvent("download");
  await page.locator("#btn-backup").click();
  const download = await downloadPromise;
  const downloadPath = await download.path();

  const changedNote = "A later sentence that must stay.";
  await journal.fill(changedNote);

  const dialogPromise = page.waitForEvent("dialog");
  await page.locator("#backup-file").setInputFiles(downloadPath);
  const dialog = await dialogPromise;
  await dialog.dismiss();
  await expect(page.locator("#backup-status")).toHaveText("Restore cancelled. Your journal was not changed.");
  await expect(journal).toHaveValue(changedNote);
});

test("keeps a restored backup usable when permanent storage is denied", async ({ page }) => {
  await page.addInitScript(() => {
    const originalSetItem = Storage.prototype.setItem;
    window.seedOtherNote = () => originalSetItem.call(localStorage, "christoday.v1",
      JSON.stringify({ days: { "2026-06-17": { journal: "Other tab" } } }));
    Storage.prototype.setItem = function setItem(key, value) {
      if (key === "christoday.v1") throw new DOMException("storage denied", "QuotaExceededError");
      return originalSetItem.call(this, key, value);
    };
  });
  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");

  const backup = {
    product: "ChristoDay",
    schemaVersion: 1,
    exportedAt: "2026-09-11T00:00:00.000Z",
    state: {
      translation: "NKJV",
      passageSize: "md",
      includeShareNote: false,
      days: {
        "2026-06-16": {
          completed: true,
          journal: "Grace remains visible in this visit.",
          translation: "NKJV",
        },
      },
    },
  };
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#backup-file").setInputFiles({
    name: "christoday-backup.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(backup)),
  });

  await expect(page.locator("#journal")).toHaveValue("Grace remains visible in this visit.");
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#backup-status")).toContainText("restored for this visit");
  await expect(page.locator("#storage-status")).toContainText("may be lost when this tab closes");
  expect(await page.evaluate(() => localStorage.getItem("christoday.v1"))).toBeNull();
  await page.evaluate(() => window.seedOtherNote());
  const exported = await downloadJournalState(page);
  expect(exported.days["2026-06-16"].journal).toBe(backup.state.days["2026-06-16"].journal);
  expect(exported.days["2026-06-17"].journal).toBe("Other tab");
});

test("prefetches the next weekday in the selected translation", async ({ page }) => {
  const nextRequest = page.waitForRequest((request) =>
    /\/get-(?:text|chapter)\/ESV\/41\/1\//.test(request.url())
  );

  await page.goto("./?d=2026-06-16&tr=ESV", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  await expect(page.locator("#passage-tr-label")).toHaveText("ESV");

  const request = await nextRequest;
  expect(request.url()).toContain("/ESV/41/1/");
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
});

test("keeps the reading usable when live passage text fails", async ({ page }) => {
  await page.route(/\/get-(?:text|chapter)\/WEB\/40\/1\/$/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ error: "controlled outage" }),
    });
  });

  await page.goto("./", { waitUntil: "domcontentloaded" });
  const datePicker = page.locator("#date-pick");
  await datePicker.fill("2026-06-16");
  await datePicker.dispatchEvent("change");

  await expect(page.locator("#reading-panel")).toBeVisible();
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  await expect(page.locator("#passage-status")).toBeVisible();
  await expect(page.locator("#passage-status")).toContainText(
    "This translation isn't available right now. Try another translation.",
  );
  await expect(page.locator("#passage-body")).toContainText("Read: Matthew 1:1-17");
  await expect(page.locator("#passage-body")).toContainText(
    "Offline or blocked networks fall back to the reference only",
  );
  await expect(page.locator("#passage-tr-label")).toHaveText("—");

  await page.locator("#journal").fill("The reference still keeps today's reading usable.");
  await page.locator("#btn-complete").click();
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#stat-done")).toHaveText("1");

  await page.locator("#translation").selectOption("ESV");
  await expect(page.locator("#passage-status")).toBeHidden();
  await expect(page.locator("#passage-tr-label")).toHaveText("ESV");
  await expect(page.locator("#passage-body")).toContainText("ESV book 40 chapter 1 verse 1");
});

test("keeps reading progress visible and reports denied device saves", async ({ page }) => {
  await page.addInitScript(() => {
    const originalSetItem = Storage.prototype.setItem;
    window.__christoStateWritesAllowed = false;
    Storage.prototype.setItem = function setItem(key, value) {
      if (key === "christoday.v1" && !window.__christoStateWritesAllowed) {
        throw new DOMException("storage denied", "QuotaExceededError");
      }
      return originalSetItem.call(this, key, value);
    };
  });

  await page.goto("./", { waitUntil: "domcontentloaded" });
  const datePicker = page.locator("#date-pick");
  const journal = page.locator("#journal");
  const storageStatus = page.locator("#storage-status");
  await datePicker.fill("2026-06-16");
  await datePicker.dispatchEvent("change");
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");

  const firstEntry = "Christ meets me with grace here.";
  await journal.fill(firstEntry);
  await expect(journal).toHaveValue(firstEntry);
  await expect(storageStatus).toBeVisible();
  await expect(storageStatus).toContainText("current entry remains visible");
  await expect(storageStatus).toContainText("may be lost when this tab closes");
  expect(await page.evaluate(() => localStorage.getItem("christoday.v1"))).toBeNull();
  await page.locator("#btn-complete").click();
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#stat-done")).toHaveText("1");

  await page.locator("#btn-next").click();
  await expect(datePicker).toHaveValue("2026-06-17");
  await expect(journal).toHaveValue("");
  await page.locator("#btn-prev").click();
  await expect(datePicker).toHaveValue("2026-06-16");
  await expect(journal).toHaveValue(firstEntry);
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "true");

  await page.evaluate(() => {
    window.__christoStateWritesAllowed = true;
  });
  const recoveredEntry = `${firstEntry} It is safe now.`;
  await journal.fill(recoveredEntry);
  await expect(storageStatus).toBeHidden();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("christoday.v1")));
  expect(saved.days["2026-06-16"].journal).toBe(recoveredEntry);
  expect(saved.days["2026-06-16"].completed).toBe(true);
});

test("resumes the newest unfinished journal even when it is older than 80 weekdays", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "christoday.v1",
      JSON.stringify({
        translation: "WEB",
        days: {
          "2026-06-16": {
            completed: false,
            journal: "Return to the grace I saw in Matthew.",
            translation: "WEB",
          },
          "2026-06-17": {
            completed: true,
            journal: "A completed later entry should not be resumed.",
            translation: "WEB",
          },
        },
      }),
    );
  });

  await page.goto("./?d=2027-01-15&tr=WEB", { waitUntil: "domcontentloaded" });

  const resume = page.locator("#btn-continue-incomplete");
  await expect(resume).toBeVisible();
  await expect(resume).toHaveText("Continue Tuesday, 16 June 2026");
  await resume.press("Enter");
  await expect(page.locator("#journal")).toBeFocused();
  await expect(page.locator("#date-pick")).toHaveValue("2026-06-16");
  await expect(page.locator("#journal")).toHaveValue("Return to the grace I saw in Matthew.");
});

test("counts completed reading days without impossible saved dates", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "christoday.v1",
      JSON.stringify({
        translation: "WEB",
        days: {
          "2026-06-15": { completed: true, journal: "A real plan day.", translation: "WEB" },
          "2026-06-20": {
            completed: true,
            journal: "A weekend cannot be completed.",
            translation: "WEB",
          },
          "2026-06-08": {
            completed: true,
            journal: "Before the plan began.",
            translation: "WEB",
          },
        },
      }),
    );
  });

  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });

  await expect(page.locator("#reading-panel")).toBeVisible();
  await expect(page.locator("#stat-done")).toHaveText("1");
  expect(
    await page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem("christoday.v1")).days)),
  ).toEqual(["2026-06-15", "2026-06-20", "2026-06-08"]);
});

test("weekend and pre-start offer the next reading", async ({ page }) => {
  await page.goto("./", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#fatal")).toBeHidden();

  const datePicker = page.locator("#date-pick");
  await datePicker.fill("2026-06-16");
  await datePicker.dispatchEvent("change");
  await page.locator("#btn-complete").click();
  await expect(page.locator("#stat-done")).toHaveText("1");

  await datePicker.fill("2026-06-20");
  await datePicker.dispatchEvent("change");
  await expect(page.locator("#weekend-panel")).toBeVisible();
  await expect(page.locator("#reading-panel")).toBeHidden();
  await expect(page).toHaveURL(/d=2026-06-20/);
  await expect(page.locator("#week-strip [data-ymd='2026-06-16']")).toHaveClass(/is-done/);
  await expect(page.locator("#week-strip [data-ymd='2026-06-17']")).not.toHaveClass(/is-done/);

  await page.locator("#btn-last-friday").click();
  await expect(datePicker).toHaveValue("2026-06-19");
  await expect(page.locator("#reading-panel")).toBeVisible();
  await expect(page.locator("#passage-ref")).toHaveText("Luke 1:1-4");

  await datePicker.fill("2026-06-20");
  await datePicker.dispatchEvent("change");
  await page.locator("#btn-preview-monday").click();
  await expect(datePicker).toHaveValue("2026-06-22");
  await expect(page.locator("#passage-ref")).toHaveText("Jude 1:1-4");

  await datePicker.fill("2026-06-01");
  await datePicker.dispatchEvent("change");
  await expect(page.locator("#before-panel")).toBeVisible();
  await page.locator("#before-panel .js-preview-monday").click();
  await expect(datePicker).toHaveValue("2026-06-15");
  await expect(page.locator("#passage-ref")).toHaveText("Jude 1:1-25");
});

test("shows fatal recovery when the fetched reading plan is invalid", async ({ page }) => {
  await page.route("**/ChristoDay/data/segments.json", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        meta: { startDate: "2026-02-30", timezone: "Asia/Singapore" },
        weekdayMap: { 1: "matthew" },
        books: {},
        reflectionTemplates: {},
      }),
    });
  });

  await page.goto("./", { waitUntil: "domcontentloaded" });

  await expect(page.locator("#fatal")).toBeVisible();
  await expect(page.locator("#fatal")).toHaveText("Could not load reading plan data.");
  await expect(page.locator("#fatal")).toHaveAttribute("role", "alert");
  await expect(page.locator("#site-version")).toHaveText("—");
  await expect(page.locator("#reading-panel")).toBeHidden();
  await expect(page.locator("#passage-ref")).toHaveText("—");

  await page.locator("#date-pick").fill("2026-06-16");
  await page.locator("#date-pick").dispatchEvent("change");
  await expect(page.locator("#reading-panel")).toBeHidden();
  await expect(page.locator("#passage-ref")).toHaveText("—");
  expect(await page.evaluate(() => window.ChristoDayApp.getPlan())).toBeFalsy();

  const errors = runtimeErrors.get(page) || [];
  const expected = [];
  const unexpected = [];
  for (const error of errors) {
    if (/plan load failed|Invalid reading plan/i.test(error)) expected.push(error);
    else unexpected.push(error);
  }
  expect(expected, "invalid plan load must log a developer diagnostic").not.toEqual([]);
  runtimeErrors.set(page, unexpected);
});

test("shows fatal recovery when the plan fetch is not successful", async ({ page }) => {
  await page.route("**/ChristoDay/data/segments.json", async (route) => {
    await route.fulfill({
      status: 404,
      contentType: "text/plain",
      body: "missing segments.json",
    });
  });

  await page.goto("./", { waitUntil: "domcontentloaded" });

  await expect(page.locator("#fatal")).toBeVisible();
  await expect(page.locator("#fatal")).toHaveText("Could not load reading plan data.");
  await expect(page.locator("#fatal")).toHaveAttribute("role", "alert");
  await expect(page.locator("#site-version")).toHaveText("—");
  await expect(page.locator("#reading-panel")).toBeHidden();
  await expect(page.locator("#passage-ref")).toHaveText("—");

  await page.locator("#date-pick").fill("2026-06-16");
  await page.locator("#date-pick").dispatchEvent("change");
  await expect(page.locator("#reading-panel")).toBeHidden();
  await expect(page.locator("#passage-ref")).toHaveText("—");
  expect(await page.evaluate(() => window.ChristoDayApp.getPlan())).toBeFalsy();

  const errors = runtimeErrors.get(page) || [];
  const expected = [];
  const unexpected = [];
  for (const error of errors) {
    if (/plan load failed|HTTP 404|Failed to load resource: the server responded with a status of 404/i.test(error)) {
      expected.push(error);
    } else {
      unexpected.push(error);
    }
  }
  expect(expected, "non-200 plan fetch must log a developer diagnostic").not.toEqual([]);
  expect(
    expected.some((error) => /HTTP 404/.test(error)),
    "non-200 plan fetch must log the HTTP status",
  ).toBe(true);
  runtimeErrors.set(page, unexpected);
});

test("shows fatal recovery when the plan response is not JSON", async ({ page }) => {
  await page.route("**/ChristoDay/data/segments.json", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>Unexpected proxy page</title>",
    });
  });

  await page.goto("./", { waitUntil: "domcontentloaded" });

  await expect(page.locator("#fatal")).toBeVisible();
  await expect(page.locator("#fatal")).toHaveText("Could not load reading plan data.");
  await expect(page.locator("#fatal")).toHaveAttribute("role", "alert");
  await expect(page.locator("#site-version")).toHaveText("—");
  await expect(page.locator("#reading-panel")).toBeHidden();
  await expect(page.locator("#passage-ref")).toHaveText("—");

  await page.locator("#date-pick").fill("2026-06-16");
  await page.locator("#date-pick").dispatchEvent("change");
  await expect(page.locator("#reading-panel")).toBeHidden();
  await expect(page.locator("#passage-ref")).toHaveText("—");
  expect(await page.evaluate(() => window.ChristoDayApp.getPlan())).toBeFalsy();

  const errors = runtimeErrors.get(page) || [];
  const expected = [];
  const unexpected = [];
  for (const error of errors) {
    if (/plan load failed|Unexpected token|JSON/i.test(error)) expected.push(error);
    else unexpected.push(error);
  }
  expect(expected, "non-JSON plan response must log a developer diagnostic").not.toEqual([]);
  expect(
    expected.some((error) => /Unexpected token|JSON/i.test(error)),
    "non-JSON plan response must preserve the parse failure in diagnostics",
  ).toBe(true);
  runtimeErrors.set(page, unexpected);
});

function singaporeYmd(date = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Singapore",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

test("opens a deep-linked date and translation and keeps the URL in sync", async ({ page }) => {
  await page.goto("./?d=2026-06-16&tr=ESV", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#fatal")).toBeHidden();
  await expect(page.locator("#date-pick")).toHaveValue("2026-06-16");
  await expect(page.locator("#translation")).toHaveValue("ESV");
  await expect(page.locator("#reading-panel")).toBeVisible();
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  await expect(page.locator("#passage-tr-label")).toHaveText("ESV");
  await expect(page.locator("#passage-body")).toContainText("ESV book 40 chapter 1 verse 1");
  await expect(page).toHaveURL(/d=2026-06-16/);
  await expect(page).toHaveURL(/tr=ESV/);

  await page.locator("#btn-next").click();
  await expect(page.locator("#date-pick")).toHaveValue("2026-06-17");
  await expect(page.locator("#passage-ref")).toHaveText("Mark 1:1-8");
  await expect(page).toHaveURL(/d=2026-06-17/);
  await expect(page).toHaveURL(/tr=ESV/);

  await page.locator("#translation").selectOption("NKJV");
  await expect(page.locator("#passage-tr-label")).toHaveText("NKJV");
  await expect(page).toHaveURL(/d=2026-06-17/);
  await expect(page).toHaveURL(/tr=NKJV/);
});

test("falls back to today when the deep-link date is invalid", async ({ page }) => {
  await page.goto("./?d=2026-02-30&tr=KJV", { waitUntil: "domcontentloaded" });
  const today = singaporeYmd();
  await expect(page.locator("#date-pick")).toHaveValue(today);
  await expect(page.locator("#translation")).toHaveValue("WEB");
  await expect(page).toHaveURL(new RegExp(`d=${today}`));
  await expect(page).not.toHaveURL(/2026-02-30/);
  await expect(page).not.toHaveURL(/tr=KJV/);
  await expect(page).toHaveURL(/tr=WEB/);
});

test("copies the visible passage and shares a dated reading link", async ({ page }) => {
  await page.addInitScript(() => {
    window.__copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copied.push(text);
        },
        readText: async () => window.__copied[window.__copied.length - 1] || "",
      },
    });
  });

  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  await expect(page.locator("#passage-body")).toContainText("WEB book 40 chapter 1 verse 1");

  await openMoreMenu(page);
  await page.locator("#btn-copy").click();
  await expect(page.locator("#action-status")).toBeVisible();
  await expect(page.locator("#action-status")).toHaveText("Copied passage.");
  let copied = await page.evaluate(() => window.__copied.at(-1));
  expect(copied).toContain("Matthew 1:1-17");
  expect(copied).toContain("WEB book 40 chapter 1 verse 1");

  await page.keyboard.press("y");
  expect(await page.evaluate(() => window.__copied.length)).toBeGreaterThanOrEqual(2);
  copied = await page.evaluate(() => window.__copied.at(-1));
  expect(copied).toContain("Matthew 1:1-17");

  await openMoreMenu(page);
  await page.locator("#btn-share").click();
  await expect(page.locator("#action-status")).toHaveText("Copied today's reading.");
  copied = await page.evaluate(() => window.__copied.at(-1));
  expect(copied).toContain("Tuesday, 16 June 2026");
  expect(copied).toContain("Matthew 1:1-17");
  expect(copied).toMatch(/d=2026-06-16/);
  expect(copied).toMatch(/tr=WEB/);
});

test("includes the journal note in share only when opted in", async ({ page }) => {
  await page.addInitScript(() => {
    window.__copied = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text) => {
          window.__copied.push(text);
        },
        readText: async () => window.__copied[window.__copied.length - 1] || "",
      },
    });
  });

  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#include-share-note")).toHaveAttribute("aria-pressed", "false");
  await page.locator("#journal").fill("Christ is the true King in this genealogy.");
  await openMoreMenu(page);
  await page.locator("#btn-share").click();
  await expect(page.locator("#action-status")).toHaveText("Copied today's reading.");
  let copied = await page.evaluate(() => window.__copied.at(-1));
  expect(copied).toContain("Tuesday, 16 June 2026");
  expect(copied).toContain("Matthew 1:1-17");
  expect(copied).toMatch(/d=2026-06-16/);
  expect(copied).not.toContain("Christ is the true King");

  await openMoreMenu(page);
  await page.locator("#include-share-note").click();
  await openMoreMenu(page);
  await page.locator("#btn-share").click();
  copied = await page.evaluate(() => window.__copied.at(-1));
  expect(copied).toContain("Matthew 1:1-17");
  expect(copied).toContain("Christ is the true King in this genealogy.");
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("christoday.v1")));
  expect(saved.includeShareNote).toBe(true);
});

test("uses the Web Share API when it is available", async ({ page }) => {
  await page.addInitScript(() => {
    window.__shares = [];
    navigator.share = async (data) => {
      window.__shares.push(data);
    };
  });

  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  await openMoreMenu(page);
  await page.locator("#btn-share").click();
  await expect(page.locator("#action-status")).toHaveText("Shared today's reading.");
  const shares = await page.evaluate(() => window.__shares);
  expect(shares).toHaveLength(1);
  expect(shares[0].title).toBe("Matthew 1:1-17");
  expect(shares[0].text).toContain("Matthew 1:1-17");
  expect(shares[0].text).toContain("Tuesday, 16 June 2026");
  expect(shares[0].url).toMatch(/d=2026-06-16/);
  expect(shares[0].url).toMatch(/tr=WEB/);
});

test("reads aloud, stops, and resets after completion or speech errors", async ({ page }) => {
  await page.addInitScript(() => {
    window.__spoken = [];
    window.__utterances = [];
    window.__cancelled = 0;
    const fake = {
      speak(utterance) {
        window.__spoken.push(String(utterance && utterance.text || ""));
        window.__utterances.push(utterance);
      },
      cancel() {
        window.__cancelled += 1;
      },
    };
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      get() {
        return fake;
      },
    });
  });

  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Listen");
  await page.locator("#btn-listen").click();
  await expect(page.locator("#action-status")).toHaveText("Reading aloud…");
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Stop");
  await expect(page.locator("#btn-listen")).toHaveAttribute("aria-pressed", "true");
  const spoken = await page.evaluate(() => window.__spoken.at(-1));
  expect(spoken).toContain("Matthew 1:1-17");
  expect(spoken).toContain("WEB book 40 chapter 1 verse 1");

  await page.locator("#btn-listen").click();
  await expect(page.locator("#action-status")).toHaveText("Stopped reading.");
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Listen");
  expect(await page.evaluate(() => window.__cancelled)).toBeGreaterThan(0);

  await page.keyboard.press("l");
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Stop");
  await page.evaluate(() => window.__utterances.at(-1).onend());
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Listen");
  await expect(page.locator("#btn-listen")).toHaveAttribute("aria-pressed", "false");

  await page.keyboard.press("l");
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Stop");
  await page.evaluate(() => window.__utterances.at(-1).onerror());
  await expect(page.locator("#action-status")).toHaveText("Could not read passage.");
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Listen");
  await expect(page.locator("#btn-listen")).toHaveAttribute("aria-pressed", "false");

  await page.locator("#btn-listen").click();
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Stop");
  const spokenCount = await page.evaluate(() => window.__spoken.length);
  const cancelledBeforeTranslation = await page.evaluate(() => window.__cancelled);
  await page.locator("#translation").selectOption("ESV");
  await expect(page.locator("#action-status")).toHaveText("Stopped reading.");
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Listen");
  await expect(page.locator("#btn-listen")).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate(() => window.__cancelled)).toBeGreaterThan(cancelledBeforeTranslation);
  expect(await page.evaluate(() => window.__spoken.length)).toBe(spokenCount);
  await openMoreMenu(page);
  await page.locator("#btn-focus").click();
  await expect(page.locator("html")).toHaveAttribute("data-reading-focus", "on");
  await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "true");
  await page.locator("#btn-listen").click();
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Stop");
  const focusCancelled = await page.evaluate(() => window.__cancelled);
  await openMoreMenu(page);
  await page.locator("#btn-focus").click();
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Listen");
  expect(await page.evaluate(() => window.__cancelled)).toBeGreaterThan(focusCancelled);
  await page.evaluate(() => { window.__utterances.at(-1).onend(); window.__utterances.at(-1).onerror(); });
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Listen");
  await expect(page.locator("html")).not.toHaveAttribute("data-reading-focus", "on");

  await expect(page.locator("#passage-tr-label")).toHaveText("ESV");

  await page.locator("#btn-listen").click();
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Stop");
  const replacementIndex = await page.evaluate(() => window.__utterances.length - 1);
  await page.evaluate(() => window.__utterances.at(-2).onend());
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Stop");
  await expect(page.locator("#btn-listen")).toHaveAttribute("aria-pressed", "true");
  await page.evaluate(() => window.__utterances.at(-2).onerror());
  await expect(page.locator("#action-status")).toHaveText("Reading aloud…");
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Stop");
  await page.evaluate((index) => window.__utterances[index].onend(), replacementIndex);
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Listen");
  await expect(page.locator("#btn-listen")).toHaveAttribute("aria-pressed", "false");
  await page.locator("#btn-listen").click();
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Stop");
  const cancelledBeforeDeparture = await page.evaluate(() => window.__cancelled);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Listen");
  expect(await page.evaluate(() => window.__cancelled)).toBeGreaterThan(cancelledBeforeDeparture);
  await expect(page.locator("#action-status")).toHaveText("Stopped reading.");
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Listen");
  await page.locator("#btn-listen").click();
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Stop");
  await page.evaluate(() => { window.__utterances.at(-2).onend(); window.__utterances.at(-2).onerror(); });
  await expect(page.locator("#btn-listen")).toHaveAccessibleName("Stop");
});

test("keeps keyboard focus in each reading stepper at both limits", async ({ page }) => {
  await page.goto("./?d=2026-06-16&tr=WEB");
  await openMoreMenu(page);

  for (const [lower, upper] of [
    ["#btn-type-smaller", "#btn-type-larger"],
    ["#btn-leading-tighter", "#btn-leading-looser"],
  ]) {
    const decrease = page.locator(lower);
    const increase = page.locator(upper);
    await decrease.focus();
    await page.keyboard.press("Enter");
    await expect(decrease).toBeDisabled();
    await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "true");
    await expect(increase).toBeEnabled();
    await expect(increase).toBeFocused();

    await page.keyboard.press("Space");
    await expect(increase).toBeFocused();
    await page.keyboard.press("Space");
    await expect(increase).toBeDisabled();
    await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "true");
    await expect(decrease).toBeEnabled();
    await expect(decrease).toBeFocused();
  }
});

test("resizes the passage and remembers the choice", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem(
      "christoday.v1",
      JSON.stringify({ translation: "WEB", days: {}, passageSize: "lg" }),
    );
  });

  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("html")).toHaveAttribute("data-passage-size", "lg");
  await expect(page.locator("#btn-type-larger")).toBeDisabled();
  await expect(page.locator("#btn-type-smaller")).toBeEnabled();

  await openMoreMenu(page);
  await page.locator("#btn-type-smaller").click();
  await expect(page.locator("html")).toHaveAttribute("data-passage-size", "md");
  await expect(page.locator("#action-status")).toHaveText("Default passage text.");
  await page.keyboard.press("-");
  await expect(page.locator("html")).toHaveAttribute("data-passage-size", "sm");
  await expect(page.locator("#btn-type-smaller")).toBeDisabled();
  await expect(page.locator("#action-status")).toHaveText("Smaller passage text.");

  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("christoday.v1")));
  expect(saved.passageSize).toBe("sm");
});

for (const [date, target] of [
  ["2026-06-16", "#journal"],
  ["2026-06-20", "#btn-next"],
  ["2026-06-12", "#btn-next"],
]) {
  test(`Enter on journal history for ${date} focuses ${target}`, async ({ page }) => {
    await page.addInitScript((ymd) => {
      localStorage.setItem("christoday.v1", JSON.stringify({
        translation: "WEB",
        days: { [ymd]: { journal: "Saved reflection" } },
      }));
    }, date);
    await page.goto("./?d=2026-06-19&tr=WEB");
    await page.locator("#journal-history > summary").click();
    await page.locator(".history-result").press("Enter");
    await expect(page.locator("#date-pick")).toHaveValue(date);
    await expect(page.locator(target)).toBeFocused();
    if (target === "#journal") {
      await expect(page.locator("#passage-body")).toContainText("WEB book 40 chapter 1");
      await expect(page.locator("#passage-body")).toHaveAttribute("aria-busy", "false");
    }
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await page.evaluate(selector => document.activeElement === document.querySelector(selector), target)).toBe(true);
    if (target === "#journal") await expect(page.locator(target)).toHaveValue("Saved reflection");
    else await expect(page.locator("#journal")).toBeHidden();
  });
}

test("searches journal history on device and opens the original note", async ({ page }) => {
  const leaked = [];
  page.on("request", (request) => {
    const blob = `${request.url()}\n${request.postData() || ""}`;
    if (blob.includes("Unique grace in this genealogy")) leaked.push(request.url());
  });
  await page.addInitScript(() => {
    localStorage.setItem(
      "christoday.v1",
      JSON.stringify({
        translation: "WEB",
        days: {
          "2026-06-16": {
            journal: "Unique grace in this genealogy",
            completed: false,
            translation: "WEB",
          },
          "2026-06-17": {
            journal: "Servant urgency toward the cross",
            completed: true,
            translation: "WEB",
          },
        },
      }),
    );
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./?d=2026-06-19&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-ref")).toHaveText("Luke 1:1-4");
  await page.locator("#journal-history > summary").click();
  await page.locator("#history-query").fill("grace");
  await expect(page.locator(".history-result")).toHaveCount(1);
  await page.locator(".history-result").evaluate((el) => {
    document.documentElement.style.scrollBehavior = "auto";
    el.scrollIntoView({ block: "center" });
    const box = el.getBoundingClientRect();
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    if (!top || (top !== el && !el.contains(top))) throw new Error("history result is covered");
    el.click();
  });
  await expect(page.locator("#date-pick")).toHaveValue("2026-06-16");
  await expect(page.locator("#journal")).toHaveValue("Unique grace in this genealogy");
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  expect(leaked).toEqual([]);
  await page.locator("#history-query").fill("");
  await page.locator("#history-book").selectOption("mark");
  await expect(page.locator(".history-result")).toHaveCount(1);
  await expect(page.locator(".history-result")).toContainText("Mark 1:1-8");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

test("saves a permitted reading for offline use and refuses the others", async ({ page }) => {
  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-body")).toContainText("WEB book 40 chapter 1 verse 1");
  await expect(page.locator("#passage-availability")).toContainText("not saved yet");
  await expect(page.locator("#passage-availability")).toContainText("0 of 30 offline slots used");
  await openMoreMenu(page);
  await page.locator("#btn-save-reading").click();
  await expect(page.locator("#action-status")).toHaveText("Saved this WEB reading on this device.");
  await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "false");
  await openMoreMenu(page);
  await expect(page.locator("#passage-availability")).toContainText("1 of 30 offline slots used: 2026-06-16");
  await expect(page.locator("#btn-remove-reading")).toBeVisible();
  await expect(page.locator("#btn-save-reading")).toBeHidden();
  const stored = await page.evaluate(() => localStorage.getItem("christoday.readings.v1"));
  expect(stored).toContain("WEB book 40 chapter 1 verse 1");
  expect(stored).not.toContain("\"ESV\"");

  await page.locator("#translation").selectOption("ESV");
  await expect(page.locator("#passage-body")).toContainText("ESV book 40 chapter 1 verse 1");
  await openMoreMenu(page);
  await expect(page.locator("#btn-save-reading")).toBeHidden();
  await expect(page.locator("#btn-remove-reading")).toBeHidden();
  await expect(page.locator("#passage-availability")).toContainText("not stored");
  await expect(page.locator("#passage-availability")).not.toContainText("offline slots");
  expect(await page.evaluate(() => localStorage.getItem("christoday.readings.v1"))).not.toContain("\"ESV\"");

  await page.locator("#translation").selectOption("WEB");
  await openMoreMenu(page);
  await expect(page.locator("#btn-remove-reading")).toBeVisible();
  await expect(page.locator("#btn-save-reading")).toBeHidden();
  let unavailablePayload = [];
  const literalTail = 'Literal <words> &lt;label&gt; &amp; value <img src=x onerror="window.savedTextExecuted=true">';
  await page.evaluate((literalTail) => {
    const library = JSON.parse(localStorage.getItem("christoday.readings.v1"));
    const verse = library.items["2026-06-16:WEB"].passage.verses[0];
    verse.text += ` ${literalTail}`;
    verse.heading = literalTail;
    localStorage.setItem("christoday.readings.v1", JSON.stringify(library));
  }, literalTail);
  await page.route(/^https:\/\/bolls\.life\//, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(unavailablePayload),
    });
  });
  for (const payload of [[], { notice: "unavailable" }, [{ verse: 1, text: "Biblica, Inc. has prohibited me" }]]) {
    unavailablePayload = payload;
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.locator("#passage-body")).toContainText("WEB book 40 chapter 1 verse 1");
    await expect(page.locator("#passage-body")).not.toContainText("Biblica");
    await expect(page.locator("#passage-body")).toContainText(literalTail);
    await expect(page.locator("#passage-body img")).toHaveCount(0);
    expect(await page.evaluate(() => window.savedTextExecuted)).toBeUndefined();
    await expect(page.locator("#passage-availability")).toContainText("saved on this device");
    await expect(page.locator("#passage-availability")).toContainText("1 of 30 offline slots used: 2026-06-16");
  }
  await openMoreMenu(page);
  await page.locator("#btn-remove-reading").click();
  await expect(page.locator("#passage-body")).toContainText("reference only");
  await expect(page.locator("#btn-remove-reading")).toBeHidden();
  await expect(page.locator("#passage-availability")).toContainText("0 of 30 offline slots used");
  expect(await page.evaluate(() => localStorage.getItem("christoday.readings.v1"))).not.toContain("WEB book 40 chapter 1 verse 1");
});

test("recovers stale Today labels without moving an edited historical note", async ({ page }) => {
  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  const note = "Historical grace stays on this reading.";
  await page.locator("#journal").fill(note);
  await page.locator("#journal").focus();
  const next = await page.evaluate(() => ChristoSchedule.addDaysYmd(ChristoSchedule.partsInSingapore().ymd, 1));
  await page.evaluate((ymd) => window.ChristoDayApp.handleTodayChange(ymd), next);
  await expect(page.locator("#date-pick")).toHaveValue("2026-06-16");
  await expect(page.locator("#journal")).toHaveValue(note);
  if (next !== "2026-06-16") {
    await expect(page.locator("#reading-date")).not.toContainText("Today ·");
    await expect(page.locator("#journal-heading")).toHaveText("One sentence for this reading");
  }
  await page.locator("#btn-complete").click();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("christoday.v1")));
  expect(saved.days["2026-06-16"].completed).toBe(true);
  expect(saved.days["2026-06-16"].journal).toBe(note);
  if (next !== "2026-06-16") expect(saved.days[next]?.completed).not.toBe(true);

  const today = singaporeYmd();
  await page.goto(`./?d=${today}&tr=WEB`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("#date-pick")).toHaveValue(today);
  await expect(page.locator("#reading-date")).toContainText("Today ·");
  const tomorrow = await page.evaluate((ymd) => ChristoSchedule.addDaysYmd(ymd, 1), today);
  await page.evaluate((ymd) => window.ChristoDayApp.handleTodayChange(ymd), tomorrow);
  await expect(page.locator("#date-pick")).toHaveValue(tomorrow);
  await expect(page.locator("#reading-date")).toContainText("Today ·");
});

test("keeps navigation, completion, and journal available in focus mode", async ({ page }) => {
  async function expectNoHorizontalOverflow() {
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
    ).toBe(true);
  }

  async function expectPrimaryVisible() {
    for (const selector of ["#btn-prev", "#btn-today", "#btn-next", "#date-pick", "#btn-complete", "#journal"]) {
      await expect(page.locator(selector)).toBeVisible();
    }
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  await expectPrimaryVisible();
  await expectNoHorizontalOverflow();
  await expect(page.locator("#btn-copy")).toBeHidden();
  await expect(page.locator("#btn-listen")).toBeVisible();
  await expect(page.locator("#btn-complete")).toBeVisible();
  await expect(page.locator("#btn-more")).toBeVisible();
  await openMoreMenu(page);
  await page.locator("#btn-focus").click();
  await expect(page.locator("html")).toHaveAttribute("data-reading-focus", "on");
  await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#btn-focus")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#btn-listen")).toBeVisible();
  await expectPrimaryVisible();
  const beforeLeading = await page.evaluate(() => getComputedStyle(document.querySelector("#passage-body")).lineHeight);
  await page.locator("#btn-leading-looser").click();
  await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("html")).toHaveAttribute("data-line-spacing", "open");
  const afterLeading = await page.evaluate(() => getComputedStyle(document.querySelector("#passage-body")).lineHeight);
  expect(Number.parseFloat(afterLeading)).toBeGreaterThan(Number.parseFloat(beforeLeading));
  await expectNoHorizontalOverflow();

  await page.setViewportSize({ width: 320, height: 700 });
  await expectPrimaryVisible();
  await expectNoHorizontalOverflow();
});


test("weekly catch-up opens and completes the selected historical day", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-06-19T04:00:00Z") });
  await page.goto("./", { waitUntil: "domcontentloaded" });
  const panel = page.locator("#weekly-catch-up");
  await expect(panel).toBeVisible();
  await panel.locator("summary").click();
  await expect(panel.locator("button")).toHaveCount(5);
  await panel.getByRole("button", { name: /^Tuesday/ }).press("Enter");
  await expect(page.locator("#journal")).toBeFocused();
  await expect(page.locator("#date-pick")).toHaveValue("2026-06-16");
  await page.locator("#btn-complete").click();
  await expect(panel.locator("button")).toHaveCount(4);
  await expect(panel.getByRole("button", { name: /^Tuesday/ })).toHaveCount(0);
  await page.locator("#btn-today").click();
  await expect(page.locator("#date-pick")).toHaveValue("2026-06-19");
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "false");
});


test("weekend shows Friday's note and Monday's title without creating a rest-day journal", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-06-20T04:00:00Z") });
  await page.addInitScript(() => localStorage.setItem("christoday.v1", JSON.stringify({
    days: { "2026-06-19": { journal: "Friday grace and rest.", completed: true } }, translation: "WEB",
  })));
  await page.goto("./", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#weekend-panel")).toBeVisible();
  await expect(page.locator("#weekend-next")).toContainText("Monday · Jude");
  await expect(page.locator("#weekend-friday-note")).toHaveText("Friday’s journal: Friday grace and rest.");
  const days = await page.evaluate(() => JSON.parse(localStorage.getItem("christoday.v1")).days);
  expect(days["2026-06-20"]).toBeUndefined();
  expect(days["2026-06-21"]).toBeUndefined();
  expect(days["2026-06-22"]).toBeUndefined();
  await page.locator("#date-pick").fill("2026-06-21");
  await page.locator("#date-pick").dispatchEvent("change");
  await expect(page.locator("#weekend-friday-note")).toContainText("Friday grace and rest.");
});

test('an older delayed restore cannot overwrite the newest journal', async ({ page }) => {
  await page.addInitScript(() => {
    const original = File.prototype.text;
    File.prototype.text = function () {
      if (this.name !== 'slow.json') return original.call(this);
      return new Promise(resolve => { window.__releaseOldBackup = async () => resolve(await original.call(this)); });
    };
  });
  await page.goto('./?d=2026-06-16&tr=WEB');
  await expect(page.locator('#passage-ref')).toHaveText('Matthew 1:1-17');
  const backup = {product:'ChristoDay', schemaVersion:1, state:{translation:'WEB', days:{'2026-06-16':{completed:true,journal:'Old note',translation:'WEB'}}}};
  let dialogs = 0;
  page.on('dialog', dialog => { dialogs++; return dialog.accept(); });
  await page.locator('#backup-file').setInputFiles({name:'slow.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))});
  backup.state.days['2026-06-16'].journal = 'Newest note';
  await page.locator('#backup-file').setInputFiles({name:'new.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(backup))});
  await expect(page.locator('#journal')).toHaveValue('Newest note');
  await page.evaluate(() => window.__releaseOldBackup());
  await page.waitForTimeout(100);
  await expect(page.locator('#journal')).toHaveValue('Newest note');
  expect(dialogs).toBe(1);
});


test("keeps journal and reading usable when access to device storage is denied", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() { throw new DOMException("storage denied", "SecurityError"); },
    });
  });
  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#fatal")).toBeHidden();
  await expect(page.locator("#passage-body")).toContainText("WEB book 40 chapter 1 verse 1");
  await page.locator("#journal").fill("Grace remains with me in this visit.");
  await expect(page.locator("#storage-status")).toContainText("may be lost when this tab closes");
  await page.locator("#btn-complete").click();
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "true");
  await openMoreMenu(page);
  await page.locator("#btn-save-reading").click();
  await expect(page.locator("#action-status")).toHaveText("Could not save on this device.");
  await expect(page.locator("#passage-availability")).toContainText("0 of 30 offline slots used");
  await page.locator("#btn-next").click();
  await expect(page.locator("#date-pick")).toHaveValue("2026-06-17");
  await page.locator("#btn-prev").click();
  await expect(page.locator("#journal")).toHaveValue("Grace remains with me in this visit.");
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "true");
});


test("keeps the overflow menu inside each visible day card", async ({ page }) => {
  await page.addInitScript(() => { window.print = () => { window.__printed = true; }; });
  await page.goto("./?d=2026-06-15&tr=ESV", { waitUntil: "domcontentloaded" });
  const more = page.locator("#btn-more");
  const dayCards = [
    ["2026-06-15", "#reading-panel .card"],
    ["2026-06-20", "#weekend-panel"],
    ["2026-06-01", "#before-panel"],
  ];
  for (const width of [1366, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [date, card] of dayCards) {
      await page.locator("#date-pick").fill(date);
      await expect(page.locator(`${card} #btn-more`)).toBeVisible();
      expect(await more.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const svg = el.querySelector("svg").getBoundingClientRect();
        return [rect.width, rect.height, getComputedStyle(el).borderRadius, svg.width, svg.height];
      })).toEqual([32, 32, "8px", 18, 18]);
    }
  }
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 800 });
    for (const [date, card] of dayCards) {
      await page.locator("#date-pick").fill(date);
      await expect(page.locator(`${card} #btn-more`)).toBeVisible();
      await expect(page.locator("#more-menu")).toHaveCount(1);
      await openMoreMenu(page);
      if (date === "2026-06-15") {
        await expect(page.locator("#btn-focus")).toBeVisible();
        await expect(page.getByText("Text & share tools", { exact: true })).toBeVisible();
        await expect(page.getByText("Offline reading", { exact: true })).toBeVisible();
      } else {
        await expect(page.locator("#btn-focus")).toBeHidden();
        await expect(page.locator("#btn-copy")).toBeHidden();
        await page.keyboard.press("ArrowDown");
        await expect(page.locator("#btn-checklist")).toBeFocused();
        await page.keyboard.press("ArrowDown");
        await expect(page.locator("#btn-calendar")).toBeFocused();
        await page.keyboard.press("Escape");
        await expect(more).toBeFocused();
        await expect(more).toHaveAttribute("aria-expanded", "false");
        await openMoreMenu(page);
      }
      const box = await page.locator("#more-menu-list").boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await page.locator("#btn-checklist").click();
      await expect(more).toHaveAttribute("aria-expanded", "false");
      await expect.poll(() => page.evaluate(() => window.__printed)).toBe(true);
      await expect(page.locator("#reading-checklist-print .checklist-row")).toHaveCount(20);
      await expect(page.locator(`${card} #checklist-status`)).toHaveCount(1);
      await openMoreMenu(page);
      const downloading = page.waitForEvent("download");
      await page.locator("#btn-calendar").click();
      await downloading;
      await expect(page.locator(`${card} #calendar-status`)).toBeVisible();
    }
  }
});

test("opens checklist and calendar actions from the overflow menu", async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => {
      window.__checklistPrinted = true;
      window.__printMenuExpanded = document.getElementById("btn-more")?.getAttribute("aria-expanded");
    };
  });
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("./?d=2026-06-15&tr=ESV", { waitUntil: "domcontentloaded" });
  const more = page.locator("#btn-more");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator("#more-menu-list")).toBeHidden();
  await more.click();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#btn-checklist")).toBeVisible();
  await expect(page.locator("#btn-calendar")).toBeVisible();
  await expect(page.locator("#btn-checklist")).toHaveText("Print checklist");
  await expect(page.locator("#btn-calendar")).toHaveText("Download calendar (.ics)");
  const menuBox = await page.locator("#more-menu-list").evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return { left: rect.left, right: rect.right, width: window.innerWidth };
  });
  expect(menuBox.left).toBeGreaterThanOrEqual(-1);
  expect(menuBox.right).toBeLessThanOrEqual(menuBox.width + 1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.locator("#btn-focus")).toBeVisible();
  await expect(page.locator("#btn-copy")).toBeEnabled();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#btn-focus")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#btn-copy")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.locator("#btn-focus")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await expect(more).toBeFocused();
  await more.click();
  await page.locator("#stat-streak").click();
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  await page.locator("#btn-checklist").click();
  await expect.poll(() => page.evaluate(() => window.__checklistPrinted)).toBe(true);
  expect(await page.evaluate(() => window.__printMenuExpanded)).toBe("false");
  await expect(page.locator("#reading-checklist-print .checklist-row")).toHaveCount(20);
  await expect(more).toHaveAttribute("aria-expanded", "false");
  const downloadPromise = page.waitForEvent("download");
  await more.click();
  await page.locator("#btn-calendar").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("christoday-readings-2026-06-15-to-2026-07-12.ics");
  await expect(page.locator("#calendar-status")).toContainText("Downloaded 20 reading dates");
  await expect(more).toHaveAttribute("aria-expanded", "false");
});

test("downloads four weeks of references without private notes or passage text", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("./?d=2026-06-15&tr=ESV", { waitUntil: "domcontentloaded" });
  await page.locator("#journal").fill("PRIVATE CALENDAR SENTINEL");
  await page.locator("#btn-complete").click();
  await openMoreMenu(page);
  await page.locator("#include-share-note").click();
  await expect(page.locator("#include-share-note")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator("#calendar-range")).toContainText("2026-06-15 to 2026-07-12");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const downloadPromise = page.waitForEvent("download");
  await page.locator("#btn-calendar").click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe("christoday-readings-2026-06-15-to-2026-07-12.ics");
  const text = (await readFile(await download.path(), "utf8")).replace(/\r\n /g, "");
  expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(20);
  expect(text).toContain("DTSTART;VALUE=DATE:20260615\r\nDTEND;VALUE=DATE:20260616");
  expect(text).toContain("SUMMARY:ChristoDay: Jude 1:1-25");
  expect(text).toContain("URL:https://alphaeusng.github.io/ChristoDay/?d=2026-06-16&tr=ESV");
  expect(text).not.toContain("PRIVATE CALENDAR SENTINEL");
  expect(text).not.toContain("book 65 chapter");
  expect(text).not.toContain("completed");
  await expect(page.locator("#calendar-status")).toContainText("Downloaded 20 reading dates");
  await expect(page.locator("#journal")).toHaveValue("PRIVATE CALENDAR SENTINEL");
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "true");
  await page.locator("#btn-next").click();
  await openMoreMenu(page);
  await expect(page.locator("#calendar-range")).toContainText("2026-06-16 to 2026-07-13");
  await expect(page.locator("#calendar-status")).toBeHidden();
});

for (const [date, start, end] of [["2026-06-20", "2026-06-20", "2026-07-17"], ["2026-06-01", "2026-06-15", "2026-07-12"]]) {
  test(`downloads calendar from rest or pre-start day ${date}`, async ({ page }) => {
    await page.goto(`./?d=${date}&tr=WEB`, { waitUntil: "domcontentloaded" });
    await openMoreMenu(page);
    await expect(page.locator("#calendar-range")).toContainText(`${start} to ${end}`);
    const downloadPromise = page.waitForEvent("download");
    await page.locator("#btn-calendar").click();
    const download = await downloadPromise;
    const text = (await readFile(await download.path(), "utf8")).replace(/\r\n /g, "");
    expect(text.match(/BEGIN:VEVENT/g)).toHaveLength(20);
    expect(text).not.toContain("DTSTART;VALUE=DATE:20260620");
    expect(text).toContain("&tr=WEB");
  });
}

test("prints a four-week reference checklist without journal or passage text", async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => { window.__checklistPrinted = true; };
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto("./?d=2026-06-15&tr=ESV", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-body")).toContainText("book 65 chapter");
  await page.locator("#journal").fill("PRIVATE CHECKLIST SENTINEL");
  await page.locator("#btn-complete").click();
  await openMoreMenu(page);
  await expect(page.locator("#checklist-range")).toContainText("2026-06-15 to 2026-07-12");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator("#btn-checklist").click();
  await expect.poll(() => page.evaluate(() => window.__checklistPrinted)).toBe(true);
  await page.emulateMedia({ media: "print" });
  const rows = page.locator("#reading-checklist-print .checklist-row");
  await expect(rows).toHaveCount(20);
  const box = rows.first().locator(".checklist-box");
  await expect(box).toHaveText("");
  const boxStyle = await box.evaluate((el) => {
    const style = getComputedStyle(el);
    return { text: el.textContent, border: parseFloat(style.borderTopWidth), height: parseFloat(style.height) };
  });
  expect(boxStyle.text).toBe("");
  expect(boxStyle.border).toBeGreaterThan(0);
  expect(boxStyle.height).toBeGreaterThan(0);
  await expect(rows.first()).toContainText("2026-06-15");
  await expect(rows.first()).toContainText("Monday");
  await expect(rows.first()).toContainText("Jude 1:1-25");
  await expect(page.locator("#reading-checklist-print")).toContainText("Matthew 1:1-17");
  const printed = await page.locator("#reading-checklist-print").innerText();
  expect(printed).not.toContain("PRIVATE CHECKLIST SENTINEL");
  expect(printed).not.toContain("☐");
  expect(printed).not.toContain("book 65 chapter");
  expect(printed).not.toContain("Where does this passage");
  expect(printed).not.toContain("2026-06-20");
  expect(printed).not.toContain("2026-06-21");
  await expect(page.locator("#reading-checklist-print")).toBeVisible();
  await expect(page.locator("#journal")).toBeHidden();
  await expect(page.locator("#passage-body")).toBeHidden();
  await expect(page.locator("#questions")).toBeHidden();
  await expect(page.locator(".more-menu")).toBeHidden();
  const ink = await rows.first().evaluate((el) => {
    const style = getComputedStyle(el);
    const sheet = getComputedStyle(el.closest("#reading-checklist-print"));
    return {
      color: style.color,
      rowBackground: style.backgroundColor,
      sheetBackground: sheet.backgroundColor,
      breakInside: style.breakInside,
    };
  });
  expect(ink.color).toBe("rgb(0, 0, 0)");
  expect(ink.sheetBackground).toBe("rgb(255, 255, 255)");
  expect(ink.rowBackground === "rgba(0, 0, 0, 0)" || ink.rowBackground === "transparent").toBe(true);
  expect(ink.breakInside).toBe("avoid");

  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => {
    document.getElementById("reading-checklist-print").replaceChildren();
    window.dispatchEvent(new Event("beforeprint"));
  });
  await expect(page.locator("#reading-checklist-print .checklist-row")).toHaveCount(20);
  for (const [date, start, end] of [["2026-06-20", "2026-06-20", "2026-07-17"], ["2026-06-01", "2026-06-15", "2026-07-12"]]) {
    await page.goto(`./?d=${date}&tr=WEB`, { waitUntil: "domcontentloaded" });
    await openMoreMenu(page);
    await expect(page.locator("#checklist-range")).toContainText(`${start} to ${end}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator("#btn-checklist").click();
    await expect.poll(() => page.evaluate(() => window.__checklistPrinted)).toBe(true);
    await page.emulateMedia({ media: "print" });
    await expect(page.locator("#reading-checklist-print .checklist-row")).toHaveCount(20);
    const text = await page.locator("#reading-checklist-print").innerText();
    const rowText = (await page.locator("#reading-checklist-print .checklist-row").allInnerTexts()).join("\n");
    expect(rowText).not.toContain("2026-06-20");
    expect(text).not.toContain("book ");
    if (date === "2026-06-01") expect(text).toContain("Jude 1:1-25");
    await expect(page.locator("#passage-body")).toBeHidden();
    await page.emulateMedia({ media: "screen" });
  }
});

test("incomplete remote tags stay text beside trusted passage and reference markup", async ({ page }) => {
  const tails = [
    'Verse text <i onmouseover="window.__unsafeTail = true"',
    'Verse text <img src=x onerror="window.__unsafeTail = true"',
  ];
  await page.route(/^https:\/\/bolls\.life\//, route => route.fulfill({
    json: Array.from({ length: 120 }, (_, index) => ({
      verse: index + 1,
      text: tails[index] || "Ordinary verse text.",
      comment: index === 0
        ? '<i onmouseover="window.__unsafeCommentTail = true" <a href="/ESV/43/3/16">John 3:16</a>'
        : "",
    })),
  }));
  await page.goto("./?d=2026-06-16&tr=WEB");
  const verses = page.locator("#passage-body .verse");
  await expect(verses).toHaveCount(17);
  for (let index = 0; index < tails.length; index++) {
    await expect(verses.nth(index)).toContainText(tails[index]);
    await verses.nth(index).dispatchEvent("mouseover");
  }
  await expect(page.locator("#passage-body [onmouseover], #passage-body [onerror], #passage-body img")).toHaveCount(0);
  await page.locator("#passage-body .fn-mark").click();
  await expect(page.locator("#ref-popover-body .xref-link")).toHaveText("John 3:16");
  await expect(page.locator("#ref-popover-body")).toContainText('<i onmouseover="window.__unsafeCommentTail = true"');
  await page.locator("#ref-popover-body .xref-link").dispatchEvent("mouseover");
  await expect(page.locator("#ref-popover-body [onmouseover], #ref-popover-body i")).toHaveCount(0);
  expect(await page.evaluate(() => Boolean(window.__unsafeTail || window.__unsafeCommentTail))).toBe(false);
});

test("keyboard reference preview keeps focus and Escape returns to the verse marker", async ({ page }) => {
  await page.route(/^https:\/\/bolls\.life\//, route => route.fulfill({
    json: Array.from({ length: 120 }, (_, index) => ({
      verse: index + 1,
      text: "Passage text.",
      comment: index === 0 ? '<a href="WEB/43/3/16">John 3:16</a>' : "",
    })),
  }));
  await page.goto("./?d=2026-06-16&tr=WEB");
  const marker = page.locator("#passage-body .fn-mark").first();
  const body = page.locator("#ref-popover-body");
  await marker.press("Enter");
  await expect(marker).toBeFocused();
  await page.evaluate(() => {
    ChristoBible.fetchVersePreview = () => new Promise(resolve => {
      window.__finishPreview = () => resolve({ label: "John 3:16", translation: "WEB", text: "Preview text." });
    });
  });
  await body.locator(".xref-link").press("Enter");
  await expect(body).toContainText("Loading");
  await expect(body).toBeFocused();
  await page.evaluate(() => window.__finishPreview());
  await expect(body).toHaveText("Preview text.");
  await expect(body).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#ref-popover")).toBeHidden();
  await expect(marker).toBeFocused();
});

test("a superseded cross-reference preview cannot replace newly opened references", async ({ page }) => {
  await page.route(/^https:\/\/bolls\.life\//, route => route.fulfill({
    json: Array.from({ length: 120 }, (_, index) => ({
      verse: index + 1,
      text: `Passage verse ${index + 1}.<br onclick="window.__unsafePassage = true">Remaining text.`,
      comment: index < 2 ? `<i onmouseover="window.__unsafeComment = true">Reference</i><br onclick="window.__unsafeComment = true"><a href="WEB/43/3/16">Reference for verse ${index + 1}</a><a href="javascript:window.__unsafeComment=true">Plain label</a>` : "",
    })),
  }));
  await page.goto("./?d=2026-06-16&tr=WEB");
  await expect(page.locator("#passage-body .fn-mark")).toHaveCount(2);
  await page.locator("#passage-body br").first().dispatchEvent("click");
  expect(await page.evaluate(() => window.__unsafePassage === true)).toBe(false);
  await expect(page.locator("#passage-body [onclick]")).toHaveCount(0);
  await page.evaluate(() => {
    ChristoBible.fetchVersePreview = (_ref, { signal }) => new Promise(resolve => {
      window.__previewSignal = signal;
      window.__finishPreview = () => resolve({ label: "Old preview", translation: "WEB", text: "Stale verse text" });
    });
  });
  const markers = page.locator("#passage-body .fn-mark");
  await markers.first().click();
  const italic = page.locator("#ref-popover-body i");
  await expect(italic).toHaveText("Reference");
  await italic.dispatchEvent("mouseover");
  await page.locator("#ref-popover-body br").dispatchEvent("click");
  expect(await page.evaluate(() => window.__unsafeComment === true)).toBe(false);
  await expect(page.locator("#ref-popover-body [onmouseover], #ref-popover-body [onclick], #ref-popover-body [href]"))
    .toHaveCount(0);
  await expect(page.locator("#ref-popover-body")).toContainText("Plain label");
  await page.locator("#ref-popover .xref-link").click();
  await expect(page.locator("#ref-popover-body")).toContainText("Loading");
  await markers.nth(1).click();
  await expect(page.locator("#ref-popover-title")).toHaveText("Cross references · 1:2");
  await page.evaluate(() => window.__finishPreview());
  await expect(page.locator("#ref-popover-title")).toHaveText("Cross references · 1:2");
  await expect(page.locator("#ref-popover-body")).toContainText("Reference for verse 2");
  expect(await page.evaluate(() => window.__previewSignal.aborted)).toBe(true);
  await page.locator("#ref-popover-close").click();
  await expect(markers.nth(1)).toBeFocused();
});

test("reports a calendar download failure without affecting the reading", async ({ page }) => {
  await page.goto("./?d=2026-06-16", { waitUntil: "domcontentloaded" });
  await openMoreMenu(page);
  await page.evaluate(() => { URL.createObjectURL = () => { throw new Error("blocked download"); }; });
  await page.locator("#btn-calendar").click();
  await expect(page.locator("#calendar-status")).toContainText("Could not download a calendar");
  await expect(page.locator("#passage-ref")).toHaveText("Matthew 1:1-17");
  await expect(page.locator("#fatal")).toBeHidden();
});

for (const width of [320, 375, 768, 1280]) for (const textScale of [1, 2]) {
  test(`reflows reader controls and long references at ${width}px and ${textScale * 100}% text`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.route(/^https:\/\/bolls\.life\//, (route) => route.fulfill({
      json: Array.from({ length: 120 }, (_, index) => ({
        verse: index + 1,
        text: "A passage with words that wrap naturally in the reader.",
        comment: index === 0 ? `<p>${"Cross reference explanation. ".repeat(100)}End of reference.</p>` : "",
      })),
    }));
    await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#passage-body .fn-mark")).toBeVisible();
    await page.evaluate((scale) => {
      document.documentElement.style.fontSize = `${scale * 100}%`;
      document.documentElement.style.scrollBehavior = "auto";
      for (const id of ["journal-history", "weekly-catch-up"]) document.getElementById(id).open = true;
      document.getElementById("btn-more").click();
    }, textScale);
    await page.locator("#journal").fill("A long journal entry: " + "averylongunbrokenword".repeat(20));
    const geometry = await page.evaluate(() => {
      const visible = (el) => !!el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
      const controls = [...document.querySelectorAll("main button, main input:not([type=checkbox]), main select, main summary")]
        .filter((el) => visible(el) && !el.matches(".vnum, .fn-mark, .xref-link"));
      return {
        overflow: document.documentElement.scrollWidth - innerWidth,
        outside: controls.filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.left < -1 || rect.right > innerWidth + 1;
        }).map((el) => el.id || el.className),
        undersized: controls.filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width < 24 || rect.height < 24;
        }).map((el) => el.id || el.className),
        searchFont: parseFloat(getComputedStyle(document.getElementById("history-query")).fontSize),
      };
    });
    expect(geometry.overflow).toBeLessThanOrEqual(1);
    expect(geometry.outside).toEqual([]);
    expect(geometry.undersized).toEqual([]);
    expect(geometry.searchFont).toBeGreaterThanOrEqual(13 * textScale);
    if ((await page.locator("#btn-more").getAttribute("aria-expanded")) === "true") {
      await page.locator("#btn-more").click();
    }

    await page.locator("#passage-body .fn-mark").click();
    const popover = page.locator("#ref-popover");
    await expect(popover).toBeVisible();
    const referenceGeometry = await popover.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const close = document.getElementById("ref-popover-close").getBoundingClientRect();
      const body = document.getElementById("ref-popover-body");
      return {
        top: rect.top, bottom: rect.bottom, right: rect.right,
        closeInside: close.left >= rect.left && close.right <= rect.right && close.bottom <= rect.bottom,
        scrollable: body.scrollHeight > body.clientHeight && body.clientHeight > 0,
      };
    });
    expect(referenceGeometry.top).toBeGreaterThanOrEqual(0);
    expect(referenceGeometry.bottom).toBeLessThanOrEqual(800);
    expect(referenceGeometry.right).toBeLessThanOrEqual(width);
    expect(referenceGeometry.closeInside).toBe(true);
    expect(referenceGeometry.scrollable).toBe(true);
    await page.locator("#ref-popover-body").focus();
    await page.locator("#ref-popover-body").press("End");
    await expect.poll(() => page.locator("#ref-popover-body").evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    await page.locator("#ref-popover-close").click();
    await expect(popover).toBeHidden();
    await expect(page.locator("#passage-body .fn-mark")).toBeFocused();
  });
}

test("keeps reading tools in More options and leaves shortcuts working", async ({ page }) => {
  await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
  await expect(page.locator("#passage-body")).toContainText("WEB book 40");
  await expect(page.locator(".fold-toggle")).toHaveCount(0);
  await expect(page.locator("#btn-focus")).toBeHidden();
  await expect(page.locator("#btn-copy")).toBeHidden();
  await openMoreMenu(page);
  for (const label of ["Text & share tools", "Offline reading", "Print & calendar"]) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
  }
  for (const id of [
    "btn-focus", "btn-copy", "btn-share", "include-share-note",
    "btn-type-smaller", "btn-type-larger", "btn-leading-tighter", "btn-leading-looser",
    "passage-availability", "btn-save-reading", "btn-checklist", "btn-calendar",
  ]) {
    await expect(page.locator(`#${id}`)).toBeVisible();
  }
  const focus = page.locator("#btn-focus");
  await focus.click();
  await expect(focus).toHaveAttribute("aria-pressed", "true");
  await expect(focus).toHaveAccessibleName("Exit focus");
  await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(".stats")).toBeHidden();
  const note = page.locator("#include-share-note");
  await note.click();
  await expect(note).toHaveAttribute("aria-pressed", "true");
  await expect(note).toHaveAccessibleName("Include my note: on");
  await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "true");
  await page.locator("#btn-leading-looser").click();
  await expect(page.locator("html")).toHaveAttribute("data-line-spacing", "open");
  await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(page.locator("#btn-more")).toBeFocused();
  await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("+");
  await expect(page.locator("html")).toHaveAttribute("data-passage-size", "lg");
  await expect(page.locator("#btn-more")).toBeFocused();
  await openMoreMenu(page);
  await expect(page.locator("#btn-type-larger")).toBeDisabled();
  await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "true");
});

test("icon options expose names, quiet styles, and keyboard tooltips", async ({ page }) => {
  await page.goto("./?d=2026-06-16&tr=ESV");
  const listen = page.locator("#btn-listen");
  const complete = page.getByRole("button", { name: "Mark complete", exact: true });
  await expect(listen).toBeEnabled();
  await expect(complete).toBeVisible();
  const metrics = await listen.evaluate((el) => {
    const style = getComputedStyle(el);
    const svg = el.querySelector("svg").getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      borderTopWidth: style.borderTopWidth,
      background: style.backgroundColor,
      color: style.color,
      svgWidth: svg.width,
      svgHeight: svg.height,
    };
  });
  expect(metrics).toMatchObject({
    width: 32,
    height: 32,
    borderTopWidth: "0px",
    background: "rgba(0, 0, 0, 0)",
    color: "rgb(148, 163, 184)",
    svgWidth: 18,
    svgHeight: 18,
  });
  await listen.hover();
  await expect.poll(() => listen.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgba(148, 163, 184, 0.12)");
  await expect.poll(() => listen.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(232, 238, 248)");
  const idle = await complete.evaluate((el) => {
    const style = getComputedStyle(el);
    const rect = el.getBoundingClientRect();
    return {
      width: rect.width,
      height: rect.height,
      borderTopWidth: style.borderTopWidth,
      borderTopStyle: style.borderTopStyle,
      background: style.backgroundColor,
      color: style.color,
    };
  });
  expect(idle).toMatchObject({
    width: 32,
    height: 32,
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    background: "rgba(0, 0, 0, 0)",
    color: "rgb(201, 162, 39)",
  });
  await complete.click();
  const done = page.getByRole("button", { name: "Completed", exact: true });
  await expect(done).toHaveAttribute("data-tip", "Completed");
  await expect(done).toHaveAttribute("aria-pressed", "true");
  await expect(done).toHaveClass(/is-done/);
  await expect.poll(() => done.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(201, 162, 39)");
  await expect.poll(() => done.evaluate((el) => getComputedStyle(el).color)).toBe("rgb(24, 21, 13)");
  await openMoreMenu(page);
  const note = page.locator("#include-share-note");
  await expect(note).toHaveAccessibleName("Include my note: off");
  await note.click();
  await expect(note).toHaveAccessibleName("Include my note: on");
  await expect(note.locator(".menu-item-label")).toHaveText("Include my note: on");
  await expect(page.locator("#btn-more")).toHaveAttribute("aria-expanded", "true");
  for (const button of await page.locator("#reading-panel .icon-button").all()) {
    await expect(button).toHaveAttribute("aria-label", /.+/);
    await expect(button.locator("svg[aria-hidden='true']")).toHaveCount(1);
    await expect(button).toHaveText("");
  }
  await page.locator("#btn-complete").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(listen).toBeFocused();
  expect(await listen.evaluate((el) => getComputedStyle(el, "::after").opacity)).toBe("1");
  expect(await listen.evaluate((el) => getComputedStyle(el, "::after").content)).toContain("Listen");
});

test("touch icon labels appear on press and expire after tap", async ({ browser }) => {
  const context = await browser.newContext({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 },
    baseURL: test.info().project.use.baseURL,
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  await page.route(/^https:\/\//, (route) => route.fulfill({ status: 200, body: "" }));
  await page.goto("./?d=2026-06-16&tr=ESV");
  const listen = page.locator("#btn-listen");
  const more = page.locator("#btn-more");
  await expect(listen).toBeEnabled();
  await expect(listen).toHaveAccessibleName("Listen");
  await expect(more).toHaveAccessibleName("More options");
  await listen.dispatchEvent("pointerdown", { pointerType: "touch" });
  await expect(listen).toHaveClass(/show-tip/);
  await more.dispatchEvent("pointerdown", { pointerType: "touch" });
  await expect(more).toHaveClass(/show-tip/);
  await more.tap();
  await expect(more).toHaveAttribute("aria-expanded", "true");
  await expect(more).not.toHaveClass(/show-tip/, { timeout: 2500 });
  await context.close();
});

for (const width of [1366, 390]) {
  test(`reading badge and icon buttons stay on one line at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("./?d=2026-06-16&tr=WEB", { waitUntil: "domcontentloaded" });
    await expect(page.locator("#passage-body")).toContainText("WEB book 40");
    await expect(page.locator(".fold-toggle")).toHaveCount(0);
    await expect(page.locator("#btn-focus")).toBeHidden();
    await expect(page.locator("#btn-copy")).toBeHidden();
    const assertRow = async () => {
      const row = await page.evaluate(() => {
        const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
        const box = (el) => {
          const rect = el.getBoundingClientRect();
          return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left };
        };
        const head = document.querySelector("#reading-panel .card-head");
        const buttons = ["btn-listen", "btn-complete", "btn-more"].map((id) => document.getElementById(id)).filter(visible);
        return {
          head: box(head),
          badge: box(document.getElementById("book-badge")),
          buttons: buttons.map((button) => ({ id: button.id, ...box(button) })),
        };
      });
      expect(row.buttons.map((button) => button.id)).toEqual(["btn-listen", "btn-complete", "btn-more"]);
      expect(row.head.bottom - row.head.top).toBeLessThan(56);
      const badgeMid = (row.badge.top + row.badge.bottom) / 2;
      const buttonMid = (row.buttons[0].top + row.buttons[0].bottom) / 2;
      expect(Math.abs(badgeMid - buttonMid)).toBeLessThan(8);
      expect(row.badge.left).toBeGreaterThanOrEqual(-1);
      expect(row.badge.right).toBeLessThanOrEqual(row.buttons[0].left + 1);
      for (const button of row.buttons) {
        expect(Math.abs(button.top - row.buttons[0].top)).toBeLessThan(1);
        expect(button.left).toBeGreaterThanOrEqual(-1);
        expect(button.right).toBeLessThanOrEqual(width + 1);
        expect(button.top).toBeGreaterThanOrEqual(row.head.top - 1);
        expect(button.bottom).toBeLessThanOrEqual(row.head.bottom + 1);
      }
      for (let index = 1; index < row.buttons.length; index += 1) {
        expect(row.buttons[index].left).toBeGreaterThanOrEqual(row.buttons[index - 1].right - 1);
      }
    };
    await assertRow();
    await openMoreMenu(page);
    await expect(page.locator("#btn-focus")).toBeVisible();
    await expect(page.locator("#btn-copy")).toBeVisible();
    await expect(page.getByText("Text & share tools", { exact: true })).toBeVisible();
    await expect(page.getByText("Offline reading", { exact: true })).toBeVisible();
    await expect(page.getByText("Print & calendar", { exact: true })).toBeVisible();
    await assertRow();
  });
}

test("more options icon button shows its tooltip on hover and focus", async ({ page }) => {
  await page.goto("./?d=2026-06-15");
  const more = page.locator("#btn-more");
  await expect(more).toHaveAttribute("aria-label", "More options");
  await expect(more).toHaveAttribute("data-tip", "More options");
  await expect(more).toHaveAttribute("aria-expanded", "false");
  const tipOpacity = () => more.evaluate((el) => getComputedStyle(el, "::after").opacity);
  await page.mouse.move(0, 0);
  await expect.poll(tipOpacity).toBe("0");
  await more.hover();
  await expect.poll(tipOpacity).toBe("1");
  expect(await more.evaluate((el) => getComputedStyle(el, "::after").content)).toContain("More options");
  await page.mouse.move(0, 0);
  await expect.poll(tipOpacity).toBe("0");
  await page.locator("#btn-next").focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await more.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(more).toBeFocused();
  await expect.poll(tipOpacity).toBe("1");
});


test("overflow actions and Tab keep keyboard focus outside hidden content", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async () => { throw new Error("clipboard unavailable"); },
    } });
    document.execCommand = () => true;
  });
  await page.goto("./?d=2026-06-16&tr=ESV");
  const trigger = page.locator("#btn-more");
  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("#btn-focus")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.locator("#more-menu-list")).toBeHidden();
  expect(await page.evaluate(() => document.activeElement !== document.body
    && !document.activeElement.closest("[hidden]"))).toBe(true);
  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator("#more-menu-list")).toBeHidden();
  await expect(page.locator("#btn-complete")).toBeFocused();
  await trigger.click();
  await page.locator("#btn-copy").click();
  await expect(page.locator("#more-menu-list")).toBeHidden();
  await expect(trigger).toBeFocused();
  await page.evaluate(() => { document.execCommand = () => { throw new Error("copy denied"); }; });
  await trigger.click();
  await page.locator("#btn-copy").click();
  await expect(page.locator("#action-status")).toHaveText("Could not copy passage.");
  await expect(trigger).toBeFocused();
  await expect(page.locator("textarea")).toHaveCount(1);
});

test("icon buttons retain visible stroked SVGs at desktop width", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 900 });
  await page.goto("./?d=2026-06-16");
  await expect(page.locator("#passage-body")).toContainText("WEB book 40");
  for (const id of ["btn-prev", "btn-next", "btn-listen", "btn-complete", "btn-more"]) {
    const svg = page.locator(`#${id} svg`);
    await expect(svg).toBeVisible();
    const box = await svg.boundingBox();
    expect(box.width).toBeGreaterThan(0);
    expect(box.height).toBeGreaterThan(0);
    expect(await svg.evaluate((el) => getComputedStyle(el).stroke)).not.toBe("none");
  }
});

test("translation notices stay out of Scripture and offer a translation switch", async ({ page }) => {
  await page.route(/bolls\.life\/get-(?:text|chapter)\/WEB\//, (route) => route.fulfill({
    contentType: "application/json", body: JSON.stringify([{ verse: 1, text: "Biblica, Inc. has prohibited me from serving this for financial profit" }]),
  }));
  await page.goto("./?d=2026-06-16");
  await expect(page.locator("#passage-status")).toContainText("This translation isn't available right now. Try another translation.");
  await expect(page.locator("#passage-body")).not.toContainText("Biblica");
  await page.getByRole("button", { name: "Choose translation" }).click();
  await expect(page.locator("#translation")).toBeFocused();
  await page.locator("#translation").selectOption("ESV");
  await expect(page.locator("#passage-body")).toContainText("ESV book 40");
});


test("reading shortcuts preserve browser chords, composition, editable and consumed keys", async ({ page }) => {
  await page.goto("./?date=2026-06-16", { waitUntil: "domcontentloaded" });
  await page.locator("#date-pick").fill("2026-06-16");
  await page.locator("#date-pick").dispatchEvent("change");
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "false");
  const initialSize = await page.locator("#passage-body").evaluate(node => getComputedStyle(node).fontSize);
  const prevented = await page.evaluate(() => {
    const results = [];
    const send = (key, options = {}, target = document.body) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
      target.dispatchEvent(event);
      results.push(event.defaultPrevented);
    };
    for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) {
      for (const key of ['c', 't', 'ArrowRight', '-', '+']) send(key, { [modifier]: true });
    }
    send('c', { isComposing: true });
    send('c', { keyCode: 229 });
    const handled = new KeyboardEvent('keydown', { key: 'c', bubbles: true, cancelable: true });
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    editable.innerHTML = '<span>Private draft</span>';
    document.body.append(editable);
    send('c', {}, editable.firstChild);
    editable.remove();
    return results;
  });
  expect(prevented.every(value => value === false)).toBe(true);
  await expect(page.locator("#date-pick")).toHaveValue("2026-06-16");
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#passage-body")).toHaveCSS("font-size", initialSize);
  await page.locator('body').click({ position: { x: 2, y: 2 } });
  await page.keyboard.press('c');
  await expect(page.locator("#btn-complete")).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press('ArrowRight');
  await expect(page.locator("#date-pick")).toHaveValue("2026-06-17");
});


test('More preserves browser chords and composition navigation', async ({ page }) => {
  await page.goto('./?d=2026-06-16&tr=ESV');
  const trigger = page.locator('#btn-more');
  const menu = page.locator('#more-menu-list');
  const variants = [{ ctrlKey: true }, { metaKey: true }, { altKey: true },
    { isComposing: true }, { keyCode: 229 }, { consumed: true }];
  for (const open of [false, true]) {
    await trigger.focus();
    if (open) await page.keyboard.press('ArrowDown');
    const focused = await page.evaluate(() => document.activeElement.id);
    for (const variant of variants) {
      for (const key of ['ArrowDown', 'ArrowUp', 'Escape', 'Tab']) {
        const prevented = await page.evaluate(({ variant, key }) => {
          const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...variant });
          if (variant.consumed) event.preventDefault();
          document.activeElement.dispatchEvent(event);
          return event.defaultPrevented;
        }, { variant, key });
        expect(prevented).toBe(Boolean(variant.consumed));
        expect(await page.evaluate(() => document.activeElement.id)).toBe(focused);
        await expect(trigger).toHaveAttribute('aria-expanded', String(open));
      }
    }
    if (open) {
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
      await expect(trigger).toBeFocused();
    }
  }
});

test("two tabs retain both notes and offline readings until a journal restore replaces history", async ({ page, context }) => {
  const other = await context.newPage();
  await mockExternalRequests(other);
  const tabs = [[page, "2026-12-31"], [other, "2026-12-28"]];
  for (const [tab, date] of tabs) {
    await tab.goto(`./?d=${date}&tr=WEB`);
    await expect(tab.locator("#passage-body")).toContainText("WEB book");
  }
  for (const [tab, date] of tabs) {
    await tab.locator("#journal").fill(`Note for ${date}`);
    await openMoreMenu(tab);
    await tab.locator("#btn-save-reading").click();
    await expect(tab.locator("#action-status")).toContainText("Saved this WEB");
  }
  for (const [tab, date] of tabs) {
    await tab.reload();
    await expect(tab.locator("#journal")).toHaveValue(`Note for ${date}`);
    await openMoreMenu(tab);
    await expect(tab.locator("#btn-remove-reading")).toBeVisible();
    await expect(tab.locator("#passage-availability")).toContainText("2 of 30");
  }
  // Each tab still sees both copies. The second removal must not revive the first.
  await other.locator("#btn-remove-reading").click();
  await page.locator("#btn-remove-reading").click();
  expect(await page.evaluate(() => Object.keys(ChristoReadings.load().items))).toEqual([]);

  // This entry is absent from the restoring tab's base, so a merge would retain it.
  await other.goto("./?d=2026-06-17&tr=WEB");
  await other.locator("#journal").fill("Only in the other tab");
  expect(await page.evaluate(() => ChristoState.loadState().days["2026-06-17"].journal))
    .toBe("Only in the other tab");
  await openMoreMenu(page);
  const backup = await page.evaluate(() => {
    const state = ChristoState.defaultState();
    ChristoState.ensureDay(state, "2026-06-16").journal = "From backup";
    return ChristoState.createBackup(state);
  });
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#backup-file").setInputFiles({
    name: "restore.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(page.locator("#backup-status")).toHaveText("Backup restored.");
  await page.reload();
  expect(await page.evaluate(() => ChristoState.loadState())).toEqual(backup.state);
});

test("pending restore exports and retries preserve later saves from another tab", async ({ page, context }) => {
  await page.goto("./?d=2026-06-16&tr=WEB");
  await expect(page.locator("#passage-body")).toContainText("WEB book");
  const other = await context.newPage();
  await mockExternalRequests(other);
  await other.goto("./?d=2026-12-29&tr=WEB");
  await other.locator("#journal").fill("Before confirmation");

  const backup = await page.evaluate(() => {
    const original = Storage.prototype.setItem;
    window.allowWrites = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function (key, value) {
      if (key === "christoday.v1") throw new DOMException("Denied", "QuotaExceededError");
      return original.call(this, key, value);
    };
    const state = ChristoState.defaultState();
    ChristoState.ensureDay(state, "2026-06-16").journal = "From backup";
    return ChristoState.createBackup(state);
  });
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#backup-file").setInputFiles({
    name: "restore.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(backup)),
  });
  await expect(page.locator("#backup-status")).toContainText("restored for this visit");
  await expect(page.locator("#journal")).toHaveValue("From backup");
  await page.locator("#journal").fill("From backup with an unsaved edit");

  await other.goto("./?d=2026-12-30&tr=WEB");
  await other.locator("#journal").fill("After confirmation");
  const stored = () => page.evaluate(() => ChristoState.loadState());
  const beforeExport = await stored();
  expect(beforeExport.days["2026-12-29"].journal).toBe("Before confirmation");
  expect(beforeExport.days["2026-12-30"].journal).toBe("After confirmation");

  await page.evaluate(() => window.allowWrites());
  const exported = await downloadJournalState(page);
  expect(await stored()).toEqual(beforeExport);
  expect(exported.days["2026-12-29"]).toBeUndefined();
  expect(exported.days["2026-12-30"].journal).toBe("After confirmation");
  expect(exported.days["2026-06-16"].journal).toBe("From backup with an unsaved edit");

  await page.locator("#btn-complete").click();
  const saved = await stored();
  expect(saved.days["2026-12-29"]).toBeUndefined();
  expect(saved.days["2026-12-30"].journal).toBe("After confirmation");
  expect(saved.days["2026-06-16"]).toMatchObject({
    journal: "From backup with an unsaved edit", completed: true,
  });
});
