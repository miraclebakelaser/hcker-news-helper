import { readFile } from "node:fs/promises";
import path from "node:path";

import { Window } from "happy-dom";
import { vi } from "vitest";

import { productionSenderRules } from "../src/lib/sender-policy";
import type { SenderRule } from "../src/lib/sender-policy";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

type RuntimeMessageListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response?: unknown) => void
) => boolean | void;

type StorageChangeListener = (
  changes: Record<string, { newValue?: unknown }>,
  areaName: string
) => void;

type TestTab = {
  cookieStoreId?: string;
  id?: number;
  incognito?: boolean;
  status?: "complete" | "loading";
  url?: string;
  windowId?: number;
};

type TabUpdatedListener = (
  tabId: number,
  changeInfo: { status?: "complete" | "loading" },
  tab: TestTab
) => void;

type TabRemovedListener = (tabId: number) => void;

type TestExtensionApi = {
  action?: {
    onClicked?: {
      addListener: (listener: (tab: { url?: string }) => void) => void;
    };
  };
  runtime?: {
    onMessage?: {
      addListener: (listener: RuntimeMessageListener) => void;
    };
    sendMessage?: (payload: unknown) => Promise<unknown>;
  };
  storage?: {
    local?: {
      get: (key: string) => Promise<Record<string, unknown>>;
      set?: (value: Record<string, unknown>) => Promise<void>;
    };
    onChanged?: {
      addListener: (listener: StorageChangeListener) => void;
    };
  };
  tabs?: {
    create?: (createProperties: {
      active?: boolean;
      openerTabId?: number;
      url?: string;
      windowId?: number;
    }) => Promise<TestTab>;
    onRemoved?: {
      addListener: (listener: TabRemovedListener) => void;
      removeListener: (listener: TabRemovedListener) => void;
    };
    onUpdated?: {
      addListener: (listener: TabUpdatedListener) => void;
      removeListener: (listener: TabUpdatedListener) => void;
    };
    query: (queryInfo: { url: string }) => Promise<TestTab[]>;
    remove?: (tabId: number) => Promise<void>;
    sendMessage: (tabId: number, message: unknown) => Promise<unknown>;
    update?: (
      tabId: number,
      updateProperties: { url: string }
    ) => Promise<TestTab>;
  };
};

export interface ScriptRunOptions {
  chrome?: TestExtensionApi;
  fetch?: typeof fetch;
  html?: string;
  senderPolicy?: {
    senderRules?: SenderRule[];
  };
  url?: string;
}

export interface ScriptHarness {
  document: Window["document"];
  window: Window;
}

