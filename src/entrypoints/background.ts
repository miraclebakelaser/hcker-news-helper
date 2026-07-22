import { browser } from "wxt/browser";
import type { Browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";

import * as HnActions from "../lib/actions";
import type {
  HnHelperActionResult,
  HnHelperCurrentUserResult,
  HnHelperMessage,
  HnHelperSessionResult,
} from "../lib/actions";
import * as HnActionRunner from "../lib/hn-action-runner";
import * as PerformedActions from "../lib/performed-actions";
import { getSenderRules, isAllowedSenderUrl } from "../lib/sender-policy";
import type { SenderRule } from "../lib/sender-policy";

const GET_CURRENT_USER_MESSAGE_TYPE = "HN_HELPER_GET_CURRENT_USER";
const HN_ACTION_BRIDGE_MESSAGE_TYPE = "HN_HELPER_EXECUTE_IN_HN_PAGE";
const HN_BRIDGE_READY_MESSAGE_TYPE = "HN_HELPER_HN_PAGE_READY";
const HN_CURRENT_USER_BRIDGE_MESSAGE_TYPE =
  "HN_HELPER_GET_CURRENT_USER_IN_HN_PAGE";
const HCKER_NEWS_URL = "https://hcker.news/";
const HN_FRONTPAGE_PATHS = new Set(["/", "/news", "/front"]);
const HN_COMMENT_HASH_RE = /^#c?(?<commentId>\d+)$/i;
const FIREFOX_DEFAULT_COOKIE_STORE_ID = "firefox-default";
const FIREFOX_CONTAINER_COOKIE_STORE_PREFIX = "firefox-container-";
const HN_TAB_LOAD_TIMEOUT_MS = 15_000;

type BrowserSessionContext = {
  cookieStoreId: string | null;
  incognito: boolean;
  tabId: number | null;
  windowId: number | null;
};

type ExtensionTab = {
  cookieStoreId?: string;
  id?: number;
  incognito?: boolean;
  status?: Browser.tabs.Tab["status"];
  url?: string;
  windowId?: number;
};

type TabUpdatedListener = (
  tabId: number,
  changeInfo: { status?: ExtensionTab["status"] },
  tab: ExtensionTab
) => void;

type TabRemovedListener = (tabId: number) => void;

type HnPageMessageSender = (
  context: BrowserSessionContext,
  message: unknown
) => Promise<unknown | null>;

type ExtensionApi = {
  action: {
    onClicked: {
      addListener: (listener: (tab: { url?: string }) => void) => void;
    };
  };
  runtime: {
    onMessage: {
      addListener: (
        listener: (
          message: unknown,
          sender: unknown,
          sendResponse: (response?: unknown) => void
        ) => boolean | void
      ) => void;
    };
  };
  storage: {
    local: {
      get: (key: string) => Promise<Record<string, unknown>>;
      set: (value: Record<string, unknown>) => Promise<void>;
    };
  };
  tabs: {
    create: (createProperties: {
      active?: boolean;
      openerTabId?: number;
      url?: string;
      windowId?: number;
    }) => Promise<ExtensionTab>;
    onRemoved: {
      addListener: (listener: TabRemovedListener) => void;
      removeListener: (listener: TabRemovedListener) => void;
    };
    onUpdated: {
      addListener: (listener: TabUpdatedListener) => void;
      removeListener: (listener: TabUpdatedListener) => void;
    };
    query: (queryInfo: { url: string }) => Promise<ExtensionTab[]>;
    remove: (tabId: number) => Promise<void>;
    sendMessage: (tabId: number, message: unknown) => Promise<unknown>;
    update: (tabId: number, updateProperties: { url: string }) => Promise<void>;
  };
};

function createDefaultExtensionApi(): ExtensionApi {
  return {
    action: browser.action,
    runtime: browser.runtime,
    storage: browser.storage,
    tabs: {
      create: (createProperties) => browser.tabs.create(createProperties),
      onRemoved: browser.tabs.onRemoved,
      onUpdated: browser.tabs.onUpdated,
      query: (queryInfo) => browser.tabs.query(queryInfo),
      remove: (tabId) => browser.tabs.remove(tabId),
      sendMessage: (tabId, message) => browser.tabs.sendMessage(tabId, message),
      update: async (tabId, updateProperties) => {
        await browser.tabs.update(tabId, updateProperties);
      },
    },
  };
}

function getMessageType(message: unknown) {
  return message && typeof message === "object"
    ? (message as { type?: unknown }).type
    : undefined;
}

function getPositiveIntegerParam(url: URL, key: string) {
  return HnActions.parsePositiveSafeInteger(url.searchParams.get(key));
}

function getCommentIdFromHash(hash: string) {
  const match = hash.match(HN_COMMENT_HASH_RE);
  return HnActions.parsePositiveSafeInteger(match?.groups?.commentId);
}

export function getHckerNewsUrlForHnUrl(rawUrl: string | undefined) {
  if (!rawUrl) return HCKER_NEWS_URL;

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return HCKER_NEWS_URL;
  }

  if (url.origin !== HnActions.hnOrigin) {
    return HCKER_NEWS_URL;
  }

  if (url.pathname === "/item") {
    const itemId = getPositiveIntegerParam(url, "id");
    if (!itemId) return HCKER_NEWS_URL;

    const hckerUrl = new URL(HCKER_NEWS_URL);
    const commentId = getCommentIdFromHash(url.hash);
    if (commentId) {
      hckerUrl.searchParams.set("comments", String(itemId));
      hckerUrl.searchParams.set("comment", String(commentId));
    } else {
      hckerUrl.searchParams.set("item", String(itemId));
    }
    return hckerUrl.toString();
  }

  if (HN_FRONTPAGE_PATHS.has(url.pathname)) {
    const hckerUrl = new URL(HCKER_NEWS_URL);
    hckerUrl.searchParams.set("view", "frontpage");
    return hckerUrl.toString();
  }

  return HCKER_NEWS_URL;
}

