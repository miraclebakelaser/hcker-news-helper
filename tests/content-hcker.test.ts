import { afterEach, describe, expect, test, vi } from "vitest";

import * as PerformedActions from "../src/lib/performed-actions";
import { flushMicrotasks, runScript } from "./script-harness";

const TEST_USERNAME = "pg";
const TEST_LEDGER_KEY = PerformedActions.storageKeyForAccount(TEST_USERNAME);

interface PendingRuntimeCall {
  payload: unknown;
  respond: (response: unknown, runtimeErrorMessage?: string) => void;
}

function createContentChrome(
  initialStorageState: Record<string, unknown> = {}
) {
  const runtimeCalls: PendingRuntimeCall[] = [];
  let storageChangeListener:
    | ((
        changes: Record<string, { newValue?: unknown }>,
        areaName: string
      ) => void)
    | null = null;

  const chrome = {
    runtime: {
      sendMessage: vi.fn(
        (payload: unknown) =>
          new Promise<unknown>((resolve, reject) => {
            runtimeCalls.push({
              payload,
              respond(response: unknown, runtimeErrorMessage?: string) {
                if (runtimeErrorMessage) {
                  reject(new Error(runtimeErrorMessage));
                  return;
                }
                resolve(response);
              },
            });
          })
      ),
    },
    storage: {
      onChanged: {
        addListener: vi.fn((listener) => {
          storageChangeListener = listener;
        }),
      },
      local: {
        get: vi.fn(async (key: string) => ({
          [key]: initialStorageState[key],
        })),
      },
    },
  };

  return {
    chrome,
    emitStorageChange(
      changes: Record<string, { newValue?: unknown }>,
      areaName = "local"
    ): void {
      storageChangeListener?.(changes, areaName);
    },
    runtimeCalls,
  };
}

function mustQuery<T>(
  root: { querySelector: (selector: string) => unknown },
  selector: string
): T {
  return root.querySelector(selector) as unknown as T;
}

function mustGetById<T>(
  root: { getElementById: (id: string) => unknown },
  id: string
): T {
  return root.getElementById(id) as unknown as T;
}

function getDisplay(
  window: { getComputedStyle: (element: never) => { display: string } },
  element: unknown
): string {
  return window.getComputedStyle(element as never).display;
}

