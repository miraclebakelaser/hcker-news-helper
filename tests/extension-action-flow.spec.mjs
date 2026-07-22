import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { chromium, expect, test } from "@playwright/test";

const repoPath = path.resolve(import.meta.dirname, "..");
const extensionPath = path.resolve(repoPath, ".output/chrome-mv3-dev");

test.beforeAll(() => {
  execFileSync("bunx", ["wxt", "build", "--mode", "development"], {
    cwd: repoPath,
    env: {
      ...process.env,
      TMPDIR: path.resolve(repoPath, ".tmp"),
    },
    stdio: "ignore",
  });
});

function html(body) {
  return { body, contentType: "text/html" };
}

async function withExtensionContext(run) {
  const userDataDir = await mkdtemp(path.join(tmpdir(), "hcker-helper-e2e-"));
  const context = await chromium.launchPersistentContext(userDataDir, {
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
    ],
    headless: false,
  });

  try {
    await run(context);
  } finally {
    await context.close();
    await rm(userDataDir, { force: true, recursive: true });
  }
}

test("loads the extension and completes a hcker action through Hacker News", async () => {
  await withExtensionContext(async (context) => {
    const hnRequests = [];

    await context.route("http://localhost:5173/action", (route) => {
      route.fulfill(
        html(`
          <!doctype html>
          <html>
            <body>
              <main>
                <button data-hn-action="upvote-story" data-hn-story-id="123">host label</button>
              </main>
            </body>
          </html>
        `)
      );
    });

    await context.route("https://news.ycombinator.com/item?id=123", (route) => {
      hnRequests.push(route.request().url());
      route.fulfill(
        html(
          `<main><a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a></main>`
        )
      );
    });

    await context.route(
      "https://news.ycombinator.com/vote?id=123&how=up&auth=abc",
      (route) => {
        hnRequests.push(route.request().url());
        route.fulfill(
          html(
            `<main><a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a></main>`
          )
        );
      }
    );

    const page = await context.newPage();
    await page.goto("http://localhost:5173/action");

    await expect(page.locator("html")).toHaveClass(
      /hcker-news-helper-installed/
    );

    const upvote = page.locator('[data-hn-action="upvote-story"]');
    await expect(upvote).toHaveAttribute("data-hn-helper-owned", "true");
    await expect(upvote).toHaveAttribute("aria-label", "upvote");
    await expect(upvote).toHaveText("host label");

    await upvote.click();

    await expect(upvote).toBeHidden();
    expect(hnRequests).toEqual([
      "https://news.ycombinator.com/item?id=123",
      "https://news.ycombinator.com/vote?id=123&how=up&auth=abc",
    ]);
  });
});

test("uses an open Hacker News tab when background fetch is logged out", async () => {
  await withExtensionContext(async (context) => {
    const hnRequests = [];
    let itemFetchCount = 0;

    await context.route("https://news.ycombinator.com/", (route) => {
      route.fulfill(
        html(`
          <!doctype html>
          <html>
            <body>
              <span class="pagetop"><a href="user?id=pg">pg</a></span>
            </body>
          </html>
        `)
      );
    });

    await context.route("https://news.ycombinator.com/item?id=456", (route) => {
      itemFetchCount += 1;
      hnRequests.push(route.request().url());
      route.fulfill(
        html(
          itemFetchCount === 1
            ? `<main><a href="login?goto=news">login</a></main>`
            : `<main><a href="vote?id=456&amp;how=up&amp;auth=bridge">upvote</a></main>`
        )
      );
    });

    await context.route(
      "https://news.ycombinator.com/vote?id=456&how=up&auth=bridge",
      (route) => {
        hnRequests.push(route.request().url());
        route.fulfill(
          html(
            `<main><a href="vote?id=456&amp;how=un&amp;auth=bridge">unvote</a></main>`
          )
        );
      }
    );

    await context.route("http://localhost:5173/fallback", (route) => {
      route.fulfill(
        html(`
          <!doctype html>
          <html>
            <body>
              <main>
                <button data-hn-action="upvote-story" data-hn-story-id="456">upvote</button>
              </main>
            </body>
          </html>
        `)
      );
    });

    const hnPage = await context.newPage();
    await hnPage.goto("https://news.ycombinator.com/");
    await expect(hnPage.locator(".pagetop")).toContainText("pg");

    const page = await context.newPage();
    await page.goto("http://localhost:5173/fallback");

    const upvote = page.locator('[data-hn-action="upvote-story"]');
    await expect(upvote).toHaveAttribute("data-hn-helper-owned", "true");

    await upvote.click();

    await expect(upvote).toBeHidden();
    expect(hnRequests).toEqual([
      "https://news.ycombinator.com/item?id=456",
      "https://news.ycombinator.com/item?id=456",
      "https://news.ycombinator.com/vote?id=456&how=up&auth=bridge",
    ]);
    await hnPage.close();
  });
});

test("keeps a hcker reply draft when Hacker News rejects it", async () => {
  await withExtensionContext(async (context) => {
    let postedBody = null;

    await context.route("http://localhost:5173/reply", (route) => {
      route.fulfill(
        html(`
          <!doctype html>
          <html>
            <body>
              <main>
                <a data-hn-reply-toggle aria-expanded="true">reply</a>
                <section data-hn-reply-composer aria-hidden="false">
                  <textarea></textarea>
                  <button data-hn-action="reply-comment-submit" data-hn-comment-id="789">Send</button>
                  <button data-hn-reply-cancel>Cancel</button>
                </section>
              </main>
            </body>
          </html>
        `)
      );
    });

    await context.route(
      "https://news.ycombinator.com/reply?id=789",
      (route) => {
        route.fulfill(
          html(`
            <form action="comment">
              <input type="hidden" name="parent" value="789">
              <input type="hidden" name="goto" value="item?id=789">
              <input type="hidden" name="hmac" value="reply-hmac">
              <textarea name="text"></textarea>
            </form>
          `)
        );
      }
    );

    await context.route("https://news.ycombinator.com/comment", (route) => {
      postedBody = new URLSearchParams(route.request().postData() ?? "");
      return route.fulfill(
        html(`<main>Please slow down before posting another comment.</main>`)
      );
    });

    const page = await context.newPage();
    await page.goto("http://localhost:5173/reply");

    await page.locator("textarea").fill("reply body from hcker");
    await page.locator('[data-hn-action="reply-comment-submit"]').click();

    const composer = page.locator("[data-hn-reply-composer]");
    await expect(composer).not.toHaveAttribute(
      "data-hn-reply-submitting",
      "true"
    );
    await expect(composer).toBeVisible();
    await expect(composer).toHaveAttribute("aria-hidden", "false");
    await expect(page.locator("[data-hn-reply-toggle]")).toHaveAttribute(
      "aria-expanded",
      "true"
    );
    await expect(page.locator("textarea")).toHaveValue("reply body from hcker");
    await expect(page.locator(".hn-helper-notice-alert")).toHaveText(
      "Hacker News did not accept that reply. Check the text and try again."
    );

    expect(postedBody?.get("parent")).toBe("789");
    expect(postedBody?.get("goto")).toBe("item?id=789");
    expect(postedBody?.get("hmac")).toBe("reply-hmac");
    expect(postedBody?.get("text")).toBe("reply body from hcker");
  });
});