async function openHckerNewsForTab(
  extensionApi: ExtensionApi,
  tab: { url?: string }
) {
  const url = getHckerNewsUrlForHnUrl(tab.url);
  await extensionApi.tabs.create({ url });
}

function ignoreTabOpenError() {
  return null;
}

function getAllowedSenderContext(
  sender: Browser.runtime.MessageSender,
  rules: SenderRule[]
): BrowserSessionContext | null {
  const senderTab = sender.tab;
  const senderUrl = senderTab?.url;
  if (!senderUrl) return null;

  try {
    if (!isAllowedSenderUrl(new URL(senderUrl), rules)) return null;
  } catch {
    return null;
  }

  const firefoxTab = senderTab as typeof senderTab & {
    cookieStoreId?: unknown;
  };
  return {
    cookieStoreId:
      typeof firefoxTab.cookieStoreId === "string"
        ? firefoxTab.cookieStoreId
        : null,
    incognito: senderTab.incognito === true,
    tabId: typeof senderTab.id === "number" ? senderTab.id : null,
    windowId:
      typeof senderTab.windowId === "number" ? senderTab.windowId : null,
  };
}

async function sendHnPageMessage(
  extensionApi: ExtensionApi,
  tabId: number,
  message: unknown
) {
  try {
    return await extensionApi.tabs.sendMessage(tabId, message);
  } catch {
    return null;
  }
}

async function isHnBridgeReady(extensionApi: ExtensionApi, tabId: number) {
  return (
    (await sendHnPageMessage(extensionApi, tabId, {
      type: HN_BRIDGE_READY_MESSAGE_TYPE,
    })) === true
  );
}

async function findReadyHnPageTab(
  extensionApi: ExtensionApi,
  context: BrowserSessionContext
) {
  let queriedTabs: ExtensionTab[];
  try {
    queriedTabs = await extensionApi.tabs.query({
      url: `${HnActions.hnOrigin}/*`,
    });
  } catch {
    return null;
  }

  const tabs = queriedTabs.filter(
    (tab) =>
      typeof tab.id === "number" &&
      (tab.cookieStoreId ?? null) === context.cookieStoreId &&
      (tab.incognito === true) === context.incognito
  );

  async function findReadyTabAt(index: number): Promise<number | null> {
    const tabId = tabs[index]?.id;
    if (typeof tabId !== "number") return null;
    if (await isHnBridgeReady(extensionApi, tabId)) return tabId;
    return findReadyTabAt(index + 1);
  }

  return findReadyTabAt(0);
}