function dispatchClick(
  window: {
    MouseEvent: new (
      type: string,
      init?: { bubbles?: boolean; cancelable?: boolean } | null
    ) => object;
  },
  target: { dispatchEvent: (event: never) => unknown },
  trusted = true
): void {
  const event = new window.MouseEvent("click", {
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, "isTrusted", { value: trusted });
  target.dispatchEvent(event as never);
}

interface HostMessageWindow<MessageEventType extends object> {
  Event: new (type: string) => MessageEventType;
  dispatchEvent: (event: MessageEventType) => boolean;
  location: {
    origin: string;
  };
}

function dispatchHostMessage<MessageEventType extends object>(
  window: HostMessageWindow<MessageEventType>,
  data: Record<string, unknown>
): void {
  const event = new window.Event("message");
  Object.defineProperties(event, {
    data: { value: data },
    origin: { value: window.location.origin },
    source: { value: window },
  });
  window.dispatchEvent(event);
}

async function activateTestAccount<MessageEventType extends object>(
  window: HostMessageWindow<MessageEventType>,
  runtimeCalls: PendingRuntimeCall[]
) {
  dispatchHostMessage(window, {
    source: "hcker.news",
    type: "HCKER_NEWS_HELPER_REQUEST_HN_SESSION",
    requestId: "activate-test-account",
  });
  await flushMicrotasks();

  const sessionCall = runtimeCalls.pop();
  expect(sessionCall?.payload).toEqual({
    type: "HN_HELPER_GET_CURRENT_USER",
  });
  sessionCall?.respond({
    ok: true,
    username: TEST_USERNAME,
    ledgerKey: TEST_LEDGER_KEY,
  });
  await flushMicrotasks();
}

function inlineReplyFixture(text = "Thanks for the post"): string {
  return `
    <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
      <div class="hn-comment-node__actions">
        <a class="hn-comment-node__reply-btn" data-hn-reply-toggle aria-expanded="true">reply</a>
        <div class="hn-comment-node__inline-reply" data-hn-reply-composer data-no-collapse="true" aria-hidden="false">
          <textarea>${text}</textarea>
          <div class="hn-comment-node__inline-reply-actions">
            <button data-hn-action="reply-comment-submit" data-hn-comment-id="45">Send</button>
            <button class="hn-comment-node__inline-reply-cancel" data-hn-reply-cancel>Cancel</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function storyReplyFixture(text = "Top-level thought"): string {
  return `
    <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
      <section data-hn-reply-composer aria-hidden="false">
        <textarea>${text}</textarea>
        <div>
          <button data-hn-action="reply-story-submit" data-hn-story-id="123">Send</button>
          <button class="hn-comment-node__inline-reply-cancel" data-hn-reply-cancel>Cancel</button>
        </div>
      </section>
    </div>
  `;
}

function getInlineReplyParts(document: {
  querySelector: (selector: string) => unknown;
}): {
  cancelButton: HTMLButtonElement;
  replyButton: HTMLElement;
  sendButton: HTMLButtonElement;
  textarea: HTMLTextAreaElement;
  wrapper: HTMLElement;
} {
  const wrapper = mustQuery<HTMLElement>(document, "[data-hn-reply-composer]");

  return {
    wrapper,
    textarea: mustQuery<HTMLTextAreaElement>(wrapper, "textarea"),
    sendButton: mustQuery<HTMLButtonElement>(
      wrapper,
      '[data-hn-action="reply-comment-submit"]'
    ),
    cancelButton: mustQuery<HTMLButtonElement>(
      wrapper,
      "[data-hn-reply-cancel]"
    ),
    replyButton: mustQuery<HTMLElement>(document, "[data-hn-reply-toggle]"),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("hcker.content.ts", () => {
  test("marks the page with installed and story-reply capability classes", async () => {
    const { chrome } = createContentChrome();
    const { document } = await runScript("hcker.content.ts", {
      chrome,
      html: "<main></main>",
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    expect(document.documentElement.classList).toContain(
      "hcker-news-helper-installed"
    );
    expect(document.documentElement.classList).toContain(
      "hcker-news-helper-story-reply-supported"
    );
  });

  test("loads spinner styles for busy helper-owned buttons", async () => {
    const { chrome } = createContentChrome();
    const { document } = await runScript("hcker.content.ts", {
      chrome,
      html: "<main></main>",
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    const styles = [...document.querySelectorAll("style")]
      .map((style) => style.textContent ?? "")
      .join("\n");

    expect(styles).toContain(
      'button[data-hn-helper-owned="true"][aria-busy="true"]::before'
    );
    expect(styles).toContain(".hn-helper-pending-spinner");
    expect(styles).toContain("@keyframes hn-helper-pending-spinner");
  });

  test("answers host HN session requests from the extension runtime", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { window } = await runScript("hcker.content.ts", {
      chrome,
      url: "https://hcker.news/",
    });
    const postMessageSpy = vi.spyOn(window, "postMessage");

    dispatchHostMessage(window, {
      source: "hcker.news",
      type: "HCKER_NEWS_HELPER_REQUEST_HN_SESSION",
      requestId: "session-1",
    });
    await flushMicrotasks();

    expect(runtimeCalls).toHaveLength(1);
    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_HELPER_GET_CURRENT_USER",
    });

    runtimeCalls[0]?.respond({
      ok: true,
      username: "pg",
      ledgerKey: TEST_LEDGER_KEY,
    });
    await flushMicrotasks();

    expect(postMessageSpy).toHaveBeenCalledWith(
      {
        source: "hcker-news-helper",
        type: "HCKER_NEWS_HELPER_HN_SESSION",
        requestId: "session-1",
        ok: true,
        username: "pg",
      },
      "https://hcker.news"
    );
  });

  test("ignores script-generated action clicks", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button data-hn-action="upvote-story" data-hn-story-id="123">upvote</button>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-story"]'
    );
    dispatchClick(window, upvoteButton, false);
    await flushMicrotasks();

    expect(runtimeCalls).toHaveLength(0);
    expect(chrome.runtime.sendMessage).not.toHaveBeenCalled();
  });

  test("does not hide comment upvote controls when only the story id was previously upvoted", async () => {
    const { chrome, runtimeCalls } = createContentChrome({
      [TEST_LEDGER_KEY]: {
        upvoted: { 222: true },
        downvoted: {},
        flagged: {},
        favorited: {},
        hidden: {},
      },
    });
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button data-hn-action="upvote-story" data-hn-story-id="222">upvote</button>
          <button
            data-hn-action="upvote-comment"
            data-hn-comment-id="111"
            data-hn-story-id="222"
          >upvote</button>
          <span class="hn-comment-node__actions-sep">|</span>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await activateTestAccount(window, runtimeCalls);
    await flushMicrotasks();

    const storyUpvote = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-story"]'
    );
    const commentUpvote = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-comment"]'
    );
    const separator = commentUpvote.nextElementSibling as HTMLElement;

    expect(getDisplay(window, storyUpvote)).toBe("none");
    expect(getDisplay(window, commentUpvote)).not.toBe("none");
    expect(getDisplay(window, separator)).not.toBe("none");
  });

  test("resets the entire action ledger when stored state is malformed", async () => {
    const { chrome, runtimeCalls } = createContentChrome({
      [TEST_LEDGER_KEY]: {
        upvoted: null,
        downvoted: {
          "321": true,
          "456": false,
          "0": true,
          bad: true,
        },
        flagged: "bad",
        favorited: { 777: true },
        hidden: [],
      },
    });
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button data-hn-action="upvote-comment" data-hn-comment-id="321">upvote</button>
          <button data-hn-action="downvote-comment" data-hn-comment-id="321">downvote</button>
          <button data-hn-action="favorite-story" data-hn-story-id="777">favorite</button>
          <button data-hn-action="hide-story" data-hn-story-id="456">hide</button>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await activateTestAccount(window, runtimeCalls);
    await flushMicrotasks();

    const commentUpvote = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-comment"]'
    );
    const commentDownvote = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="downvote-comment"]'
    );
    const favoriteStory = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="favorite-story"]'
    );
    const hideStory = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="hide-story"]'
    );

    expect(getDisplay(window, commentUpvote)).not.toBe("none");
    expect(getDisplay(window, commentDownvote)).not.toBe("none");
    expect(getDisplay(window, favoriteStory)).not.toBe("none");
    expect(getDisplay(window, hideStory)).not.toBe("none");
  });

  test("continues installing action controls when initial storage read fails", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    vi.mocked(chrome.storage.local.get).mockRejectedValueOnce(
      new Error("storage unavailable")
    );
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button data-hn-action="upvote-story" data-hn-story-id="123">upvote</button>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await activateTestAccount(window, runtimeCalls);
    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-story"]'
    );
    expect(upvoteButton.getAttribute("data-hn-helper-owned")).toBe("true");

    dispatchClick(window, upvoteButton);
    await flushMicrotasks();

    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_UPVOTE_ITEM",
      itemId: 123,
    });
  });

  test("tracks successful upvotes and keeps matching controls hidden as the feed rerenders", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button data-hn-action="upvote-story" data-hn-story-id="123">upvote</button>
          <span class="hn-comment-node__actions-sep">|</span>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-story"]'
    );
    const separator = upvoteButton.nextElementSibling as HTMLElement;

    dispatchClick(window, upvoteButton);
    expect(runtimeCalls).toHaveLength(1);
    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_UPVOTE_ITEM",
      itemId: 123,
    });

    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(getDisplay(window, upvoteButton)).toBe("none");
    expect(getDisplay(window, separator)).toBe("none");

    const rerendered = document.createElement("section");
    rerendered.innerHTML = `
      <div>
        <button data-hn-action="upvote-story" data-hn-story-id="123">upvote</button>
        <span class="hn-comment-node__actions-sep">|</span>
      </div>
    `;
    document.body.appendChild(rerendered);
    await flushMicrotasks(10);

    const rerenderedButton = mustQuery<HTMLButtonElement>(
      rerendered,
      '[data-hn-action="upvote-story"]'
    );
    const rerenderedSeparator =
      rerenderedButton.nextElementSibling as HTMLElement;

    expect(getDisplay(window, rerenderedButton)).toBe("none");
    expect(getDisplay(window, rerenderedSeparator)).toBe("none");
  });

  test("shows local unvote controls for locally upvoted stories and clears them after unvote succeeds", async () => {
    const { chrome, runtimeCalls } = createContentChrome({
      [TEST_LEDGER_KEY]: {
        upvoted: { 123: true },
        downvoted: {},
        flagged: {},
        favorited: {},
        hidden: {},
      },
    });
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button data-hn-action="upvote-story" data-hn-story-id="123">upvote</button>
          <button data-hn-action="unvote-story" data-hn-story-id="123">unvote</button>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await activateTestAccount(window, runtimeCalls);
    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-story"]'
    );
    const unvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="unvote-story"]'
    );
    expect(getDisplay(window, upvoteButton)).toBe("none");
    expect(getDisplay(window, unvoteButton)).not.toBe("none");

    dispatchClick(window, unvoteButton);
    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_UNVOTE_ITEM",
      itemId: 123,
    });

    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(getDisplay(window, upvoteButton)).not.toBe("none");
    expect(getDisplay(window, unvoteButton)).toBe("none");
  });

  test("clears pending state before successful action controls can reappear", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button data-hn-action="upvote-story" data-hn-story-id="123">upvote</button>
          <button class="hn-action-hidden" data-hn-action="unvote-story" data-hn-story-id="123">unvote</button>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-story"]'
    );
    const unvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="unvote-story"]'
    );

    dispatchClick(window, upvoteButton);
    expect(upvoteButton.disabled).toBe(true);
    expect(
      upvoteButton.querySelector(".hn-helper-pending-spinner")
    ).not.toBeNull();

    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(upvoteButton.disabled).toBe(false);
    expect(upvoteButton.getAttribute("aria-busy")).toBeNull();
    expect(upvoteButton.getAttribute("data-hn-action-pending")).toBeNull();
    expect(upvoteButton.querySelector(".hn-helper-pending-spinner")).toBeNull();
    expect(getDisplay(window, upvoteButton)).toBe("none");
    expect(getDisplay(window, unvoteButton)).not.toBe("none");

    dispatchClick(window, unvoteButton);
    expect(unvoteButton.disabled).toBe(true);
    expect(
      unvoteButton.querySelector(".hn-helper-pending-spinner")
    ).not.toBeNull();

    runtimeCalls[1]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(getDisplay(window, upvoteButton)).not.toBe("none");
    expect(upvoteButton.disabled).toBe(false);
    expect(upvoteButton.querySelector(".hn-helper-pending-spinner")).toBeNull();
    expect(getDisplay(window, unvoteButton)).toBe("none");
    expect(unvoteButton.disabled).toBe(false);
    expect(unvoteButton.querySelector(".hn-helper-pending-spinner")).toBeNull();
  });

  test("supports story favorite controls", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button data-hn-action="favorite-story" data-hn-story-id="123">favorite</button>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    const favoriteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="favorite-story"]'
    );
    dispatchClick(window, favoriteButton);

    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_FAVORITE_ITEM",
      itemId: 123,
    });

    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(getDisplay(window, favoriteButton)).toBe("none");
  });

  test("blocks duplicate action requests while one is pending", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button data-hn-action="upvote-story" data-hn-story-id="123">upvote</button>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-story"]'
    );

    dispatchClick(window, upvoteButton);
    dispatchClick(window, upvoteButton);

    expect(runtimeCalls).toHaveLength(1);
    expect(upvoteButton.disabled).toBe(true);
    expect(upvoteButton.getAttribute("aria-busy")).toBe("true");
    expect(upvoteButton.getAttribute("data-hn-action-pending")).toBe("true");
    const spinner = mustQuery<HTMLElement>(
      upvoteButton,
      ".hn-helper-pending-spinner"
    );
    expect(spinner.getAttribute("aria-hidden")).toBe("true");

    runtimeCalls[0]?.respond({ ok: false, error: "upvote_failed" });
    await flushMicrotasks();

    expect(upvoteButton.disabled).toBe(false);
    expect(upvoteButton.getAttribute("aria-busy")).toBeNull();
    expect(upvoteButton.getAttribute("data-hn-action-pending")).toBeNull();
    expect(upvoteButton.querySelector(".hn-helper-pending-spinner")).toBeNull();

    dispatchClick(window, upvoteButton);
    expect(runtimeCalls).toHaveLength(2);
  });

  test("blocks opposing comment votes while either vote is pending", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
          <button data-hn-action="upvote-comment" data-hn-comment-id="321">upvote</button>
          <button data-hn-action="downvote-comment" data-hn-comment-id="321">downvote</button>
        </div>
      `,
      url: "https://hcker.news/?comments=321",
    });

    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-comment"]'
    );
    const downvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="downvote-comment"]'
    );

    dispatchClick(window, upvoteButton);
    dispatchClick(window, downvoteButton);

    expect(runtimeCalls).toHaveLength(1);
    expect(upvoteButton.disabled).toBe(true);
    expect(downvoteButton.disabled).toBe(true);
    expect(upvoteButton.getAttribute("aria-busy")).toBe("true");
    expect(downvoteButton.getAttribute("aria-busy")).toBeNull();
    expect(
      upvoteButton.querySelector(".hn-helper-pending-spinner")
    ).not.toBeNull();
    expect(
      downvoteButton.querySelector(".hn-helper-pending-spinner")
    ).toBeNull();

    runtimeCalls[0]?.respond({ ok: false, error: "upvote_failed" });
    await flushMicrotasks();

    expect(upvoteButton.disabled).toBe(false);
    expect(downvoteButton.disabled).toBe(false);
  });

  test("clears pending votes after the account ledger reveals the inverse action", async () => {
    const { chrome, runtimeCalls } = createContentChrome({
      [TEST_LEDGER_KEY]: {
        upvoted: { 321: true },
        downvoted: {},
        flagged: {},
        favorited: {},
        hidden: {},
      },
    });
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
          <button data-hn-action="upvote-comment" data-hn-action-alternate="unvote-comment" data-hn-comment-id="321"></button>
          <button data-hn-action="downvote-comment" data-hn-action-alternate="undown-comment" data-hn-comment-id="321"></button>
        </div>
      `,
      url: "https://hcker.news/?comments=321",
    });

    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action-primary="upvote-comment"]'
    );
    dispatchClick(window, upvoteButton);
    expect(upvoteButton.disabled).toBe(true);

    runtimeCalls[0]?.respond({
      ok: true,
      ledgerKey: TEST_LEDGER_KEY,
    });
    await flushMicrotasks();

    expect(upvoteButton.dataset.hnHelperAction).toBe("unvote-comment");
    expect(upvoteButton.disabled).toBe(false);
    expect(upvoteButton.getAttribute("aria-busy")).toBeNull();
    expect(upvoteButton.getAttribute("data-hn-action-pending")).toBeNull();
    expect(upvoteButton.querySelector(".hn-helper-pending-spinner")).toBeNull();
  });

  test("ignores supported action controls without positive item ids", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button data-hn-action="upvote-story">upvote</button>
          <button data-hn-action="flag-story" data-hn-story-id="0">flag</button>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    for (const button of document.querySelectorAll("[data-hn-action]")) {
      dispatchClick(window, button);
    }
    await flushMicrotasks();

    expect(runtimeCalls).toHaveLength(0);
  });

  test("tracks successful comment downvotes and keeps matching controls hidden as the drawer rerenders", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
          <div class="hn-comment-node__meta">
            <button data-hn-action="downvote-comment" data-hn-comment-id="321">downvote</button>
            <a class="hn-comment-node__author" href="#">author</a>
          </div>
        </div>
      `,
      url: "https://hcker.news/?comments=321",
    });

    await flushMicrotasks();

    const downvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="downvote-comment"]'
    );

    dispatchClick(window, downvoteButton);
    expect(runtimeCalls).toHaveLength(1);
    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_DOWNVOTE_ITEM",
      itemId: 321,
    });

    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(getDisplay(window, downvoteButton)).toBe("none");

    const rerendered = document.createElement("section");
    rerendered.innerHTML = `
      <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
        <div class="hn-comment-node__meta">
          <button data-hn-action="downvote-comment" data-hn-comment-id="321">downvote</button>
          <a class="hn-comment-node__author" href="#">author</a>
        </div>
      </div>
    `;
    document.body.appendChild(rerendered);
    await flushMicrotasks(10);

    const rerenderedButton = mustQuery<HTMLButtonElement>(
      rerendered,
      '[data-hn-action="downvote-comment"]'
    );
    expect(getDisplay(window, rerenderedButton)).toBe("none");
  });

  test("hides both comment vote controls after either vote succeeds", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
          <button data-hn-action="upvote-comment" data-hn-comment-id="321">upvote</button>
          <button data-hn-action="downvote-comment" data-hn-comment-id="321">downvote</button>
        </div>
      `,
      url: "https://hcker.news/?comments=321",
    });

    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-comment"]'
    );
    const downvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="downvote-comment"]'
    );

    dispatchClick(window, upvoteButton);
    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(getDisplay(window, upvoteButton)).toBe("none");
    expect(getDisplay(window, downvoteButton)).toBe("none");

    const rerendered = document.createElement("section");
    rerendered.innerHTML = `
      <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
        <button data-hn-action="upvote-comment" data-hn-comment-id="321">upvote</button>
        <button data-hn-action="downvote-comment" data-hn-comment-id="321">downvote</button>
      </div>
    `;
    document.body.appendChild(rerendered);
    await flushMicrotasks(10);

    const rerenderedUpvote = mustQuery<HTMLButtonElement>(
      rerendered,
      '[data-hn-action="upvote-comment"]'
    );
    const rerenderedDownvote = mustQuery<HTMLButtonElement>(
      rerendered,
      '[data-hn-action="downvote-comment"]'
    );

    expect(getDisplay(window, rerenderedUpvote)).toBe("none");
    expect(getDisplay(window, rerenderedDownvote)).toBe("none");
  });

  test("hides both comment vote controls from either locally performed vote state", async () => {
    const { chrome, runtimeCalls } = createContentChrome({
      [TEST_LEDGER_KEY]: {
        upvoted: {},
        downvoted: {
          "321": true,
        },
        flagged: {},
        favorited: {},
        hidden: {},
      },
    });
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
          <button data-hn-action="upvote-comment" data-hn-comment-id="321">upvote</button>
          <button data-hn-action="downvote-comment" data-hn-comment-id="321">downvote</button>
        </div>
      `,
      url: "https://hcker.news/?comments=321",
    });

    await activateTestAccount(window, runtimeCalls);
    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-comment"]'
    );
    const downvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="downvote-comment"]'
    );

    expect(getDisplay(window, upvoteButton)).toBe("none");
    expect(getDisplay(window, downvoteButton)).toBe("none");
  });

  test("reveals the inverse drawer flag action after a successful flag", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
          <div class="hn-comment-node__actions">
            <span class="hn-comment-node__actions-sep">|</span>
            <button data-hn-action="flag-comment" data-hn-comment-id="77">flag</button>
            <button class="hn-action-hidden" data-hn-action="unflag-comment" data-hn-comment-id="77">unflag</button>
          </div>
        </div>
      `,
      url: "https://hcker.news/?comments=99",
    });

    await flushMicrotasks();

    const flagButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="flag-comment"]'
    );
    const unflagButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="unflag-comment"]'
    );

    dispatchClick(window, flagButton);

    expect(flagButton.disabled).toBe(true);
    expect(flagButton.getAttribute("aria-busy")).toBe("true");
    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_FLAG_ITEM",
      itemId: 77,
    });

    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(flagButton.textContent).toBe("flag");
    expect(flagButton.disabled).toBe(false);
    expect(flagButton.getAttribute("aria-busy")).toBeNull();
    expect(flagButton.getAttribute("data-hn-action-pending")).toBeNull();
    expect(flagButton.querySelector(".hn-helper-pending-spinner")).toBeNull();
    expect(getDisplay(window, flagButton)).toBe("none");
    expect(getDisplay(window, unflagButton)).not.toBe("none");
  });

  test("reuses paired drawer controls for inverse actions", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
          <button data-hn-action="flag-comment" data-hn-action-alternate="unflag-comment" data-hn-comment-id="77">flag</button>
          <button data-hn-action="upvote-comment" data-hn-action-alternate="unvote-comment" data-hn-comment-id="77"></button>
          <button data-hn-action="downvote-comment" data-hn-action-alternate="undown-comment" data-hn-comment-id="77"></button>
        </div>
      `,
      url: "https://hcker.news/?comments=99",
    });

    await flushMicrotasks();

    const flagButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action-primary="flag-comment"]'
    );
    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action-primary="upvote-comment"]'
    );
    const downvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action-primary="downvote-comment"]'
    );

    dispatchClick(window, flagButton);
    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(flagButton.dataset.hnAction).toBe("unflag-comment");
    expect(flagButton.dataset.hnHelperAction).toBe("unflag-comment");
    expect(flagButton.textContent).toBe("unflag");
    expect(getDisplay(window, flagButton)).not.toBe("none");

    dispatchClick(window, upvoteButton);
    runtimeCalls[1]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(upvoteButton.dataset.hnAction).toBe("unvote-comment");
    expect(upvoteButton.textContent).toBe("unvote");
    expect(getDisplay(window, upvoteButton)).not.toBe("none");
    expect(getDisplay(window, downvoteButton)).toBe("none");

    dispatchClick(window, upvoteButton);
    runtimeCalls[2]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(upvoteButton.dataset.hnAction).toBe("upvote-comment");
    expect(upvoteButton.textContent).toBe("");
    expect(getDisplay(window, downvoteButton)).not.toBe("none");
  });

  test("reveals the inverse drawer favorite action after a successful favorite", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
          <div class="hn-comment-node__actions">
            <button data-hn-action="favorite-comment" data-hn-comment-id="77">favorite</button>
            <button class="hn-action-hidden" data-hn-action="unfavorite-comment" data-hn-comment-id="77">un-favorite</button>
          </div>
        </div>
      `,
      url: "https://hcker.news/?comments=99",
    });

    await flushMicrotasks();

    const favoriteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="favorite-comment"]'
    );
    const unfavoriteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="unfavorite-comment"]'
    );

    dispatchClick(window, favoriteButton);

    expect(favoriteButton.disabled).toBe(true);
    expect(favoriteButton.getAttribute("aria-busy")).toBe("true");
    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_FAVORITE_ITEM",
      itemId: 77,
    });

    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(favoriteButton.textContent).toBe("favorite");
    expect(favoriteButton.disabled).toBe(false);
    expect(favoriteButton.getAttribute("aria-busy")).toBeNull();
    expect(
      favoriteButton.querySelector(".hn-helper-pending-spinner")
    ).toBeNull();
    expect(getDisplay(window, favoriteButton)).toBe("none");
    expect(getDisplay(window, unfavoriteButton)).not.toBe("none");
  });

  test("keeps locally flagged controls hidden as the drawer rerenders", async () => {
    const { chrome, runtimeCalls } = createContentChrome({
      [TEST_LEDGER_KEY]: {
        upvoted: {},
        downvoted: {},
        flagged: { 77: true },
        favorited: {},
        hidden: {},
      },
    });
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
          <div class="hn-comment-node__actions">
            <span class="hn-comment-node__actions-sep">|</span>
            <button data-hn-action="flag-comment" data-hn-comment-id="77">flag</button>
          </div>
        </div>
      `,
      url: "https://hcker.news/?comments=99",
    });

    await activateTestAccount(window, runtimeCalls);
    await flushMicrotasks();

    const flagButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="flag-comment"]'
    );
    const separator = flagButton.previousElementSibling as HTMLElement;

    expect(getDisplay(window, flagButton)).toBe("none");
    expect(getDisplay(window, separator)).toBe("none");

    const rerendered = document.createElement("section");
    rerendered.innerHTML = `
      <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
        <div class="hn-comment-node__actions">
          <span class="hn-comment-node__actions-sep">|</span>
          <button data-hn-action="flag-comment" data-hn-comment-id="77">flag</button>
        </div>
      </div>
    `;
    document.body.appendChild(rerendered);
    await flushMicrotasks(10);

    const rerenderedButton = mustQuery<HTMLButtonElement>(
      rerendered,
      '[data-hn-action="flag-comment"]'
    );
    const rerenderedSeparator =
      rerenderedButton.previousElementSibling as HTMLElement;

    expect(getDisplay(window, rerenderedButton)).toBe("none");
    expect(getDisplay(window, rerenderedSeparator)).toBe("none");
  });

  test("lets the host app keep handling story hide clicks while still forwarding the HN hide request", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div id="story">
          <button data-hn-action="hide-story" data-hn-story-id="88">hide</button>
        </div>
      `,
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    const story = mustGetById<HTMLElement>(document, "story");
    const hideButton = mustQuery<HTMLButtonElement>(
      story,
      '[data-hn-action="hide-story"]'
    );
    const localHideSpy = vi.fn();
    story.addEventListener("click", localHideSpy);

    const event = new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, "isTrusted", { value: true });
    const dispatched = hideButton.dispatchEvent(event as unknown as Event);
    await flushMicrotasks();

    expect(dispatched).toBe(true);
    expect(localHideSpy).toHaveBeenCalledTimes(1);
    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_HIDE_ITEM",
      itemId: 88,
    });
  });

  test("updates local story hide state and lets unhide clear it", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div id="story">
          <button data-hn-action="hide-story" data-hn-story-id="88">hide</button>
          <button data-hn-action="unhide-story" data-hn-story-id="88">unhide</button>
        </div>
      `,
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    const hideButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="hide-story"]'
    );
    const unhideButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="unhide-story"]'
    );
    expect(getDisplay(window, hideButton)).not.toBe("none");
    expect(getDisplay(window, unhideButton)).toBe("none");

    dispatchClick(window, hideButton);
    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_HIDE_ITEM",
      itemId: 88,
    });
    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(getDisplay(window, hideButton)).toBe("none");
    expect(getDisplay(window, unhideButton)).not.toBe("none");

    dispatchClick(window, unhideButton);
    expect(runtimeCalls[1]?.payload).toEqual({
      type: "HN_UNHIDE_ITEM",
      itemId: 88,
    });
    runtimeCalls[1]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(getDisplay(window, hideButton)).not.toBe("none");
    expect(getDisplay(window, unhideButton)).toBe("none");
  });

  test("closes the inline reply composer only after the reply succeeds", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: inlineReplyFixture(),
      url: "https://hcker.news/?comments=45",
    });

    await flushMicrotasks();

    const { wrapper, textarea, sendButton, cancelButton, replyButton } =
      getInlineReplyParts(document);
    wrapper.hidden = false;

    dispatchClick(window, sendButton);

    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_REPLY_COMMENT",
      parentId: 45,
      replyTarget: "comment",
      text: "Thanks for the post",
    });
    expect(sendButton.disabled).toBe(true);
    expect(sendButton.getAttribute("aria-busy")).toBe("true");
    const spinner = mustQuery<HTMLElement>(
      sendButton,
      ".hn-helper-pending-spinner"
    );
    expect(spinner.getAttribute("aria-hidden")).toBe("true");
    expect(cancelButton.disabled).toBe(true);

    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(wrapper.hidden).toBe(true);
    expect(wrapper.getAttribute("aria-hidden")).toBe("true");
    expect(textarea.value).toBe("");
    expect(replyButton.getAttribute("aria-expanded")).toBe("false");
    expect(sendButton.disabled).toBe(false);
    expect(sendButton.getAttribute("aria-busy")).toBeNull();
    expect(sendButton.querySelector(".hn-helper-pending-spinner")).toBeNull();
    expect(cancelButton.disabled).toBe(false);

    const notice = mustQuery<HTMLElement>(document, '[role="status"]');
    expect(notice.textContent).toBe("Comment posted to Hacker News.");
    expect(notice.getAttribute("aria-live")).toBe("polite");
    expect(notice.getAttribute("aria-atomic")).toBe("true");
    expect(notice.parentElement?.getAttribute("data-hn-notice-tone")).toBe(
      "success"
    );
  });

  test("keeps the inline reply composer open and releases the pending state when the reply fails", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: inlineReplyFixture("Hello from helper"),
      url: "https://hcker.news/?comments=45",
    });

    await flushMicrotasks();

    const { wrapper, textarea, sendButton, cancelButton, replyButton } =
      getInlineReplyParts(document);
    wrapper.hidden = false;

    dispatchClick(window, sendButton);
    runtimeCalls[0]?.respond({ ok: false, error: "reply_failed" });
    await flushMicrotasks();

    expect(wrapper.hidden).toBe(false);
    expect(wrapper.getAttribute("data-hn-reply-submitting")).toBeNull();
    expect(replyButton.getAttribute("aria-expanded")).toBe("true");
    expect(textarea.value).toBe("Hello from helper");
    expect(sendButton.disabled).toBe(false);
    expect(sendButton.getAttribute("aria-busy")).toBeNull();
    expect(cancelButton.disabled).toBe(false);
  });

  test("allows a second inline reply attempt after a failed first try", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: inlineReplyFixture("Hello from helper"),
      url: "https://hcker.news/?comments=45",
    });

    await flushMicrotasks();

    const { wrapper, textarea, sendButton, cancelButton, replyButton } =
      getInlineReplyParts(document);
    wrapper.hidden = false;

    dispatchClick(window, sendButton);
    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_REPLY_COMMENT",
      parentId: 45,
      replyTarget: "comment",
      text: "Hello from helper",
    });
    runtimeCalls[0]?.respond({ ok: false, error: "reply_failed" });
    await flushMicrotasks();

    expect(wrapper.hidden).toBe(false);
    expect(wrapper.getAttribute("data-hn-reply-submitting")).toBeNull();
    expect(replyButton.getAttribute("aria-expanded")).toBe("true");
    expect(textarea.value).toBe("Hello from helper");
    expect(sendButton.disabled).toBe(false);
    expect(sendButton.getAttribute("aria-busy")).toBeNull();
    expect(cancelButton.disabled).toBe(false);

    dispatchClick(window, sendButton);
    expect(runtimeCalls[1]?.payload).toEqual({
      type: "HN_REPLY_COMMENT",
      parentId: 45,
      replyTarget: "comment",
      text: "Hello from helper",
    });
    expect(sendButton.disabled).toBe(true);
    expect(sendButton.getAttribute("aria-busy")).toBe("true");
    expect(cancelButton.disabled).toBe(true);

    runtimeCalls[1]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(wrapper.hidden).toBe(true);
    expect(wrapper.getAttribute("aria-hidden")).toBe("true");
    expect(textarea.value).toBe("");
    expect(replyButton.getAttribute("aria-expanded")).toBe("false");
    expect(sendButton.disabled).toBe(false);
    expect(sendButton.getAttribute("aria-busy")).toBeNull();
    expect(cancelButton.disabled).toBe(false);
  });

  test("submits story replies from the neutral reply composer contract", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: storyReplyFixture(),
      url: "https://hcker.news/?comments=123",
    });

    await flushMicrotasks();

    const wrapper = mustQuery<HTMLElement>(
      document,
      "[data-hn-reply-composer]"
    );
    const textarea = mustQuery<HTMLTextAreaElement>(wrapper, "textarea");
    const sendButton = mustQuery<HTMLButtonElement>(
      wrapper,
      '[data-hn-action="reply-story-submit"]'
    );
    const cancelButton = mustQuery<HTMLButtonElement>(
      wrapper,
      "[data-hn-reply-cancel]"
    );

    dispatchClick(window, sendButton);

    expect(runtimeCalls[0]?.payload).toEqual({
      type: "HN_REPLY_COMMENT",
      parentId: 123,
      replyTarget: "story",
      text: "Top-level thought",
    });
    expect(sendButton.disabled).toBe(true);
    expect(sendButton.getAttribute("aria-busy")).toBe("true");
    expect(cancelButton.disabled).toBe(true);

    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(wrapper.hidden).toBe(true);
    expect(wrapper.getAttribute("aria-hidden")).toBe("true");
    expect(textarea.value).toBe("");
    expect(sendButton.disabled).toBe(false);
    expect(sendButton.getAttribute("aria-busy")).toBeNull();
    expect(cancelButton.disabled).toBe(false);

    const notice = mustQuery<HTMLElement>(document, '[role="status"]');
    expect(notice.textContent).toBe("Comment posted to Hacker News.");
    expect(notice.parentElement?.getAttribute("data-hn-notice-tone")).toBe(
      "success"
    );
  });

  test("does not close unrelated comment reply toggles after a story reply succeeds", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
          <section data-hn-reply-composer aria-hidden="false">
            <textarea>Top-level thought</textarea>
            <div>
              <button data-hn-action="reply-story-submit" data-hn-story-id="123">Send</button>
            </div>
          </section>
          <div class="hn-comment-node__actions">
            <a data-hn-reply-toggle aria-expanded="true">reply</a>
          </div>
        </div>
      `,
      url: "https://hcker.news/?comments=123",
    });

    await flushMicrotasks();

    const sendButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="reply-story-submit"]'
    );
    const unrelatedReplyToggle = mustQuery<HTMLElement>(
      document,
      "[data-hn-reply-toggle]"
    );

    dispatchClick(window, sendButton);
    runtimeCalls[0]?.respond({ ok: true, ledgerKey: null });
    await flushMicrotasks();

    expect(unrelatedReplyToggle.getAttribute("aria-expanded")).toBe("true");
  });

  test("shows a login notice and restores the reply composer when a reply is rejected for being logged out", async () => {
    vi.useFakeTimers();

    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: inlineReplyFixture("Please post this"),
      url: "https://hcker.news/?comments=45",
    });

    await flushMicrotasks();

    const { wrapper, textarea, sendButton, cancelButton, replyButton } =
      getInlineReplyParts(document);
    wrapper.hidden = false;

    dispatchClick(window, sendButton);

    expect(sendButton.disabled).toBe(true);
    expect(sendButton.getAttribute("aria-busy")).toBe("true");
    expect(cancelButton.disabled).toBe(true);

    runtimeCalls[0]?.respond({ ok: false, error: "not_logged_in" });
    await flushMicrotasks();

    expect(wrapper.hidden).toBe(false);
    expect(replyButton.getAttribute("aria-expanded")).toBe("true");
    expect(textarea.value).toBe("Please post this");
    expect(sendButton.disabled).toBe(false);
    expect(sendButton.getAttribute("aria-busy")).toBeNull();
    expect(cancelButton.disabled).toBe(false);

    const notice = mustQuery<HTMLElement>(document, '[role="alert"]');
    const loginLink = mustQuery<HTMLAnchorElement>(notice, "a");

    expect(notice.textContent).toContain(
      "Please log in to Hacker News and try again."
    );
    expect(loginLink.href).toBe(
      "https://news.ycombinator.com/login?goto=reply%3Fid%3D45"
    );
    expect(notice.parentElement?.classList.contains("is-visible")).toBe(true);

    await vi.advanceTimersByTimeAsync(7000);
    expect(notice.parentElement?.classList.contains("is-visible")).toBe(false);
  });

  test("shows a login notice and restores the button when HN rejects an action for being logged out", async () => {
    vi.useFakeTimers();

    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <div class="comments-drawer" data-hn-helper-surface="comments-drawer">
          <div class="hn-comment-node__actions">
            <span class="hn-comment-node__actions-sep">|</span>
            <button data-hn-action="favorite-comment" data-hn-comment-id="32">favorite</button>
          </div>
        </div>
      `,
      url: "https://hcker.news/?comments=32",
    });

    await flushMicrotasks();

    const favoriteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="favorite-comment"]'
    );

    dispatchClick(window, favoriteButton);

    expect(favoriteButton.disabled).toBe(true);
    runtimeCalls[0]?.respond({ ok: false, error: "not_logged_in" });
    await flushMicrotasks();

    expect(favoriteButton.disabled).toBe(false);
    expect(favoriteButton.getAttribute("aria-busy")).toBeNull();

    const notice = mustQuery<HTMLElement>(document, '[role="alert"]');
    const loginLink = mustQuery<HTMLAnchorElement>(notice, "a");

    expect(notice.textContent).toContain(
      "Please log in to Hacker News and try again."
    );
    expect(loginLink.href).toBe(
      "https://news.ycombinator.com/login?goto=item%3Fid%3D32"
    );
    expect(notice.parentElement?.classList.contains("is-visible")).toBe(true);

    await vi.advanceTimersByTimeAsync(7000);
    expect(notice.parentElement?.classList.contains("is-visible")).toBe(false);
  });

  test("shows a generic notice and restores the reply composer when a reply fails", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: inlineReplyFixture("Hello from helper"),
      url: "https://hcker.news/?comments=45",
    });

    await flushMicrotasks();

    const { wrapper, sendButton } = getInlineReplyParts(document);
    wrapper.hidden = false;

    dispatchClick(window, sendButton);
    runtimeCalls[0]?.respond({ ok: false, error: "reply_failed" });
    await flushMicrotasks();

    const notice = mustQuery<HTMLElement>(document, '[role="alert"]');
    expect(wrapper.hidden).toBe(false);
    expect(sendButton.disabled).toBe(false);
    expect(notice.getAttribute("aria-live")).toBe("assertive");
    expect(notice.getAttribute("aria-atomic")).toBe("true");
    expect(notice.textContent).toBe(
      "Hacker News did not accept that reply. Check the text and try again."
    );
  });

  test("warns before retrying when Hacker News may have posted the reply", async () => {
    const { chrome, runtimeCalls } = createContentChrome();
    const { document, window } = await runScript("hcker.content.ts", {
      chrome,
      html: inlineReplyFixture("Hello from helper"),
      url: "https://hcker.news/?comments=45",
    });

    await flushMicrotasks();

    const { wrapper, sendButton } = getInlineReplyParts(document);
    wrapper.hidden = false;

    dispatchClick(window, sendButton);
    runtimeCalls[0]?.respond({ ok: false, error: "reply_unconfirmed" });
    await flushMicrotasks();

    const notice = mustQuery<HTMLElement>(document, '[role="alert"]');
    expect(wrapper.hidden).toBe(false);
    expect(sendButton.disabled).toBe(false);
    expect(notice.textContent).toBe(
      "Hacker News may have posted this reply. Check Hacker News before trying again."
    );
  });

  test("reacts to storage changes by hiding and showing performed action controls", async () => {
    const driver = createContentChrome({
      [TEST_LEDGER_KEY]: {
        upvoted: { 123: true },
        downvoted: {},
        flagged: {},
        favorited: {},
        hidden: {},
      },
    });
    const { document, window } = await runScript("hcker.content.ts", {
      chrome: driver.chrome,
      html: `
        <main>
          <button data-hn-action="upvote-story" data-hn-story-id="123">upvote</button>
          <span class="hn-comment-node__actions-sep">|</span>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await activateTestAccount(window, driver.runtimeCalls);
    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-story"]'
    );
    expect(getDisplay(window, upvoteButton)).toBe("none");

    driver.emitStorageChange({
      [PerformedActions.storageKeyForAccount("other-user")]: {
        newValue: PerformedActions.empty(),
      },
    });
    await flushMicrotasks();

    expect(getDisplay(window, upvoteButton)).toBe("none");

    driver.emitStorageChange({
      [TEST_LEDGER_KEY]: {
        newValue: {
          upvoted: {},
          downvoted: {},
          flagged: {},
          favorited: {},
          hidden: {},
        },
      },
    });
    await flushMicrotasks();

    expect(getDisplay(window, upvoteButton)).not.toBe("none");

    driver.emitStorageChange({
      [TEST_LEDGER_KEY]: {
        newValue: {
          upvoted: { 123: true },
          downvoted: {},
          flagged: {},
          favorited: {},
          hidden: {},
        },
      },
    });
    await flushMicrotasks();

    expect(getDisplay(window, upvoteButton)).toBe("none");
  });

  test("preserves original element attributes and children during promotion", async () => {
    const { chrome } = createContentChrome();
    const { document } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button
            data-hn-action="upvote-comment"
            data-hn-comment-id="123"
            class="btn"
            aria-label="Upvote this comment on Hacker News"
            data-tooltip="Upvote on Hacker News"
            data-focusable="true"
          ><span>▲</span></button>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-comment"]'
    );
    expect(upvoteButton.getAttribute("aria-label")).toBe(
      "Upvote this comment on Hacker News"
    );
    expect(upvoteButton.dataset.tooltip).toBe("Upvote on Hacker News");
    expect(upvoteButton.dataset.focusable).toBe("true");
    expect(upvoteButton.innerHTML).toBe("<span>▲</span>");
    expect(upvoteButton.className).toBe("btn");
    expect(upvoteButton.type).toBe("button");
  });

  test("sets a fallback aria-label when promoted host controls omit one", async () => {
    const { chrome } = createContentChrome();
    const { document } = await runScript("hcker.content.ts", {
      chrome,
      html: `
        <main>
          <button data-hn-action="upvote-comment" data-hn-comment-id="123" class="btn"><span>▲</span></button>
        </main>
      `,
      url: "https://hcker.news/",
    });

    await flushMicrotasks();

    const upvoteButton = mustQuery<HTMLButtonElement>(
      document,
      '[data-hn-action="upvote-comment"]'
    );
    expect(upvoteButton.getAttribute("aria-label")).toBe("upvote");
  });
});
