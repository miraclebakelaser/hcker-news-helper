import { afterEach, describe, expect, test, vi } from "vitest";

import { runScript } from "./script-harness";

type BridgeMessage = {
  payload?: unknown;
  type: string;
};

type FetchCall = {
  init?: RequestInit;
  url: string;
};

function response(html: string, url: string, ok = true): Partial<Response> {
  return {
    ok,
    url,
    text: async () => html,
  };
}

function createContentHnChrome() {
  let runtimeListener:
    | ((
        message: BridgeMessage,
        sender: unknown,
        sendResponse: (response: unknown) => void
      ) => boolean | void)
    | null = null;

  const chrome = {
    runtime: {
      onMessage: {
        addListener: vi.fn((listener) => {
          runtimeListener = listener;
        }),
      },
    },
  };

  async function dispatchMessage(message: BridgeMessage) {
    if (!runtimeListener) {
      throw new Error("HN bridge listener was not registered");
    }

    return await new Promise<unknown>((resolve) => {
      runtimeListener?.(message, {}, resolve);
    });
  }

  return {
    chrome,
    dispatchMessage,
  };
}

function createFetch(responses: Array<Partial<Response>>) {
  const calls: FetchCall[] = [];
  const fetchSpy = vi.fn(async (url: string | URL, init?: RequestInit) => {
    calls.push({
      url: String(url),
      init,
    });

    const next = responses.shift();
    if (!next) throw new Error("unexpected fetch");
    return next;
  });

  return {
    calls,
    fetch: fetchSpy as unknown as typeof fetch,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("hn.content.ts", () => {
  test("reports bridge readiness without fetching", async () => {
    const driver = createContentHnChrome();
    const fetchDriver = createFetch([]);
    await runScript("hn.content.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
      url: "https://news.ycombinator.com/",
    });

    await expect(
      driver.dispatchMessage({ type: "HN_HELPER_HN_PAGE_READY" })
    ).resolves.toBe(true);
    expect(fetchDriver.calls).toHaveLength(0);
  });

  test("executes a validated HN action relay in the Hacker News page context", async () => {
    const driver = createContentHnChrome();
    const fetchDriver = createFetch([
      response(
        `
          <span class="pagetop"><a href="user?id=pg">pg</a></span>
          <main><a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a></main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a></main>`,
        "https://news.ycombinator.com/vote?id=123&how=up&auth=abc"
      ),
    ]);
    await runScript("hn.content.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
      url: "https://news.ycombinator.com/item?id=123",
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_HELPER_EXECUTE_IN_HN_PAGE",
        payload: { type: "HN_UPVOTE_ITEM", itemId: 123 },
      })
    ).resolves.toEqual({
      ok: true,
      username: "pg",
    });
    expect(fetchDriver.calls.map((call) => call.url)).toEqual([
      "https://news.ycombinator.com/item?id=123",
      "https://news.ycombinator.com/vote?id=123&how=up&auth=abc",
    ]);
  });

  test("returns the initial HN username with a verified reply", async () => {
    const driver = createContentHnChrome();
    const fetchDriver = createFetch([
      response(
        `
          <span class="pagetop"><a href="user?id=pg">pg</a></span>
          <form action="comment">
            <input name="parent" value="45">
            <input name="hmac" value="abc">
            <textarea name="text"></textarea>
          </form>
        `,
        "https://news.ycombinator.com/reply?id=45"
      ),
      response(
        `<main>Reply posted.</main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("hn.content.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
      url: "https://news.ycombinator.com/item?id=123",
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_HELPER_EXECUTE_IN_HN_PAGE",
        payload: {
          type: "HN_REPLY_COMMENT",
          parentId: 45,
          replyTarget: "comment",
          text: "Thanks for the post",
        },
      })
    ).resolves.toEqual({
      ok: true,
      username: "pg",
    });
    expect(fetchDriver.calls.map((call) => call.url)).toEqual([
      "https://news.ycombinator.com/reply?id=45",
      "https://news.ycombinator.com/comment",
    ]);
  });

  test("rejects invalid HN action relay payloads before fetching", async () => {
    const driver = createContentHnChrome();
    const fetchDriver = createFetch([]);
    await runScript("hn.content.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
      url: "https://news.ycombinator.com/",
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_HELPER_EXECUTE_IN_HN_PAGE",
        payload: { type: "HN_UPVOTE_ITEM", itemId: 0 },
      })
    ).resolves.toEqual({
      ok: false,
      error: "invalid_item_id",
    });
    expect(fetchDriver.calls).toHaveLength(0);
  });

  test("reports the current HN username from the Hacker News page session", async () => {
    const driver = createContentHnChrome();
    const fetchDriver = createFetch([
      response(
        `
          <span class="pagetop"><a href="news">Hacker News</a></span>
          <span class="pagetop">
            <a href="user?id=pg">pg</a> |
            <a href="logout?auth=abc">logout</a>
          </span>
        `,
        "https://news.ycombinator.com/"
      ),
    ]);
    await runScript("hn.content.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
      url: "https://news.ycombinator.com/news",
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_HELPER_GET_CURRENT_USER_IN_HN_PAGE",
      })
    ).resolves.toEqual({
      ok: true,
      username: "pg",
    });
    expect(fetchDriver.calls).toEqual([
      {
        url: "https://news.ycombinator.com/",
        init: {
          credentials: "include",
          cache: "no-store",
        },
      },
    ]);
  });
});