function isHnTab(tab: ExtensionTab) {
  if (!tab.url) return false;

  try {
    return new URL(tab.url).origin === HnActions.hnOrigin;
  } catch {
    return false;
  }
}

function isTabInContext(tab: ExtensionTab, context: BrowserSessionContext) {
  return (
    (tab.cookieStoreId ?? null) === context.cookieStoreId &&
    (tab.incognito === true) === context.incognito &&
    (context.windowId === null || tab.windowId === context.windowId)
  );
}

async function closeTab(extensionApi: ExtensionApi, tabId: number) {
  try {
    await extensionApi.tabs.remove(tabId);
  } catch {
    // The temporary tab may already be closed.
  }
}

async function createTemporaryHnTab(
  extensionApi: ExtensionApi,
  context: BrowserSessionContext
) {
  if (context.windowId === null) return null;

  const createProperties: {
    active: false;
    openerTabId?: number;
    windowId: number;
  } = {
    active: false,
    windowId: context.windowId,
  };
  if (
    context.cookieStoreId?.startsWith(FIREFOX_CONTAINER_COOKIE_STORE_PREFIX)
  ) {
    if (context.tabId === null) return null;
    // Related Firefox tabs inherit the opener's container without cookie access.
    createProperties.openerTabId = context.tabId;
  }

  let tab: ExtensionTab;
  try {
    tab = await extensionApi.tabs.create(createProperties);
  } catch {
    return null;
  }

  if (typeof tab.id !== "number") return null;
  if (isTabInContext(tab, context)) return tab.id;

  await closeTab(extensionApi, tab.id);
  return null;
}

async function loadTemporaryHnTab(extensionApi: ExtensionApi, tabId: number) {
  const controller = new AbortController();
  const finished = new Promise<Event>((resolve) => {
    controller.signal.addEventListener("abort", resolve, { once: true });
  });
  let loaded = false;

  const handleUpdated: TabUpdatedListener = (updatedTabId, changeInfo, tab) => {
    if (
      updatedTabId === tabId &&
      changeInfo.status === "complete" &&
      isHnTab(tab)
    ) {
      loaded = true;
      controller.abort();
    }
  };
  const handleRemoved: TabRemovedListener = (removedTabId) => {
    if (removedTabId === tabId) controller.abort();
  };

  extensionApi.tabs.onUpdated.addListener(handleUpdated);
  extensionApi.tabs.onRemoved.addListener(handleRemoved);
  const timeout = setTimeout(() => controller.abort(), HN_TAB_LOAD_TIMEOUT_MS);

  try {
    extensionApi.tabs
      .update(tabId, { url: `${HnActions.hnOrigin}/` })
      .catch(() => controller.abort());
    await finished;
    return loaded;
  } finally {
    clearTimeout(timeout);
    extensionApi.tabs.onUpdated.removeListener(handleUpdated);
    extensionApi.tabs.onRemoved.removeListener(handleRemoved);
  }
}

function requiresHnPageContext(context: BrowserSessionContext) {
  return (
    context.incognito ||
    (context.cookieStoreId !== null &&
      context.cookieStoreId !== FIREFOX_DEFAULT_COOKIE_STORE_ID)
  );
}

async function sendHnPageMessageInContext(
  extensionApi: ExtensionApi,
  context: BrowserSessionContext,
  message: unknown
) {
  const existingTabId = await findReadyHnPageTab(extensionApi, context);
  if (existingTabId !== null) {
    return sendHnPageMessage(extensionApi, existingTabId, message);
  }

  if (!requiresHnPageContext(context)) return null;

  const temporaryTabId = await createTemporaryHnTab(extensionApi, context);
  if (temporaryTabId === null) return null;

  try {
    const loaded = await loadTemporaryHnTab(extensionApi, temporaryTabId);
    if (!loaded) return null;
    if (!(await isHnBridgeReady(extensionApi, temporaryTabId))) return null;
    return await sendHnPageMessage(extensionApi, temporaryTabId, message);
  } finally {
    await closeTab(extensionApi, temporaryTabId);
  }
}

