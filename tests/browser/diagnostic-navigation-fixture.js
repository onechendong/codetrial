// The interview page and editor probes shared by the tests that navigate from
// an error location to the editor: compiler diagnostics and runtime errors.

import assert from "node:assert/strict";

import { closeSetupCheck, fakeLiveKit } from "./source.js";

export async function interviewPage(
  browser,
  base,
  t,
  language,
  problem = "marquee-letter-tiles",
  { connected = false } = {},
) {
  if (!browser) {
    t.skip("playwright chromium unavailable");
    return null;
  }
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  if (connected) {
    await page.addInitScript(fakeLiveKit({ startupReady: true }));
    await page.route("**/vendor/livekit-client.js", (route) =>
      route.fulfill({ contentType: "text/javascript", body: "" }),
    );
    await page.route("**/api/token", (route) =>
      route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          serverUrl: "wss://fake.invalid",
          token: "token",
          durationMin: 10,
        }),
      }),
    );
  }
  await page.goto(
    `${base}/interview.html?problem=${problem}&language=${language}`,
    { waitUntil: "domcontentloaded" },
  );
  // The first judge case's input, shown once the page has loaded the judge,
  // is the readiness signal. This wait has timed out at Playwright's 30 s
  // default on a busy gate; 120 s is headroom, not a measured load time.
  await page.waitForFunction(
    () => document.querySelector("#candidate-case-input").placeholder !== "",
    undefined,
    { timeout: 120_000 },
  );
  if (connected) {
    await page.getByRole("button", { name: "Play test tone" }).click();
    await page.getByRole("button", { name: "I heard it" }).click();
    await page.waitForFunction(
      () => !document.querySelector("#audio-check-join").disabled,
    );
    await page.click("#audio-check-join");
    await page.waitForFunction(() =>
      (window.__published || []).some((item) => item.topic === "code_update"),
    );
  } else {
    await closeSetupCheck(page);
  }
  assert.equal(await page.locator("#language-select").inputValue(), language);
  return { page, errors };
}

export async function replaceCode(page, code) {
  return page.evaluate((value) => {
    const editor = document.querySelector("#editor");
    const before = editor.value;
    editor.value = value;
    editor.setSelectionRange(value.length, value.length);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    return before;
  }, code);
}

/// Counts the editor's input events from here on, which editorState reports:
/// navigating moves the caret without editing the code.
export const countInputEvents = (page) =>
  page.evaluate(() => {
    const editor = document.querySelector("#editor");
    editor.dataset.navigationInputEvents = "0";
    editor.addEventListener("input", () => {
      editor.dataset.navigationInputEvents = String(
        Number(editor.dataset.navigationInputEvents) + 1,
      );
    });
  });

export const editorState = (page) =>
  page.evaluate(() => {
    const editor = document.querySelector("#editor");
    return {
      value: editor.value,
      start: editor.selectionStart,
      end: editor.selectionEnd,
      focused: document.activeElement === editor,
      activeLine: document
        .querySelector(".editor-stack")
        .style.getPropertyValue("--active-line"),
      scrolls: [
        editor.scrollTop,
        document.querySelector("#editor-highlight").scrollTop,
        document.querySelector("#editor-lines").scrollTop,
      ],
      inputEvents: Number(editor.dataset.navigationInputEvents || 0),
    };
  });

export const codePacketCount = (page) =>
  page.evaluate(
    () =>
      (window.__published || []).filter((item) => item.topic === "code_update")
        .length,
  );

export async function waitForLocations(page, count) {
  await page.waitForFunction(
    (expected) =>
      document.querySelectorAll("[data-diagnostic-line]").length === expected,
    count,
  );
}
