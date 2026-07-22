import { afterEach, describe, expect, test, vi } from "vitest";

import * as PerformedActions from "../src/lib/performed-actions";
import { developmentSenderRules } from "../src/lib/sender-policy";
import { runScript } from "./script-harness";

type BackgroundMessage = {
  itemId?: number;
  parentId?: number;
  replyTarget?: "comment" | "story";
  text?: string;
  type: string;
};

type BackgroundTab = {
  cookieStoreId?: string;
  id?: number;
  incognito?: boolean;
  status?: "complete" | "loading";
  url?: string;
  windowId?: number;
};

type BackgroundSender = {
  tab?: BackgroundTab;
};

type TabUpdatedListener = (
  tabId: number,
  changeInfo: { status?: "complete" | "loading" },
  tab: BackgroundTab
) => void;

type TabRemovedListener = (tabId: number) => void;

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

function authenticatedPage(username: string, body: string) {
  return `
    <span class="pagetop">
      <a href="user?id=${username}">${username}</a> |
      <a href="logout?auth=session">logout</a>
    </span>
    ${body}
  `;
}

function createBackgroundChrome() {
  let runtimeListener:
    | ((
        message: BackgroundMessage,
        sender: unknown,
        sendResponse: (response: unknown) => void
      ) => unknown)
    | null = null;
  let actionClickListener: ((tab: BackgroundTab) => void) | null = null;
  let hnTabs: BackgroundTab[] = [];
  let nextTabId = 100;
  let removeTabOnUpdate = false;
  const knownTabs = new Map<number, BackgroundTab>();
  const tabRemovedListeners = new Set<TabRemovedListener>();
  const tabUpdatedListeners = new Set<TabUpdatedListener>();
  const tabsWithoutHnBridge = new Set<number>();
  const tabMessageResponses: unknown[] = [];
  const storageState: Record<string, unknown> = {};
  const storageWrites: Array<Record<string, unknown>> = [];

  const chrome = {
    action: {
      onClicked: {
        addListener: vi.fn((listener) => {
          actionClickListener = listener;
        }),
      },
    },
    runtime: {
      onMessage: {
        addListener: vi.fn((listener) => {
          runtimeListener = listener;
        }),
      },
    },
    storage: {
      local: {
        get: vi.fn(async (key: string) => ({ [key]: storageState[key] })),
        set: vi.fn(async (value: Record<string, unknown>) => {
          Object.assign(storageState, value);
          storageWrites.push(value);
        }),
      },
    },
    tabs: {
      create: vi.fn(
        async (createProperties: {
          active?: boolean;
          openerTabId?: number;
          url?: string;
          windowId?: number;
        }) => {
          const contextTab =
            (typeof createProperties.openerTabId === "number"
              ? knownTabs.get(createProperties.openerTabId)
              : undefined) ??
            [...knownTabs.values()].find(
              (tab) => tab.windowId === createProperties.windowId
            );
          const tab = {
            ...createProperties,
            cookieStoreId: contextTab?.cookieStoreId,
            id: nextTabId,
            incognito: contextTab?.incognito ?? false,
          };
          nextTabId += 1;
          knownTabs.set(tab.id, tab);
          return tab;
        }
      ),
      onRemoved: {
        addListener: vi.fn((listener: TabRemovedListener) => {
          tabRemovedListeners.add(listener);
        }),
        removeListener: vi.fn((listener: TabRemovedListener) => {
          tabRemovedListeners.delete(listener);
        }),
      },
      onUpdated: {
        addListener: vi.fn((listener: TabUpdatedListener) => {
          tabUpdatedListeners.add(listener);
        }),
        removeListener: vi.fn((listener: TabUpdatedListener) => {
          tabUpdatedListeners.delete(listener);
        }),
      },
      query: vi.fn(async () => hnTabs),
      remove: vi.fn(async (tabId: number) => {
        if (!knownTabs.delete(tabId)) throw new Error("Unknown tab");
        for (const listener of tabRemovedListeners) listener(tabId);
      }),
      sendMessage: vi.fn(async (tabId: number, message: unknown) => {
        if (
          message !== null &&
          typeof message === "object" &&
          (message as { type?: unknown }).type === "HN_HELPER_HN_PAGE_READY"
        ) {
          return tabsWithoutHnBridge.has(tabId) ? undefined : true;
        }
        return tabMessageResponses.shift();
      }),
      update: vi.fn(
        async (tabId: number, updateProperties: { url: string }) => {
          const tab = knownTabs.get(tabId);
          if (!tab) throw new Error("Unknown tab");
          Object.assign(tab, updateProperties, { status: "loading" as const });
          queueMicrotask(() => {
            if (removeTabOnUpdate) {
              removeTabOnUpdate = false;
              knownTabs.delete(tabId);
              for (const listener of tabRemovedListeners) listener(tabId);
              return;
            }

            Object.assign(tab, { status: "complete" as const });
            for (const listener of tabUpdatedListeners) {
              listener(tabId, { status: "complete" }, tab);
            }
          });
          return tab;
        }
      ),
    },
  };

  async function dispatchMessage(
    message: BackgroundMessage,
    sender: BackgroundSender = { tab: { url: "https://hcker.news/" } }
  ) {
    if (!runtimeListener) {
      throw new Error("background listener was not registered");
    }

    const senderTab = sender.tab;
    if (typeof senderTab?.id === "number") {
      knownTabs.set(senderTab.id, senderTab);
    }

    return await new Promise<unknown>((resolve) => {
      runtimeListener?.(message, sender, resolve);
    });
  }

  return {
    chrome,
    dispatchMessage,
    storageWrites,
    clickAction(tab: BackgroundTab) {
      if (!actionClickListener) {
        throw new Error("action click listener was not registered");
      }
      actionClickListener(tab);
    },
    queueTabMessageResponse(tabResponse: unknown) {
      tabMessageResponses.push(tabResponse);
    },
    removeTemporaryTabDuringLoad() {
      removeTabOnUpdate = true;
    },
    setHnBridgeUnavailable(tabId: number) {
      tabsWithoutHnBridge.add(tabId);
    },
    setHnTabs(tabs: BackgroundTab[]) {
      hnTabs = tabs;
      for (const tab of tabs) {
        if (typeof tab.id === "number") knownTabs.set(tab.id, tab);
      }
    },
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

describe("background.ts", () => {
  test("opens the current HN item page in hcker.news from the extension button", async () => {
    const driver = createBackgroundChrome();
    await runScript("background.ts", {
      chrome: driver.chrome,
    });

    driver.clickAction({
      url: "https://news.ycombinator.com/item?id=48667336",
    });

    expect(driver.chrome.tabs.create).toHaveBeenCalledWith({
      url: "https://hcker.news/?item=48667336",
    });
  });

  test("opens an HN comment hash as the matching hcker.news comment target", async () => {
    const driver = createBackgroundChrome();
    await runScript("background.ts", {
      chrome: driver.chrome,
    });

    driver.clickAction({
      url: "https://news.ycombinator.com/item?id=123#c456",
    });

    expect(driver.chrome.tabs.create).toHaveBeenCalledWith({
      url: "https://hcker.news/?comments=123&comment=456",
    });
  });

  test("does not coerce a non-decimal HN item id for the extension button", async () => {
    const driver = createBackgroundChrome();
    await runScript("background.ts", {
      chrome: driver.chrome,
    });

    driver.clickAction({
      url: "https://news.ycombinator.com/item?id=1e3",
    });

    expect(driver.chrome.tabs.create).toHaveBeenCalledWith({
      url: "https://hcker.news/",
    });
  });

  test("opens HN frontpage paths in the hcker.news frontpage view", async () => {
    const driver = createBackgroundChrome();
    await runScript("background.ts", {
      chrome: driver.chrome,
    });

    driver.clickAction({
      url: "https://news.ycombinator.com/news",
    });

    expect(driver.chrome.tabs.create).toHaveBeenCalledWith({
      url: "https://hcker.news/?view=frontpage",
    });
  });

  test("fetches the HN item page, follows the action link, and reports success", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=down&amp;auth=abc">downvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a>
          </main>
        `,
        "https://news.ycombinator.com/vote?id=123&how=up&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UPVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });

    expect(fetchDriver.calls).toEqual([
      {
        url: "https://news.ycombinator.com/item?id=123",
        init: {
          credentials: "include",
          cache: "no-store",
        },
      },
      {
        url: "https://news.ycombinator.com/vote?id=123&how=up&auth=abc",
        init: {
          credentials: "include",
          cache: "no-store",
        },
      },
    ]);
  });

  test("keeps confirmed HN success when the action ledger write fails", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:pg";
    const storageError = new Error("storage unavailable");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => null);
    vi.mocked(driver.chrome.storage.local.set).mockRejectedValueOnce(
      storageError
    );
    const fetchDriver = createFetch([
      response(
        authenticatedPage(
          "pg",
          `<main><a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a></main>`
        ),
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        authenticatedPage(
          "pg",
          `<main><a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a></main>`
        ),
        "https://news.ycombinator.com/vote?id=123&how=up&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UPVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({ ok: true, ledgerKey });
    expect(warn).toHaveBeenCalledWith(expect.any(String), storageError);
  });

  test("serializes performed-action writes across concurrent messages", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:pg";
    let markFirstReadStarted!: () => void;
    let releaseFirstRead!: () => void;
    const firstReadStarted = new Promise<void>((resolve) => {
      markFirstReadStarted = resolve;
    });
    const firstReadGate = new Promise<void>((resolve) => {
      releaseFirstRead = resolve;
    });
    vi.mocked(driver.chrome.storage.local.get).mockImplementationOnce(
      async (key) => {
        markFirstReadStarted();
        await firstReadGate;
        return { [key]: undefined };
      }
    );

    const fetchSpy = vi.fn(async (rawUrl: string | URL) => {
      const url = String(rawUrl);
      if (url === "https://news.ycombinator.com/item?id=123") {
        return response(
          authenticatedPage(
            "pg",
            `<main><a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a></main>`
          ),
          url
        );
      }
      if (url === "https://news.ycombinator.com/item?id=456") {
        return response(
          authenticatedPage(
            "pg",
            `<main><a href="fave?id=456&amp;un=t&amp;auth=def">un-favorite</a></main>`
          ),
          url
        );
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchSpy as unknown as typeof fetch,
    });

    const upvote = driver.dispatchMessage({
      type: "HN_UPVOTE_ITEM",
      itemId: 123,
    });
    await firstReadStarted;

    const favorite = driver.dispatchMessage({
      type: "HN_FAVORITE_ITEM",
      itemId: 456,
    });
    await vi.waitFor(() => {
      expect(fetchSpy).toHaveBeenCalledTimes(2);
    });
    expect(driver.chrome.storage.local.get).toHaveBeenCalledTimes(1);

    releaseFirstRead();
    await expect(Promise.all([upvote, favorite])).resolves.toEqual([
      { ok: true, ledgerKey },
      { ok: true, ledgerKey },
    ]);

    expect(driver.chrome.storage.local.get).toHaveBeenCalledTimes(2);
    expect(driver.storageWrites.at(-1)).toEqual({
      [ledgerKey]: {
        upvoted: { 123: true },
        downvoted: {},
        flagged: {},
        favorited: { 456: true },
        hidden: {},
      },
    });
  });

  test("persists actions in the authenticated account ledger and isolates usernames", async () => {
    const driver = createBackgroundChrome();
    const aliceLedgerKey = "hnHelperPerformedActions:v2:account:alice";
    const bobLedgerKey = "hnHelperPerformedActions:v2:account:bob";
    const fetchDriver = createFetch([
      response(
        authenticatedPage(
          "alice",
          `<main><a href="vote?id=123&amp;how=up&amp;auth=alice-auth">upvote</a></main>`
        ),
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        authenticatedPage(
          "alice",
          `<main><a href="vote?id=123&amp;how=un&amp;auth=alice-auth">unvote</a></main>`
        ),
        "https://news.ycombinator.com/vote?id=123&how=up&auth=alice-auth"
      ),
      response(
        authenticatedPage(
          "bob",
          `<main><a href="vote?id=123&amp;how=down&amp;auth=bob-auth">downvote</a></main>`
        ),
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        authenticatedPage(
          "bob",
          `<main><a href="vote?id=123&amp;how=un&amp;auth=bob-auth">undown</a></main>`
        ),
        "https://news.ycombinator.com/vote?id=123&how=down&auth=bob-auth"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UPVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({ ok: true, ledgerKey: aliceLedgerKey });
    await expect(
      driver.dispatchMessage({ type: "HN_DOWNVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({ ok: true, ledgerKey: bobLedgerKey });

    expect(PerformedActions.storageKeyForAccount("alice")).toBe(aliceLedgerKey);
    expect(PerformedActions.storageKeyForAccount("bob")).toBe(bobLedgerKey);
    expect(driver.storageWrites).toEqual([
      {
        [aliceLedgerKey]: {
          upvoted: { 123: true },
          downvoted: {},
          flagged: {},
          favorited: {},
          hidden: {},
        },
      },
      {
        [bobLedgerKey]: {
          upvoted: {},
          downvoted: { 123: true },
          flagged: {},
          favorited: {},
          hidden: {},
        },
      },
    ]);
  });

  test("serializes opposing votes for one item across sender tabs", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:pg";
    const calls: string[] = [];
    let firstItemRead = true;
    let markFirstItemReadStarted!: () => void;
    let releaseFirstItemRead!: () => void;
    const firstItemReadStarted = new Promise<void>((resolve) => {
      markFirstItemReadStarted = resolve;
    });
    const firstItemReadGate = new Promise<void>((resolve) => {
      releaseFirstItemRead = resolve;
    });
    const fetchSpy = vi.fn(async (rawUrl: string | URL) => {
      const url = String(rawUrl);
      calls.push(url);

      if (url === "https://news.ycombinator.com/item?id=123" && firstItemRead) {
        firstItemRead = false;
        markFirstItemReadStarted();
        await firstItemReadGate;
        return response(
          authenticatedPage(
            "pg",
            `<main><a href="vote?id=123&amp;how=up&amp;auth=up-auth">upvote</a></main>`
          ),
          url
        );
      }
      if (url === "https://news.ycombinator.com/item?id=123") {
        return response(
          authenticatedPage(
            "pg",
            `<main><a href="vote?id=123&amp;how=down&amp;auth=down-auth">downvote</a></main>`
          ),
          url
        );
      }
      if (
        url === "https://news.ycombinator.com/vote?id=123&how=up&auth=up-auth"
      ) {
        return response(
          authenticatedPage(
            "pg",
            `<main><a href="vote?id=123&amp;how=un&amp;auth=up-auth">unvote</a></main>`
          ),
          url
        );
      }
      if (
        url ===
        "https://news.ycombinator.com/vote?id=123&how=down&auth=down-auth"
      ) {
        return response(
          authenticatedPage(
            "pg",
            `<main><a href="vote?id=123&amp;how=un&amp;auth=down-auth">undown</a></main>`
          ),
          url
        );
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchSpy as unknown as typeof fetch,
    });
    const sharedSession = {
      cookieStoreId: "firefox-default",
      incognito: false,
      url: "https://hcker.news/",
    };

    const upvote = driver.dispatchMessage(
      { type: "HN_UPVOTE_ITEM", itemId: 123 },
      { tab: { ...sharedSession, id: 1 } }
    );
    await firstItemReadStarted;
    const downvote = driver.dispatchMessage(
      { type: "HN_DOWNVOTE_ITEM", itemId: 123 },
      { tab: { ...sharedSession, id: 2 } }
    );
    await Promise.resolve();
    await Promise.resolve();
    const callsWhileFirstVoteWasBlocked = [...calls];

    releaseFirstItemRead();
    await expect(Promise.all([upvote, downvote])).resolves.toEqual([
      { ok: true, ledgerKey },
      { ok: true, ledgerKey },
    ]);

    expect(callsWhileFirstVoteWasBlocked).toEqual([
      "https://news.ycombinator.com/item?id=123",
    ]);
    expect(calls).toEqual([
      "https://news.ycombinator.com/item?id=123",
      "https://news.ycombinator.com/vote?id=123&how=up&auth=up-auth",
      "https://news.ycombinator.com/item?id=123",
      "https://news.ycombinator.com/vote?id=123&how=down&auth=down-auth",
    ]);
    expect(driver.storageWrites.at(-1)).toEqual({
      [ledgerKey]: {
        upvoted: {},
        downvoted: { 123: true },
        flagged: {},
        favorited: {},
        hidden: {},
      },
    });
  });

  test("allows votes for different items to start concurrently", async () => {
    const driver = createBackgroundChrome();
    const calls: string[] = [];
    let markFirstItemReadStarted!: () => void;
    let releaseFirstItemRead!: () => void;
    const firstItemReadStarted = new Promise<void>((resolve) => {
      markFirstItemReadStarted = resolve;
    });
    const firstItemReadGate = new Promise<void>((resolve) => {
      releaseFirstItemRead = resolve;
    });
    const fetchSpy = vi.fn(async (rawUrl: string | URL) => {
      const url = String(rawUrl);
      calls.push(url);
      if (url === "https://news.ycombinator.com/item?id=123") {
        markFirstItemReadStarted();
        await firstItemReadGate;
        return response(
          authenticatedPage(
            "pg",
            `<main><a href="vote?id=123&amp;how=un&amp;auth=auth-123">unvote</a></main>`
          ),
          url
        );
      }
      if (url === "https://news.ycombinator.com/item?id=456") {
        return response(
          authenticatedPage(
            "pg",
            `<main><a href="vote?id=456&amp;how=un&amp;auth=auth-456">unvote</a></main>`
          ),
          url
        );
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchSpy as unknown as typeof fetch,
    });
    const sender = {
      tab: {
        cookieStoreId: "firefox-default",
        incognito: false,
        url: "https://hcker.news/",
      },
    };

    const first = driver.dispatchMessage(
      { type: "HN_UPVOTE_ITEM", itemId: 123 },
      sender
    );
    await firstItemReadStarted;
    const second = driver.dispatchMessage(
      { type: "HN_UPVOTE_ITEM", itemId: 456 },
      sender
    );
    await Promise.resolve();
    await Promise.resolve();
    const callsWhileFirstItemWasBlocked = [...calls];

    releaseFirstItemRead();
    await Promise.all([first, second]);

    expect(callsWhileFirstItemWasBlocked).toEqual([
      "https://news.ycombinator.com/item?id=123",
      "https://news.ycombinator.com/item?id=456",
    ]);
  });

  test("releases a queued vote after the preceding action rejects", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:pg";
    const calls: string[] = [];
    let firstItemRead = true;
    let markFirstItemReadStarted!: () => void;
    let releaseFirstItemRead!: () => void;
    const firstItemReadStarted = new Promise<void>((resolve) => {
      markFirstItemReadStarted = resolve;
    });
    const firstItemReadGate = new Promise<void>((resolve) => {
      releaseFirstItemRead = resolve;
    });
    const fetchSpy = vi.fn(async (rawUrl: string | URL) => {
      const url = String(rawUrl);
      calls.push(url);
      if (url === "https://news.ycombinator.com/item?id=123" && firstItemRead) {
        firstItemRead = false;
        markFirstItemReadStarted();
        await firstItemReadGate;
        throw new Error("first fetch failed");
      }
      if (url === "https://news.ycombinator.com/item?id=123") {
        return response(
          authenticatedPage(
            "pg",
            `<main><a href="vote?id=123&amp;how=un&amp;auth=down-auth">undown</a></main>`
          ),
          url
        );
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchSpy as unknown as typeof fetch,
    });
    const sender = {
      tab: {
        cookieStoreId: "firefox-default",
        incognito: false,
        url: "https://hcker.news/",
      },
    };

    const first = driver.dispatchMessage(
      { type: "HN_UPVOTE_ITEM", itemId: 123 },
      sender
    );
    await firstItemReadStarted;
    const second = driver.dispatchMessage(
      { type: "HN_DOWNVOTE_ITEM", itemId: 123 },
      sender
    );
    await Promise.resolve();
    await Promise.resolve();
    const callsWhileFirstVoteWasBlocked = [...calls];

    releaseFirstItemRead();
    await expect(Promise.all([first, second])).resolves.toEqual([
      { ok: false, error: "hn_action_failed" },
      { ok: true, ledgerKey },
    ]);
    expect(callsWhileFirstVoteWasBlocked).toEqual([
      "https://news.ycombinator.com/item?id=123",
    ]);
    expect(calls).toEqual([
      "https://news.ycombinator.com/item?id=123",
      "https://news.ycombinator.com/item?id=123",
    ]);
  });

  test("matches action links with HN goto params and fragments", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc&amp;goto=item%3Fid%3D123#123">upvote</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc&amp;goto=item%3Fid%3D123#123">upvote</a>
            <a href="vote?id=123&amp;how=down&amp;auth=abc&amp;goto=item%3Fid%3D123#123">downvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc&amp;goto=item%3Fid%3D123#123">unvote</a>
          </main>
        `,
        "https://news.ycombinator.com/vote?id=123&how=up&auth=abc&goto=item%3Fid%3D123#123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UPVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });

    expect(fetchDriver.calls[1]).toEqual({
      url: "https://news.ycombinator.com/vote?id=123&how=up&auth=abc&goto=item%3Fid%3D123#123",
      init: {
        credentials: "include",
        cache: "no-store",
      },
    });
  });

  test("accepts HN's flag result page when it renders the unflag link", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="flag?id=123&amp;auth=abc">flag</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="flag?id=123&amp;un=t&amp;auth=abc">unflag</a></main>`,
        "https://news.ycombinator.com/flag?id=123&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_FLAG_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("detects HN's existing flag link without following it", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="flag?id=123&amp;un=t&amp;auth=abc">unflag</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_FLAG_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(1);
  });

  test("keeps flag actions failed when HN still renders the flag link", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="flag?id=123&amp;auth=abc">flag</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="flag?id=123&amp;auth=abc">flag</a></main>`,
        "https://news.ycombinator.com/flag?id=123&auth=abc"
      ),
      response(
        `<main><a href="flag?id=123&amp;auth=abc">flag</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_FLAG_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: false,
      error: "flag_failed",
    });
    expect(fetchDriver.calls).toHaveLength(3);
  });

  test("does not follow HN's unflag link as a flag request", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="flag?id=999&amp;auth=abc">other flag</a>
            <a href="flag?id=123&amp;un=t&amp;auth=abc">unflag</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_FLAG_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(1);
  });

  test("detects HN's existing favorite link without following it", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="fave?id=123&amp;un=t&amp;auth=abc">un-favorite</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_FAVORITE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(1);
  });

  test("ignores action-shaped links in authored story and comment content", async () => {
    const driver = createBackgroundChrome();
    const unchangedPage = `
      <main>
        <a href="fave?id=123&amp;auth=real">favorite</a>
        <span class="titleline">
          <a href="fave?id=123&amp;un=t&amp;auth=bogus">story title link</a>
        </span>
        <div class="toptext">
          <a href="fave?id=123&amp;un=t&amp;auth=bogus">story text link</a>
        </div>
        <div class="commtext c00">
          <a href="fave?id=123&amp;un=t&amp;auth=bogus">comment link</a>
        </div>
      </main>
    `;
    const fetchDriver = createFetch([
      response(unchangedPage, "https://news.ycombinator.com/item?id=123"),
      response(
        unchangedPage,
        "https://news.ycombinator.com/fave?id=123&auth=real"
      ),
      response(unchangedPage, "https://news.ycombinator.com/item?id=123"),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_FAVORITE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: false,
      error: "favorite_failed",
    });
    expect(fetchDriver.calls).toHaveLength(3);
  });

  test("accepts HN's favorite result page when it renders the un-favorite link", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="fave?id=123&amp;auth=abc">favorite</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="fave?id=123&amp;un=t&amp;auth=abc">un-favorite</a></main>`,
        "https://news.ycombinator.com/favorites?id=me"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_FAVORITE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("follows HN's un-favorite link and verifies the favorite link returns", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="fave?id=123&amp;un=t&amp;auth=abc">un-favorite</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="fave?id=123&amp;auth=abc">favorite</a></main>`,
        "https://news.ycombinator.com/fave?id=123&un=t&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UNFAVORITE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("refetches the item page to verify successful un-favorite when HN returns a favorites page without the item", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="fave?id=123&amp;un=t&amp;auth=abc">un-favorite</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="fave?id=999&amp;un=t&amp;auth=abc">other favorite</a></main>`,
        "https://news.ycombinator.com/favorites?id=me"
      ),
      response(
        `<main><a href="fave?id=123&amp;auth=def">favorite</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UNFAVORITE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls.map((call) => call.url)).toEqual([
      "https://news.ycombinator.com/item?id=123",
      "https://news.ycombinator.com/fave?id=123&un=t&auth=abc",
      "https://news.ycombinator.com/item?id=123",
    ]);
  });

  test("accepts HN's hide result page when it renders the un-hide link", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="hide?id=123&amp;auth=abc">hide</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="hide?id=123&amp;un=t&amp;auth=abc">un-hide</a></main>`,
        "https://news.ycombinator.com/hide?id=123&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_HIDE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("does not follow HN's un-hide link as a hide request", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="hide?id=999&amp;auth=abc">other hide</a>
            <a href="hide?id=123&amp;un=t&amp;auth=abc">un-hide</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_HIDE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(1);
  });

  test("follows HN's un-hide link and verifies the hide link returns", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="hide?id=123&amp;un=t&amp;auth=abc">un-hide</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="hide?id=123&amp;auth=abc">hide</a></main>`,
        "https://news.ycombinator.com/hide?id=123&un=t&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UNHIDE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("keeps reversible actions failed when HN still renders the request link", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a></main>`,
        "https://news.ycombinator.com/vote?id=123&how=up&auth=abc"
      ),
      response(
        `<main><a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UPVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: false,
      error: "upvote_failed",
    });
    expect(fetchDriver.calls).toHaveLength(3);
  });

  test("keeps reversible actions failed when the result page has no target state", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="fave?id=123&amp;auth=abc">favorite</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="fave?id=999&amp;un=t&amp;auth=abc">other favorite</a></main>`,
        "https://news.ycombinator.com/favorites?id=me"
      ),
      response(
        `<main><a href="fave?id=999&amp;un=t&amp;auth=abc">other favorite</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_FAVORITE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: false,
      error: "favorite_failed",
    });
    expect(fetchDriver.calls).toHaveLength(3);
  });

  test("accepts HN's downvote result page when it renders the undown link", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="vote?id=123&amp;how=down&amp;auth=abc">downvote</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=down&amp;auth=abc">downvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">undown</a>
          </main>
        `,
        "https://news.ycombinator.com/vote?id=123&how=down&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_DOWNVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("detects HN's existing upvote link without following it", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UPVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(1);
  });

  test("detects HN's existing downvote link without following it", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=down&amp;auth=abc">downvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">undown</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_DOWNVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(1);
  });

  test("does not treat HN's unvote link as an existing downvote", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=down&amp;auth=abc">downvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=down&amp;auth=abc">downvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">undown</a>
          </main>
        `,
        "https://news.ycombinator.com/vote?id=123&how=down&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_DOWNVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("does not treat HN's undown link as an existing upvote", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=down&amp;auth=abc">downvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">undown</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=down&amp;auth=abc">downvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a>
          </main>
        `,
        "https://news.ycombinator.com/vote?id=123&how=up&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UPVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("follows HN's unvote link and verifies the unvote link disappears", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a></main>`,
        "https://news.ycombinator.com/vote?id=123&how=un&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UNVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("does not report unvote success while HN still renders the unvote link", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a>
          </main>
        `,
        "https://news.ycombinator.com/vote?id=123&how=un&auth=abc"
      ),
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UNVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: false,
      error: "unvote_failed",
    });
    expect(fetchDriver.calls).toHaveLength(3);
  });

  test("follows HN's undown link without treating unvote as the same action", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=down&amp;auth=abc">downvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">undown</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `
          <main>
            <a href="vote?id=123&amp;how=down&amp;auth=abc">downvote</a>
            <a href="vote?id=123&amp;how=un&amp;auth=abc">unvote</a>
          </main>
        `,
        "https://news.ycombinator.com/vote?id=123&how=un&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UNDOWN_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("treats exact hide links for other items as misses and detects existing hidden state", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="hide?id=1234">wrong story</a>
            <a href="hide?id=123&un=t&auth=abc">already hidden</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_HIDE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls).toHaveLength(1);
  });

  test("returns not_logged_in without opening a tab in a normal context", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="login?goto=news">login</a>
            <a href="vote?id=123&how=up&auth=abc">upvote</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        {
          tab: {
            id: 1,
            url: "https://hcker.news/",
            incognito: false,
            windowId: 4,
          },
        }
      )
    ).resolves.toEqual({
      ok: false,
      error: "not_logged_in",
    });
    expect(fetchDriver.calls).toHaveLength(1);
    expect(driver.chrome.tabs.create).not.toHaveBeenCalled();
  });

  test("falls back to a ready loading Hacker News tab when background fetch is missing the login session", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:pg";
    driver.setHnTabs([{ id: 7, status: "loading" }]);
    driver.queueTabMessageResponse({ ok: true, username: "pg" });
    const fetchDriver = createFetch([
      response(
        `
          <main>
            <a href="login?goto=news">login</a>
          </main>
        `,
        "https://news.ycombinator.com/item?id=123"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UPVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: true,
      ledgerKey,
    });
    expect(fetchDriver.calls).toHaveLength(1);
    expect(driver.chrome.tabs.query).toHaveBeenCalledWith({
      url: "https://news.ycombinator.com/*",
    });
    expect(driver.chrome.tabs.sendMessage).toHaveBeenCalledWith(7, {
      type: "HN_HELPER_EXECUTE_IN_HN_PAGE",
      payload: { type: "HN_UPVOTE_ITEM", itemId: 123 },
    });
    expect(driver.chrome.tabs.create).not.toHaveBeenCalled();
  });

  test("routes a non-default Firefox context only through its matching HN tab", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:alice";
    driver.setHnTabs([
      {
        id: 7,
        url: "https://news.ycombinator.com/news",
        cookieStoreId: "firefox-container-2",
        incognito: false,
      },
      {
        id: 8,
        url: "https://news.ycombinator.com/news",
        cookieStoreId: "firefox-container-1",
        incognito: false,
      },
      {
        id: 9,
        url: "https://news.ycombinator.com/news",
        cookieStoreId: "firefox-private",
        incognito: true,
      },
    ]);
    driver.queueTabMessageResponse({ ok: true, username: "alice" });
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        {
          tab: {
            id: 1,
            url: "https://hcker.news/",
            cookieStoreId: "firefox-container-2",
            incognito: false,
            windowId: 4,
          },
        }
      )
    ).resolves.toEqual({ ok: true, ledgerKey });

    expect(fetchDriver.calls).toHaveLength(0);
    expect(driver.chrome.tabs.sendMessage).toHaveBeenCalledTimes(2);
    expect(driver.chrome.tabs.sendMessage).toHaveBeenCalledWith(7, {
      type: "HN_HELPER_EXECUTE_IN_HN_PAGE",
      payload: { type: "HN_UPVOTE_ITEM", itemId: 123 },
    });
    expect(driver.chrome.tabs.remove).not.toHaveBeenCalled();
    expect(driver.storageWrites.at(-1)).toEqual({
      [ledgerKey]: {
        upvoted: { 123: true },
        downvoted: {},
        flagged: {},
        favorited: {},
        hidden: {},
      },
    });
  });

  test("persists private Firefox actions in the account ledger", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:private-user";
    driver.setHnTabs([
      {
        id: 7,
        url: "https://news.ycombinator.com/news",
        cookieStoreId: "firefox-default",
        incognito: false,
      },
      {
        id: 8,
        url: "https://news.ycombinator.com/news",
        cookieStoreId: "firefox-container-1",
        incognito: false,
      },
      {
        id: 9,
        url: "https://news.ycombinator.com/news",
        cookieStoreId: "firefox-private",
        incognito: true,
      },
    ]);
    driver.queueTabMessageResponse({ ok: true, username: "private-user" });
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        {
          tab: {
            id: 1,
            url: "https://hcker.news/",
            cookieStoreId: "firefox-private",
            incognito: true,
          },
        }
      )
    ).resolves.toEqual({ ok: true, ledgerKey });

    expect(fetchDriver.calls).toHaveLength(0);
    expect(driver.chrome.tabs.sendMessage).toHaveBeenCalledTimes(2);
    expect(driver.chrome.tabs.sendMessage).toHaveBeenCalledWith(9, {
      type: "HN_HELPER_EXECUTE_IN_HN_PAGE",
      payload: { type: "HN_UPVOTE_ITEM", itemId: 123 },
    });
    expect(driver.storageWrites.at(-1)).toEqual({
      [ledgerKey]: {
        upvoted: { 123: true },
        downvoted: {},
        flagged: {},
        favorited: {},
        hidden: {},
      },
    });
  });

  test("uses a temporary inactive tab when a Firefox container has no matching HN tab", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:alice";
    driver.setHnTabs([
      {
        id: 7,
        url: "https://news.ycombinator.com/news",
        cookieStoreId: "firefox-container-1",
        incognito: false,
      },
      {
        id: 8,
        url: "https://news.ycombinator.com/news",
        cookieStoreId: "firefox-private",
        incognito: true,
      },
    ]);
    driver.queueTabMessageResponse({ ok: true, username: "alice" });
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        {
          tab: {
            id: 1,
            url: "https://hcker.news/",
            cookieStoreId: "firefox-container-2",
            incognito: false,
            windowId: 4,
          },
        }
      )
    ).resolves.toEqual({ ok: true, ledgerKey });

    expect(fetchDriver.calls).toHaveLength(0);
    expect(driver.chrome.tabs.create).toHaveBeenCalledWith({
      active: false,
      openerTabId: 1,
      windowId: 4,
    });
    expect(driver.chrome.tabs.update).toHaveBeenCalledWith(100, {
      url: "https://news.ycombinator.com/",
    });
    expect(driver.chrome.tabs.sendMessage).toHaveBeenCalledWith(100, {
      type: "HN_HELPER_EXECUTE_IN_HN_PAGE",
      payload: { type: "HN_UPVOTE_ITEM", itemId: 123 },
    });
    expect(driver.chrome.tabs.remove).toHaveBeenCalledWith(100);
  });

  test("does not retry an action after messaging an existing HN tab", async () => {
    const driver = createBackgroundChrome();
    driver.setHnTabs([
      {
        id: 7,
        url: "https://news.ycombinator.com/news",
        cookieStoreId: "firefox-container-2",
        incognito: false,
      },
    ]);
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        {
          tab: {
            id: 1,
            url: "https://hcker.news/",
            cookieStoreId: "firefox-container-2",
            incognito: false,
          },
        }
      )
    ).resolves.toEqual({
      ok: false,
      error: "hn_session_context_unavailable",
    });

    expect(driver.chrome.tabs.sendMessage).toHaveBeenCalledTimes(2);
    expect(driver.chrome.tabs.create).not.toHaveBeenCalled();
  });

  test("uses a temporary tab when an existing HN tab has no bridge", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:alice";
    driver.setHnTabs([
      {
        id: 7,
        url: "https://news.ycombinator.com/news",
        cookieStoreId: "firefox-container-2",
        incognito: false,
      },
    ]);
    driver.setHnBridgeUnavailable(7);
    driver.queueTabMessageResponse({ ok: true, username: "alice" });
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        {
          tab: {
            id: 1,
            url: "https://hcker.news/",
            cookieStoreId: "firefox-container-2",
            incognito: false,
            windowId: 4,
          },
        }
      )
    ).resolves.toEqual({ ok: true, ledgerKey });

    expect(driver.chrome.tabs.sendMessage).toHaveBeenCalledWith(7, {
      type: "HN_HELPER_HN_PAGE_READY",
    });
    expect(driver.chrome.tabs.sendMessage).not.toHaveBeenCalledWith(7, {
      type: "HN_HELPER_EXECUTE_IN_HN_PAGE",
      payload: { type: "HN_UPVOTE_ITEM", itemId: 123 },
    });
    expect(driver.chrome.tabs.create).toHaveBeenCalledWith({
      active: false,
      openerTabId: 1,
      windowId: 4,
    });
    expect(driver.chrome.tabs.sendMessage).toHaveBeenCalledWith(100, {
      type: "HN_HELPER_EXECUTE_IN_HN_PAGE",
      payload: { type: "HN_UPVOTE_ITEM", itemId: 123 },
    });
    expect(driver.chrome.tabs.remove).toHaveBeenCalledWith(100);
  });

  test("uses an inactive tab in the sender window for a private non-Firefox context", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:private-user";
    driver.queueTabMessageResponse({ ok: true, username: "private-user" });
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        {
          tab: {
            id: 1,
            url: "https://hcker.news/",
            incognito: true,
            windowId: 4,
          },
        }
      )
    ).resolves.toEqual({ ok: true, ledgerKey });

    expect(fetchDriver.calls).toHaveLength(0);
    expect(driver.chrome.tabs.create).toHaveBeenCalledWith({
      active: false,
      windowId: 4,
    });
    expect(driver.chrome.tabs.update).toHaveBeenCalledWith(100, {
      url: "https://news.ycombinator.com/",
    });
    expect(driver.chrome.tabs.remove).toHaveBeenCalledWith(100);
  });

  test("removes a temporary tab when its Hacker News bridge is unavailable", async () => {
    const driver = createBackgroundChrome();
    driver.setHnBridgeUnavailable(100);
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        {
          tab: {
            id: 1,
            url: "https://hcker.news/",
            cookieStoreId: "firefox-container-2",
            incognito: false,
            windowId: 4,
          },
        }
      )
    ).resolves.toEqual({
      ok: false,
      error: "hn_session_context_unavailable",
    });

    expect(driver.chrome.tabs.sendMessage).toHaveBeenCalledWith(100, {
      type: "HN_HELPER_HN_PAGE_READY",
    });
    expect(driver.chrome.tabs.sendMessage).not.toHaveBeenCalledWith(100, {
      type: "HN_HELPER_EXECUTE_IN_HN_PAGE",
      payload: { type: "HN_UPVOTE_ITEM", itemId: 123 },
    });
    expect(driver.chrome.tabs.remove).toHaveBeenCalledWith(100);
    expect(driver.storageWrites).toHaveLength(0);
  });

  test("stops waiting when a temporary tab closes during navigation", async () => {
    const driver = createBackgroundChrome();
    driver.removeTemporaryTabDuringLoad();
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        {
          tab: {
            id: 1,
            url: "https://hcker.news/",
            cookieStoreId: "firefox-container-2",
            incognito: false,
            windowId: 4,
          },
        }
      )
    ).resolves.toEqual({
      ok: false,
      error: "hn_session_context_unavailable",
    });

    expect(driver.chrome.tabs.sendMessage).not.toHaveBeenCalled();
    expect(driver.chrome.tabs.remove).toHaveBeenCalledWith(100);
    expect(driver.storageWrites).toHaveLength(0);
  });

  test("reports the current HN username from the background session", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:pg";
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
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_HELPER_GET_CURRENT_USER" })
    ).resolves.toEqual({
      ok: true,
      username: "pg",
      ledgerKey,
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

  test("falls back to an open Hacker News tab for current-user reads", async () => {
    const driver = createBackgroundChrome();
    const ledgerKey = "hnHelperPerformedActions:v2:account:pg";
    driver.setHnTabs([{ id: 7 }]);
    driver.queueTabMessageResponse({ ok: true, username: "pg" });
    const fetchDriver = createFetch([
      response(
        `<span class="pagetop"><a href="login?goto=news">login</a></span>`,
        "https://news.ycombinator.com/"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_HELPER_GET_CURRENT_USER" })
    ).resolves.toEqual({
      ok: true,
      username: "pg",
      ledgerKey,
    });
    expect(driver.chrome.tabs.sendMessage).toHaveBeenCalledWith(7, {
      type: "HN_HELPER_GET_CURRENT_USER_IN_HN_PAGE",
    });
    expect(driver.chrome.tabs.create).not.toHaveBeenCalled();
  });

  test("does not open a Hacker News tab for a passive current-user read", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<span class="pagetop"><a href="login?goto=news">login</a></span>`,
        "https://news.ycombinator.com/"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_HELPER_GET_CURRENT_USER" })
    ).resolves.toEqual({
      ok: true,
      username: null,
      ledgerKey: null,
    });
    expect(driver.chrome.tabs.create).not.toHaveBeenCalled();
  });

  test("does not open a Hacker News tab for a private current-user read", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_HELPER_GET_CURRENT_USER" },
        {
          tab: {
            id: 1,
            url: "https://hcker.news/",
            incognito: true,
            windowId: 4,
          },
        }
      )
    ).resolves.toEqual({
      ok: false,
      error: "hn_session_context_unavailable",
    });
    expect(driver.chrome.tabs.create).not.toHaveBeenCalled();
  });

  test("rejects action messages from non-hcker senders", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        { tab: { url: "https://example.com/" } }
      )
    ).resolves.toEqual({
      ok: false,
      error: "invalid_sender",
    });
    expect(fetchDriver.calls).toHaveLength(0);
  });

  test("rejects localhost senders from the production sender policy", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        { tab: { url: "http://localhost:5173/" } }
      )
    ).resolves.toEqual({
      ok: false,
      error: "invalid_sender",
    });
    expect(fetchDriver.calls).toHaveLength(0);
  });

  test("accepts action messages from the development sender policy", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="vote?id=123&how=up&auth=abc">upvote</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<main><a href="vote?id=123&how=un&auth=abc">unvote</a></main>`,
        "https://news.ycombinator.com/vote?id=123&how=up&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
      senderPolicy: {
        senderRules: developmentSenderRules,
      },
    });

    await expect(
      driver.dispatchMessage(
        { type: "HN_UPVOTE_ITEM", itemId: 123 },
        { tab: { url: "http://localhost:5173/" } }
      )
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
    expect(fetchDriver.calls.map((call) => call.url)).toEqual([
      "https://news.ycombinator.com/item?id=123",
      "https://news.ycombinator.com/vote?id=123&how=up&auth=abc",
    ]);
  });

  test("rejects supported action messages with invalid item ids", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UPVOTE_ITEM", itemId: 0 })
    ).resolves.toEqual({
      ok: false,
      error: "invalid_item_id",
    });
    expect(fetchDriver.calls).toHaveLength(0);
  });

  test("rejects reply messages whose raw text exceeds the HN limit", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_REPLY_COMMENT",
        parentId: 123,
        replyTarget: "comment",
        text: `${"a".repeat(15_000)} `,
      })
    ).resolves.toEqual({
      ok: false,
      error: "invalid_reply_text",
    });
    expect(fetchDriver.calls).toHaveLength(0);
  });

  test("does not report action success when the action request lands on a login page", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `<form><input name="acct"><input name="pw"></form>`,
        "https://news.ycombinator.com/login?goto=item"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UPVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: false,
      error: "not_logged_in",
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("does not report action success when HN returns a login form on the action path", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `<main><a href="vote?id=123&amp;how=up&amp;auth=abc">upvote</a></main>`,
        "https://news.ycombinator.com/item?id=123"
      ),
      response(
        `
          <form action="vote" method="post">
            <input type="hidden" name="id" value="123">
            <input type="hidden" name="how" value="up">
            <input type="hidden" name="goto" value="item?id=123">
            <input name="acct">
            <input name="pw">
          </form>
        `,
        "https://news.ycombinator.com/vote?id=123&how=up&auth=abc"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({ type: "HN_UPVOTE_ITEM", itemId: 123 })
    ).resolves.toEqual({
      ok: false,
      error: "not_logged_in",
    });
    expect(fetchDriver.calls).toHaveLength(2);
  });

  test("posts reply form data directly and reports success after HN leaves the reply flow", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <form action="comment">
            <input type="hidden" name="parent" value="456">
            <input type="hidden" name="goto" value="item?id=456">
            <input type="hidden" name="hmac" value="abc">
            <textarea name="text"></textarea>
          </form>
        `,
        "https://news.ycombinator.com/reply?id=456"
      ),
      response(
        `
          <html>
            <body>
              <form action="comment" method="post">
                <input type="hidden" name="parent" value="100">
                <textarea name="text"></textarea>
              </form>
            </body>
          </html>
        `,
        "https://news.ycombinator.com/item?id=456"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_REPLY_COMMENT",
        parentId: 456,
        replyTarget: "comment",
        text: "appreciate the write-up",
      })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });

    expect(fetchDriver.calls[0]).toEqual({
      url: "https://news.ycombinator.com/reply?id=456",
      init: {
        credentials: "include",
        cache: "no-store",
      },
    });
    expect(fetchDriver.calls[1]?.url).toBe(
      "https://news.ycombinator.com/comment"
    );
    expect(fetchDriver.calls[1]?.init).toMatchObject({
      method: "POST",
      credentials: "include",
      redirect: "follow",
      cache: "no-store",
    });

    const body = fetchDriver.calls[1]?.init?.body as URLSearchParams;
    expect(body.get("parent")).toBe("456");
    expect(body.get("goto")).toBe("item?id=456");
    expect(body.get("hmac")).toBe("abc");
    expect(body.get("text")).toBe("appreciate the write-up");
  });

  test("reports story reply success when HN returns the story item page with its top-level form", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <form action="comment">
            <input type="hidden" name="parent" value="789">
            <input type="hidden" name="goto" value="item?id=789">
            <input type="hidden" name="hmac" value="story-hmac">
            <textarea name="text"></textarea>
          </form>
        `,
        "https://news.ycombinator.com/item?id=789"
      ),
      response(
        `
          <html>
            <body>
              <tr class="athing" id="789"></tr>
              <form action="comment" method="post">
                <input type="hidden" name="parent" value="789">
                <textarea name="text"></textarea>
              </form>
            </body>
          </html>
        `,
        "https://news.ycombinator.com/item?id=789"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_REPLY_COMMENT",
        parentId: 789,
        replyTarget: "story",
        text: "top-level reply body",
      })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });

    expect(fetchDriver.calls[0]?.url).toBe(
      "https://news.ycombinator.com/item?id=789"
    );
    expect(fetchDriver.calls[1]?.url).toBe(
      "https://news.ycombinator.com/comment"
    );

    const body = fetchDriver.calls[1]?.init?.body as URLSearchParams;
    expect(body.get("parent")).toBe("789");
    expect(body.get("goto")).toBe("item?id=789");
    expect(body.get("hmac")).toBe("story-hmac");
    expect(body.get("text")).toBe("top-level reply body");
  });

  test("ignores attribute-shaped text inside reply textareas", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <form action="comment">
            <input type="hidden" name="parent" value="456">
            <input type="hidden" name="goto" value="item?id=456">
            <input type="hidden" name="hmac" value="abc">
            <textarea name="text">name="parent" value="999" action="logout"</textarea>
          </form>
        `,
        "https://news.ycombinator.com/reply?id=456"
      ),
      response(
        `<main><a href="item?id=789">front page story</a></main>`,
        "https://news.ycombinator.com/"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_REPLY_COMMENT",
        parentId: 456,
        replyTarget: "comment",
        text: "ignore the old textarea contents",
      })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });

    const body = fetchDriver.calls[1]?.init?.body as URLSearchParams;
    expect(body.get("parent")).toBe("456");
    expect(body.get("text")).toBe("ignore the old textarea contents");
  });

  test("reports reply success when HN redirects the comment POST to the front page", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <form action="comment">
            <input type="hidden" name="parent" value="456">
            <input type="hidden" name="goto" value="">
            <input type="hidden" name="hmac" value="abc">
            <textarea name="text"></textarea>
          </form>
        `,
        "https://news.ycombinator.com/reply?id=456"
      ),
      response(
        `
          <html>
            <body>
              <a href="item?id=789">front page story</a>
            </body>
          </html>
        `,
        "https://news.ycombinator.com/"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_REPLY_COMMENT",
        parentId: 456,
        replyTarget: "comment",
        text: "temporary reply body",
      })
    ).resolves.toEqual({
      ok: true,
      ledgerKey: null,
    });
  });

  test("reports reply_failed when HN keeps the same parent reply form open", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <form action="comment">
            <input type="hidden" name="parent" value="42">
            <textarea name="text"></textarea>
          </form>
        `,
        "https://news.ycombinator.com/reply?id=42"
      ),
      response(
        `
          <form action="comment">
            <input type="hidden" name="parent" value="42">
            <textarea name="text">Still trying</textarea>
          </form>
        `,
        "https://news.ycombinator.com/item?id=42"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_REPLY_COMMENT",
        parentId: 42,
        replyTarget: "comment",
        text: "Still trying",
      })
    ).resolves.toEqual({
      ok: false,
      error: "reply_failed",
    });
  });

  test("reports an unconfirmed reply when the POST response cannot be read", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <form action="comment">
            <input type="hidden" name="parent" value="42">
            <textarea name="text"></textarea>
          </form>
        `,
        "https://news.ycombinator.com/reply?id=42"
      ),
      {
        ok: true,
        url: "https://news.ycombinator.com/item?id=42",
        text: async () => {
          throw new Error("response interrupted");
        },
      },
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_REPLY_COMMENT",
        parentId: 42,
        replyTarget: "comment",
        text: "Possibly posted",
      })
    ).resolves.toEqual({
      ok: false,
      error: "reply_unconfirmed",
    });
  });

  test("reports reply_failed when HN returns a comment rejection page", async () => {
    const driver = createBackgroundChrome();
    const fetchDriver = createFetch([
      response(
        `
          <form action="comment">
            <input type="hidden" name="parent" value="42">
            <textarea name="text"></textarea>
          </form>
        `,
        "https://news.ycombinator.com/reply?id=42"
      ),
      response(
        `<main>Please slow down before posting another comment.</main>`,
        "https://news.ycombinator.com/comment"
      ),
    ]);
    await runScript("background.ts", {
      chrome: driver.chrome,
      fetch: fetchDriver.fetch,
    });

    await expect(
      driver.dispatchMessage({
        type: "HN_REPLY_COMMENT",
        parentId: 42,
        replyTarget: "comment",
        text: "Please post this",
      })
    ).resolves.toEqual({
      ok: false,
      error: "reply_failed",
    });
  });
});