function createTaskQueue() {
  const tails = new Map<string, Promise<unknown>>();

  return function enqueue<T>(key: string, task: () => Promise<T>) {
    const previous = tails.get(key) ?? Promise.resolve();
    const result = previous.then(task);
    const tail = result.then(
      () => null,
      () => null
    );
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return result;
  };
}

function getHnSessionQueueKey(context: BrowserSessionContext) {
  return [
    context.incognito ? "private" : "normal",
    encodeURIComponent(context.cookieStoreId ?? "default"),
  ].join(":");
}

function createHnPageMessageSender(
  extensionApi: ExtensionApi
): HnPageMessageSender {
  const enqueue = createTaskQueue();

  return (context, message) =>
    enqueue(getHnSessionQueueKey(context), () =>
      sendHnPageMessageInContext(extensionApi, context, message)
    );
}

async function executeHnActionInHnTab(
  sendMessageInHnContext: HnPageMessageSender,
  context: BrowserSessionContext,
  message: HnHelperMessage
) {
  const response = await sendMessageInHnContext(context, {
    type: HN_ACTION_BRIDGE_MESSAGE_TYPE,
    payload: message,
  });

  return response as HnHelperSessionResult | null;
}

async function executeHnAction(
  sendMessageInHnContext: HnPageMessageSender,
  context: BrowserSessionContext,
  message: HnHelperMessage
) {
  if (requiresHnPageContext(context)) {
    const bridgedResult = await executeHnActionInHnTab(
      sendMessageInHnContext,
      context,
      message
    );
    return (
      bridgedResult ?? {
        ok: false as const,
        error: "hn_session_context_unavailable",
      }
    );
  }

  const directResult = await HnActionRunner.executeHnAction(message);
  if (directResult.ok || directResult.error !== "not_logged_in") {
    return directResult;
  }

  const bridgedResult = await executeHnActionInHnTab(
    sendMessageInHnContext,
    context,
    message
  );
  return bridgedResult ?? directResult;
}

function createPerformedActionWriter(
  storage: ExtensionApi["storage"]["local"]
) {
  let previousWrite: Promise<unknown> = Promise.resolve();

  return (
    storageKey: string,
    action: PerformedActions.StateChange,
    itemId: number
  ) => {
    const write = previousWrite.then(async () => {
      const data = await storage.get(storageKey);
      const current = PerformedActions.read(data[storageKey]);
      const next = PerformedActions.apply(current, action, itemId);
      await storage.set({ [storageKey]: next });
    });

    // The caller still receives the rejection; only the queue tail recovers.
    previousWrite = write.catch(() => null);
    return write;
  };
}

function getLedgerKey(username: string | null) {
  return username ? PerformedActions.storageKeyForAccount(username) : null;
}

async function executeAndRecordHnAction(
  sendMessageInHnContext: HnPageMessageSender,
  recordPerformedAction: ReturnType<typeof createPerformedActionWriter>,
  context: BrowserSessionContext,
  message: HnHelperMessage
): Promise<HnHelperActionResult> {
  const result = await executeHnAction(
    sendMessageInHnContext,
    context,
    message
  );
  if (!result.ok) return result;

  const ledgerKey = getLedgerKey(result.username);

  const stateChange = HnActions.getStateChange(message.type);
  if (stateChange && ledgerKey) {
    try {
      await recordPerformedAction(
        ledgerKey,
        stateChange,
        HnActions.getMessageItemId(message)
      );
    } catch (error) {
      console.warn("Failed to persist performed Hacker News action", error);
    }
  }

  return { ok: true, ledgerKey };
}

