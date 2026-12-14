// Run with: node --test tests/browser/runtime-error-navigation.test.js

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

import { webFile } from "./compiler-explorer-fixture.js";
import {
  countInputEvents,
  editorState,
  interviewPage,
  replaceCode,
  waitForLocations,
} from "./diagnostic-navigation-fixture.js";
import { launchChromium, startStaticServer } from "./source.js";

let browser = null;
let server = null;
let base = "";

before(async () => {
  browser = await launchChromium();
  if (!browser) return;
  ({ server, base } = await startStaticServer());
});

after(async () => {
  await browser?.close();
  await new Promise((closed) => (server ? server.close(closed) : closed()));
});

// The editor offset where a 1-based line starts.
const lineStart = (code, line) =>
  code
    .split("\n")
    .slice(0, line - 1)
    .reduce((length, text) => length + text.length + 1, 0);

const resultsText = (page) => page.locator("#results-content").innerText();

async function waitForResults(page, text, timeout = 30_000) {
  await page.waitForFunction(
    (expected) =>
      document
        .querySelector("#results-content")
        ?.textContent.includes(expected),
    text,
    { timeout },
  );
}

test("a JavaScript error navigates to the runner's line, never to one its message names", async (t) => {
  const context = await interviewPage(browser, base, t, "javascript");
  if (!context) return;
  const { page, errors } = context;
  try {
    // Line 62 throws a message that names line 99, which the code does not
    // have: only the line the runner named is operable.
    const code = [
      "function canSpellFromTiles(message, tiles) {",
      ...Array.from({ length: 60 }, (_, index) => `  // filler ${index}`),
      '  throw new Error("bad (line 99)");',
      "}",
    ].join("\n");
    await replaceCode(page, code);
    await countInputEvents(page);

    await page.click("#run-tests");
    await waitForLocations(page, 5);
    assert.match(await resultsText(page), /Error: bad \(line 99\) \(line 62\)/);
    assert.equal(await page.locator('[data-diagnostic-line="62"]').count(), 5);
    const button = page.locator("[data-diagnostic-line]").first();
    assert.equal(
      await button.getAttribute("aria-label"),
      "line 62, go to editor line 62",
    );

    await button.focus();
    await page.keyboard.press("Enter");
    await page.evaluate(() => new Promise(requestAnimationFrame));
    const navigated = await editorState(page);
    assert.equal(navigated.start, lineStart(code, 62));
    assert.equal(navigated.end, lineStart(code, 62));
    assert.equal(navigated.focused, true);
    assert.equal(navigated.activeLine, "61");
    assert.ok(navigated.scrolls[0] > 0);
    assert.equal(navigated.value, code);
    assert.equal(navigated.inputEvents, 0);

    // A result from code the editor has moved on from does not move it.
    const changed = `// edited\n${code}`;
    await replaceCode(page, changed);
    const beforeStale = await editorState(page);
    // The first row's button, with the drawer scrolled to its top: the status
    // starts under all five rows, past the drawer's height.
    await page.evaluate(() => {
      document.querySelector("#results-body").scrollTop = 0;
    });
    await button.click();
    assert.equal(
      await page.locator("[data-diagnostic-navigation-status]").textContent(),
      "Code or language has changed. Run tests again to navigate to this location.",
    );
    // Said under the pressed row, in view, with that row still in view and
    // the page where it was.
    assert.deepEqual(
      await page.evaluate(() => {
        const drawer = document.querySelector("#results-body");
        const status = document.querySelector(
          "[data-diagnostic-navigation-status]",
        );
        const pressed = document.querySelector("[data-diagnostic-line]");
        const within = (node) => {
          const box = node.getBoundingClientRect();
          const view = drawer.getBoundingClientRect();
          return box.top >= view.top && box.bottom <= view.bottom;
        };
        return {
          underPressed:
            status.previousElementSibling === pressed.closest("pre"),
          statusShown: within(status),
          pressedShown: within(pressed),
          pageTop: document.scrollingElement.scrollTop,
        };
      }),
      {
        underPressed: true,
        statusShown: true,
        pressedShown: true,
        pageTop: 0,
      },
    );
    const afterStale = await editorState(page);
    assert.equal(afterStale.value, changed);
    assert.equal(afterStale.start, beforeStale.start);
    assert.equal(afterStale.end, beforeStale.end);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("a thrown message that only reads like a location stays text", async (t) => {
  const context = await interviewPage(browser, base, t, "javascript");
  if (!context) return;
  const { page, errors } = context;
  try {
    // A thrown string has no stack, so the runner names no line. Line 99 is
    // not one of the code's three; line 2 is, so only a page that took the
    // line from the text would make that one a button.
    for (const message of ["bad (line 99)", "bad (line 2)"]) {
      await replaceCode(
        page,
        `function canSpellFromTiles(message, tiles) {\n  throw "${message}";\n}`,
      );
      await page.click("#run-tests");
      await waitForResults(page, message);
      assert.equal(await page.locator("[data-diagnostic-line]").count(), 0);
    }
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test("a JavaScript setup error navigates to its line", async (t) => {
  const context = await interviewPage(browser, base, t, "javascript");
  if (!context) return;
  const { page, errors } = context;
  try {
    const code =
      "function canSpellFromTiles(message, tiles) {\n  return true;\n}\nundefinedName;";
    await replaceCode(page, code);
    await page.click("#run-tests");
    await waitForLocations(page, 1);
    assert.match(
      await resultsText(page),
      /ReferenceError: undefinedName is not defined \(line 4\)/,
    );
    await page
      .getByRole("button", { name: "line 4, go to editor line 4" })
      .click();
    const navigated = await editorState(page);
    assert.equal(navigated.start, lineStart(code, 4));
    assert.equal(navigated.focused, true);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test(
  "a Python error navigates to the driver's line in a case and in setup",
  {
    // Pyodide comes from scripts/fetch-vendor.sh, which the gate runs first.
    skip: existsSync(webFile("vendor/pyodide/pyodide.asm.wasm"))
      ? false
      : "Pyodide is not vendored",
  },
  async (t) => {
    const context = await interviewPage(browser, base, t, "python");
    if (!context) return;
    const { page, errors } = context;
    try {
      const code = [
        "class Solution:",
        "    def canSpellFromTiles(self, message, tiles):",
        "        return helper()",
        "",
        "def helper():",
        '    raise ValueError("bad (line 99)")',
      ].join("\n");
      await replaceCode(page, code);
      await page.click("#run-tests");
      // The first run starts the Python runtime, which takes its own time.
      await waitForResults(page, "(line 6, in helper)", 120_000);
      assert.match(
        await resultsText(page),
        /ValueError: bad \(line 99\) \(line 6, in helper\)/,
      );
      assert.equal(await page.locator('[data-diagnostic-line="6"]').count(), 5);
      assert.equal(await page.locator("[data-diagnostic-line]").count(), 5);
      await page.locator("[data-diagnostic-line]").first().click();
      assert.equal((await editorState(page)).start, lineStart(code, 6));

      const broken =
        "class Solution:\n    def canSpellFromTiles(self, message, tiles)\n        return True";
      await replaceCode(page, broken);
      await page.click("#run-tests");
      await waitForLocations(page, 1);
      assert.match(await resultsText(page), /SyntaxError: .* \(line 2\)/);
      await page.locator('[data-diagnostic-line="2"]').click();
      assert.equal((await editorState(page)).start, lineStart(broken, 2));
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  },
);