function createExtensionApi(chrome: TestExtensionApi | undefined) {
  const onMessage = chrome?.runtime?.onMessage ?? {
    addListener() {
      throw new Error("runtime.onMessage unavailable");
    },
  };
  const onClicked = chrome?.action?.onClicked ?? {
    addListener() {
      throw new Error("action.onClicked unavailable");
    },
  };
  const onChanged = chrome?.storage?.onChanged ?? {
    addListener() {
      throw new Error("storage.onChanged unavailable");
    },
  };
  const onRemoved = chrome?.tabs?.onRemoved ?? {
    addListener() {
      throw new Error("tabs.onRemoved unavailable");
    },
    removeListener() {
      throw new Error("tabs.onRemoved unavailable");
    },
  };
  const onUpdated = chrome?.tabs?.onUpdated ?? {
    addListener() {
      throw new Error("tabs.onUpdated unavailable");
    },
    removeListener() {
      throw new Error("tabs.onUpdated unavailable");
    },
  };
  return {
    action: {
      onClicked,
    },
    runtime: {
      onMessage,
      sendMessage(payload: unknown) {
        const sendMessage = chrome?.runtime?.sendMessage;
        if (!sendMessage) {
          return Promise.reject(new Error("runtime.sendMessage unavailable"));
        }
        return sendMessage(payload);
      },
    },
    storage: {
      local: {
        get(key: string) {
          const get = chrome?.storage?.local?.get;
          if (!get) {
            return Promise.reject(new Error("storage.local.get unavailable"));
          }
          return get(key);
        },
        set(value: Record<string, unknown>) {
          const set = chrome?.storage?.local?.set;
          if (!set) {
            return Promise.reject(new Error("storage.local.set unavailable"));
          }
          return set(value);
        },
      },
      onChanged,
    },
    tabs: {
      create(createProperties: {
        active?: boolean;
        openerTabId?: number;
        url?: string;
        windowId?: number;
      }) {
        const create = chrome?.tabs?.create;
        if (!create) {
          return Promise.reject(new Error("tabs.create unavailable"));
        }
        return create(createProperties);
      },
      onRemoved,
      onUpdated,
      query(queryInfo: { url: string }) {
        const query = chrome?.tabs?.query;
        if (!query) {
          return Promise.reject(new Error("tabs.query unavailable"));
        }
        return query(queryInfo);
      },
      remove(tabId: number) {
        const remove = chrome?.tabs?.remove;
        if (!remove) {
          return Promise.reject(new Error("tabs.remove unavailable"));
        }
        return remove(tabId);
      },
      sendMessage(tabId: number, message: unknown) {
        const sendMessage = chrome?.tabs?.sendMessage;
        if (!sendMessage) {
          return Promise.reject(new Error("tabs.sendMessage unavailable"));
        }
        return sendMessage(tabId, message);
      },
      async update(tabId: number, updateProperties: { url: string }) {
        const update = chrome?.tabs?.update;
        if (!update) {
          throw new Error("tabs.update unavailable");
        }
        await update(tabId, updateProperties);
      },
    },
  };
}

function installWindowGlobals(window: Window, options: ScriptRunOptions) {
  Object.assign(window, {
    console,
    fetch: options.fetch,
    globalThis: window,
    self: window,
    setInterval,
    setTimeout,
    clearInterval,
    clearTimeout,
    queueMicrotask,
  });

  Object.assign(globalThis, {
    window,
    document: window.document,
    navigator: window.navigator,
    location: window.location,
    Event: window.Event,
    MouseEvent: window.MouseEvent,
    MessageEvent: window.MessageEvent,
    HTMLElement: window.HTMLElement,
    HTMLButtonElement: window.HTMLButtonElement,
    HTMLTextAreaElement: window.HTMLTextAreaElement,
    Element: window.Element,
    MutationObserver: window.MutationObserver,
    Node: window.Node,
    fetch: options.fetch,
  });
}

async function appendHelperStyles(document: Window["document"]) {
  const cssSource = await readFile(
    path.resolve(REPO_ROOT, "src/lib/helper-ui.css"),
    "utf8"
  );
  const style = document.createElement("style");
  style.textContent = cssSource;
  document.head.appendChild(style);
}

export async function runScript(
  filename: "background.ts" | "hcker.content.ts" | "hn.content.ts",
  options: ScriptRunOptions = {}
): Promise<ScriptHarness> {
  vi.resetModules();

  const window = new Window({
    url: options.url ?? "https://example.com/",
  });

  if (options.html) {
    window.document.body.innerHTML = options.html;
  }
  if (filename === "hcker.content.ts") {
    await appendHelperStyles(window.document);
  }

  installWindowGlobals(window, options);
  const extensionApi = createExtensionApi(options.chrome);

  if (filename === "background.ts") {
    const background = await import("../src/entrypoints/background");
    background.initBackground({
      extensionApi,
      senderRules: options.senderPolicy?.senderRules ?? productionSenderRules,
    });
  } else if (filename === "hcker.content.ts") {
    const hckerContent = await import("../src/entrypoints/hcker.content");
    hckerContent.initHckerContentScript(extensionApi);
  } else {
    const hnContent = await import("../src/entrypoints/hn.content");
    hnContent.initHnBridgeContentScript(extensionApi);
  }

  return {
    document: window.document,
    window,
  };
}

export async function flushMicrotasks(turns = 10) {
  if (turns <= 0) return;
  await Promise.resolve();
  return flushMicrotasks(turns - 1);
}