async function getCurrentUserInOpenHnTab(
  extensionApi: ExtensionApi,
  context: BrowserSessionContext
) {
  const tabId = await findReadyHnPageTab(extensionApi, context);
  if (tabId === null) return null;

  const response = await sendHnPageMessage(extensionApi, tabId, {
    type: HN_CURRENT_USER_BRIDGE_MESSAGE_TYPE,
  });

  return response as HnHelperSessionResult | null;
}

function addLedgerKey(
  result: HnHelperSessionResult
): HnHelperCurrentUserResult {
  if (!result.ok) return result;
  return {
    ...result,
    ledgerKey: getLedgerKey(result.username),
  };
}

async function getCurrentUser(
  extensionApi: ExtensionApi,
  context: BrowserSessionContext
): Promise<HnHelperCurrentUserResult> {
  if (requiresHnPageContext(context)) {
    const bridgedResult = await getCurrentUserInOpenHnTab(
      extensionApi,
      context
    );
    if (!bridgedResult) {
      return { ok: false, error: "hn_session_context_unavailable" };
    }
    return addLedgerKey(bridgedResult);
  }

  const directResult = await HnActionRunner.getCurrentUser();
  if (directResult.ok && directResult.username) {
    return addLedgerKey(directResult);
  }

  const bridgedResult = await getCurrentUserInOpenHnTab(extensionApi, context);
  return addLedgerKey(bridgedResult ?? directResult);
}

function getActionConflictFamily(message: HnHelperMessage) {
  const state = HnActions.getStateChange(message.type)?.state;
  if (!state) return null;
  return state === "upvoted" || state === "downvoted" ? "vote" : state;
}

function getActionQueueKey(
  context: BrowserSessionContext,
  message: HnHelperMessage
) {
  const family = getActionConflictFamily(message);
  if (!family) return null;

  return [
    context.incognito ? "private" : "normal",
    encodeURIComponent(context.cookieStoreId ?? "default"),
    family,
    HnActions.getMessageItemId(message),
  ].join(":");
}

export function initBackground({
  extensionApi = createDefaultExtensionApi(),
  senderRules = getSenderRules(),
}: {
  extensionApi?: ExtensionApi;
  senderRules?: SenderRule[];
} = {}) {
  const recordPerformedAction = createPerformedActionWriter(
    extensionApi.storage.local
  );
  const enqueueAction = createTaskQueue();
  const sendMessageInHnContext = createHnPageMessageSender(extensionApi);

  extensionApi.action.onClicked.addListener((tab) => {
    openHckerNewsForTab(extensionApi, tab).catch(ignoreTabOpenError);
  });

  extensionApi.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (getMessageType(msg) === GET_CURRENT_USER_MESSAGE_TYPE) {
      const context = getAllowedSenderContext(
        sender as Browser.runtime.MessageSender,
        senderRules
      );
      if (!context) {
        sendResponse({ ok: false, error: "invalid_sender" });
        return false;
      }

      getCurrentUser(extensionApi, context)
        .then(sendResponse)
        .catch(() => {
          sendResponse({ ok: false, error: "current_user_failed" });
        });

      return true;
    }

    if (!HnActions.isSupportedMessageType(getMessageType(msg))) {
      return false;
    }

    const context = getAllowedSenderContext(
      sender as Browser.runtime.MessageSender,
      senderRules
    );
    if (!context) {
      sendResponse({ ok: false, error: "invalid_sender" });
      return false;
    }

    const validation = HnActions.validateMessage(msg);
    if (!validation.ok) {
      sendResponse({ ok: false, error: validation.error });
      return false;
    }

    const execute = () =>
      executeAndRecordHnAction(
        sendMessageInHnContext,
        recordPerformedAction,
        context,
        validation.payload
      );
    const queueKey = getActionQueueKey(context, validation.payload);
    const result = queueKey ? enqueueAction(queueKey, execute) : execute();

    result.then(sendResponse).catch(() => {
      sendResponse({ ok: false, error: "hn_action_failed" });
    });

    return true;
  });
}

export default defineBackground(() => {
  initBackground();
});
