import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";

import "../lib/helper-ui.css";
import type {
  HnHelperActionResult,
  HnHelperDomAction,
  HnHelperMessage,
  HnHelperReplyTarget,
} from "../lib/actions";
import * as ContentHnActions from "../lib/actions";
import { installHnSessionBridge } from "../lib/hn-session-bridge";
import {
  showNotLoggedInNotice,
  showSuccessNotice,
  showTextNotice,
} from "../lib/notice";
import * as PerformedActions from "../lib/performed-actions";

type ExtensionApi = {
  runtime: {
    sendMessage: (payload: unknown) => Promise<unknown>;
  };
  storage: {
    local: {
      get: (key: string) => Promise<Record<string, unknown>>;
    };
    onChanged: {
      addListener: (
        listener: (
          changes: Record<string, { newValue?: unknown }>,
          areaName: string
        ) => void
      ) => void;
    };
  };
};
type ReplySubmitAction = {
  itemIdAttr: HnHelperDomAction["itemIdAttr"];
  replyTarget: HnHelperReplyTarget;
};

let extensionApi: ExtensionApi = browser;

const EXTENSION_INSTALLED_CLASS = "hcker-news-helper-installed";
const STORY_REPLY_SUPPORTED_CLASS = "hcker-news-helper-story-reply-supported";
const HOST_ACTION_ATTR = "data-hn-action";
const HOST_ACTION_ALTERNATE_ATTR = "data-hn-action-alternate";
const HOST_ACTION_PRIMARY_ATTR = "data-hn-action-primary";
const HOST_REPLY_COMPOSER_ATTR = "data-hn-reply-composer";
const HOST_REPLY_CANCEL_ATTR = "data-hn-reply-cancel";
const HOST_REPLY_TOGGLE_ATTR = "data-hn-reply-toggle";
const ACTION_PENDING_ATTR = "data-hn-action-pending";
const PENDING_SPINNER_CLASS = "hn-helper-pending-spinner";
const REPLY_SUBMITTING_ATTR = "data-hn-reply-submitting";
const HELPER_ACTION_ATTR = "data-hn-helper-action";
const HELPER_ACTION_OWNED_ATTR = "data-hn-helper-owned";
const REPLY_COMPOSER_SELECTOR = `[${HOST_REPLY_COMPOSER_ATTR}]`;
const REPLY_SUBMIT_SELECTOR = `[${HOST_ACTION_ATTR}="reply-comment-submit"], [${HOST_ACTION_ATTR}="reply-story-submit"]`;
const REPLY_SUBMIT_ACTIONS = {
  "reply-comment-submit": {
    itemIdAttr: "data-hn-comment-id",
    replyTarget: "comment",
  },
  "reply-story-submit": {
    itemIdAttr: "data-hn-story-id",
    replyTarget: "story",
  },
} as const satisfies Record<string, ReplySubmitAction>;
type ReplySubmitActionName = keyof typeof REPLY_SUBMIT_ACTIONS;
const HN_ACTION_FAILED_MESSAGE =
  "Hacker News could not complete that action. Try again in a moment.";
const HN_REPLY_FAILED_MESSAGE =
  "Hacker News did not accept that reply. Check the text and try again.";
const HN_REPLY_UNCONFIRMED_MESSAGE =
  "Hacker News may have posted this reply. Check Hacker News before trying again.";
const HN_REPLY_SUCCESS_MESSAGE = "Comment posted to Hacker News.";
const HN_SESSION_CONTEXT_UNAVAILABLE_MESSAGE =
  "Could not access your Hacker News session in this browser context. Try again.";

let performedActions: PerformedActions.Ledger = PerformedActions.empty();
let activePerformedActionsStorageKey: string | null = null;

function markExtensionPresent() {
  document.documentElement.classList.add(
    EXTENSION_INSTALLED_CLASS,
    STORY_REPLY_SUPPORTED_CLASS
  );
}

function markExtensionAbsent() {
  document.documentElement.classList.remove(
    EXTENSION_INSTALLED_CLASS,
    STORY_REPLY_SUPPORTED_CLASS
  );
}

function isHostActionControl(el: unknown): el is HTMLElement {
  return el instanceof HTMLElement && el.hasAttribute(HOST_ACTION_ATTR);
}

function isOwnedActionControl(el: unknown): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    el.getAttribute(HELPER_ACTION_OWNED_ATTR) === "true" &&
    el.hasAttribute(HELPER_ACTION_ATTR)
  );
}

function getReplySubmitAction(action: string): ReplySubmitAction | null {
  return Object.hasOwn(REPLY_SUBMIT_ACTIONS, action)
    ? REPLY_SUBMIT_ACTIONS[action as ReplySubmitActionName]
    : null;
}

function getActionControlLabel(action: string, source: HTMLElement) {
  if (getReplySubmitAction(action)) {
    return source.textContent?.trim() || "Send";
  }

  return (
    ContentHnActions.getDomAction(action)?.label ??
    source.textContent?.trim() ??
    ""
  );
}

function readItemId(el: Element, attr: HnHelperDomAction["itemIdAttr"]) {
  return ContentHnActions.parsePositiveSafeInteger(el.getAttribute(attr));
}

function copyHostActionAttributes(
  source: HTMLElement,
  control: HTMLButtonElement,
  action: string,
  itemIdAttr: HnHelperDomAction["itemIdAttr"]
) {
  for (const attr of source.attributes) {
    if (attr.name.toLowerCase().startsWith("on")) continue;
    control.setAttribute(attr.name, attr.value);
  }
  control.type = "button";
  control.setAttribute(HOST_ACTION_ATTR, action);
  control.setAttribute(HELPER_ACTION_ATTR, action);
  control.setAttribute(HELPER_ACTION_OWNED_ATTR, "true");
  if (source.hasAttribute(HOST_ACTION_ALTERNATE_ATTR)) {
    control.setAttribute(HOST_ACTION_PRIMARY_ATTR, action);
  }
  const itemId = source.getAttribute(itemIdAttr);
  if (itemId) control.setAttribute(itemIdAttr, itemId);
  if (!control.hasAttribute("aria-label")) {
    const ariaLabel = getActionControlLabel(action, source);
    control.setAttribute("aria-label", ariaLabel);
  }
  control.replaceChildren(...source.cloneNode(true).childNodes);
}

function createOwnedActionControl(
  source: HTMLElement,
  action: string,
  itemIdAttr: HnHelperDomAction["itemIdAttr"]
) {
  const control = document.createElement("button");
  control.type = "button";
  copyHostActionAttributes(source, control, action, itemIdAttr);
  return control;
}

// Replacing host controls gives the helper elements it owns fully: stable
// labels, pending states, hiding, and no direct click listeners from the page.
function promoteHostActionControl(source: Element): HTMLElement | null {
  if (!isHostActionControl(source)) return null;
  if (
    source.getAttribute(HELPER_ACTION_OWNED_ATTR) === "true" &&
    source.hasAttribute(HELPER_ACTION_ATTR)
  ) {
    return source;
  }

  const action = source.getAttribute(HOST_ACTION_ATTR);
  if (!action) return null;

  const itemIdAttr =
    getReplySubmitAction(action)?.itemIdAttr ??
    ContentHnActions.getDomAction(action)?.itemIdAttr;
  if (!itemIdAttr || readItemId(source, itemIdAttr) == null) return null;

  const control = createOwnedActionControl(source, action, itemIdAttr);
  source.replaceWith(control);
  return control;
}

function promoteHostActionControlsInRoot(root: ParentNode) {
  const candidates: Element[] = [];
  if (isHostActionControl(root)) {
    candidates.push(root);
  }
  candidates.push(...root.querySelectorAll(`[${HOST_ACTION_ATTR}]`));

  for (const candidate of candidates) {
    promoteHostActionControl(candidate);
  }
}

function closestActionButton(target: EventTarget | null) {
  if (!(target instanceof Element)) return null;
  const el = target.closest(`[${HELPER_ACTION_ATTR}]`);
  return isOwnedActionControl(el) ? el : null;
}

function isCommentVoteAction(action: string) {
  return action === "upvote-comment" || action === "downvote-comment";
}

function isCommentVoteStored(itemIdStr: string) {
  return (
    !!performedActions.upvoted[itemIdStr] ||
    !!performedActions.downvoted[itemIdStr]
  );
}

function isActionPending(el: Element) {
  return el.getAttribute(ACTION_PENDING_ATTR) === "true";
}

function addPendingSpinner(el: Element) {
  if (el.querySelector(`.${PENDING_SPINNER_CLASS}`)) return;

  const spinner = document.createElement("span");
  spinner.className = PENDING_SPINNER_CLASS;
  spinner.setAttribute("aria-hidden", "true");
  el.prepend(spinner);
}

function removePendingSpinner(el: Element) {
  el.querySelector(`.${PENDING_SPINNER_CLASS}`)?.remove();
}

function setActionPendingState(
  el: Element,
  pending: boolean,
  showActivity: boolean
) {
  if (!(el instanceof HTMLButtonElement)) return;
  el.disabled = pending;
  if (pending) {
    el.setAttribute(ACTION_PENDING_ATTR, "true");
    if (showActivity) {
      el.setAttribute("aria-busy", "true");
      addPendingSpinner(el);
    } else {
      el.removeAttribute("aria-busy");
      removePendingSpinner(el);
    }
    return;
  }
  el.removeAttribute(ACTION_PENDING_ATTR);
  el.removeAttribute("aria-busy");
  removePendingSpinner(el);
}

function getRelatedActionControls(
  clickedControl: HTMLElement,
  action: string,
  itemId: number
) {
  if (!isCommentVoteAction(action)) return [clickedControl];

  return [...document.querySelectorAll(`[${HELPER_ACTION_ATTR}]`)].filter(
    (control): control is HTMLElement => {
      if (!isOwnedActionControl(control)) return false;
      const controlAction = control.getAttribute(HELPER_ACTION_ATTR);
      return (
        !!controlAction &&
        isCommentVoteAction(controlAction) &&
        readItemId(control, "data-hn-comment-id") === itemId
      );
    }
  );
}

function setActionControlsPendingState(
  controls: HTMLElement[],
  clickedControl: HTMLElement,
  pending: boolean
) {
  for (const control of controls) {
    setActionPendingState(control, pending, control === clickedControl);
  }
}

function findReplyToggleForComposer(wrapper: Element) {
  const previousElement = wrapper.previousElementSibling;
  return previousElement instanceof HTMLElement &&
    previousElement.hasAttribute(HOST_REPLY_TOGGLE_ATTR)
    ? previousElement
    : null;
}

function closeReplyComposer(wrapper: HTMLElement) {
  wrapper.hidden = true;
  wrapper.setAttribute("aria-hidden", "true");
  wrapper.style.removeProperty("display");

  const textarea = wrapper.querySelector("textarea");
  if (textarea instanceof HTMLTextAreaElement) {
    textarea.value = "";
  }

  const replyBtn = findReplyToggleForComposer(wrapper);
  if (replyBtn instanceof HTMLElement) {
    replyBtn.setAttribute("aria-expanded", "false");
  }
}

function isReplyComposerSubmitting(wrapper: Element) {
  return wrapper.getAttribute(REPLY_SUBMITTING_ATTR) === "true";
}

function setReplyComposerSubmittingState(wrapper: Element, pending: boolean) {
  if (pending) {
    wrapper.setAttribute(REPLY_SUBMITTING_ATTR, "true");
  } else {
    wrapper.removeAttribute(REPLY_SUBMITTING_ATTR);
  }

  for (const sendBtn of wrapper.querySelectorAll(REPLY_SUBMIT_SELECTOR)) {
    if (!(sendBtn instanceof HTMLButtonElement)) continue;

    sendBtn.disabled = pending;
    if (pending) {
      sendBtn.setAttribute("aria-busy", "true");
      addPendingSpinner(sendBtn);
    } else {
      sendBtn.removeAttribute("aria-busy");
      removePendingSpinner(sendBtn);
    }
  }

  const cancelBtn = wrapper.querySelector(`[${HOST_REPLY_CANCEL_ATTR}]`);
  if (cancelBtn instanceof HTMLButtonElement) {
    cancelBtn.disabled = pending;
  }
}

function shouldHideActionControl(
  domAction: HnHelperDomAction,
  itemIdStr: string,
  action: string
) {
  const performed =
    domAction.stateEffect === "perform" && isCommentVoteAction(action)
      ? isCommentVoteStored(itemIdStr)
      : !!performedActions[domAction.state][itemIdStr];

  return domAction.stateEffect === "perform" ? performed : !performed;
}

function syncPairedActionControl(
  control: HTMLElement,
  itemIdStr: string
): boolean {
  const primaryAction = control.getAttribute(HOST_ACTION_PRIMARY_ATTR);
  const alternateAction = control.getAttribute(HOST_ACTION_ALTERNATE_ATTR);
  if (!(primaryAction && alternateAction)) {
    return false;
  }

  const activeAction = [primaryAction, alternateAction].find((action) => {
    const domAction = ContentHnActions.getDomAction(action);
    return domAction && !shouldHideActionControl(domAction, itemIdStr, action);
  });
  control.classList.toggle("hn-action-hidden", !activeAction);
  if (!activeAction) {
    return true;
  }

  const domAction = ContentHnActions.getDomAction(activeAction);
  if (!domAction) {
    return true;
  }
  const usesVoteArrow =
    activeAction === "upvote-comment" || activeAction === "downvote-comment";
  const label = domAction.label;
  control.setAttribute(HOST_ACTION_ATTR, activeAction);
  control.setAttribute(HELPER_ACTION_ATTR, activeAction);
  control.setAttribute(
    "aria-label",
    `${label.charAt(0).toUpperCase()}${label.slice(1)} on Hacker News`
  );
  control.replaceChildren(usesVoteArrow ? "" : label);
  if (control.hasAttribute("data-tooltip")) {
    control.setAttribute(
      "data-tooltip",
      `${label.charAt(0).toUpperCase()}${label.slice(1)} on Hacker News`
    );
  }
  return true;
}

function applyAllStatesToRoot(root: ParentNode) {
  promoteHostActionControlsInRoot(root);

  const elements: Element[] = [];
  if (isOwnedActionControl(root)) {
    elements.push(root);
  }
  elements.push(...root.querySelectorAll(`[${HELPER_ACTION_ATTR}]`));

  for (const el of elements) {
    if (!isOwnedActionControl(el)) continue;
    const action = el.getAttribute(HELPER_ACTION_ATTR);
    if (!action) continue;
    const domAction = ContentHnActions.getDomAction(action);
    if (!domAction) continue;

    const itemId = readItemId(el, domAction.itemIdAttr);
    if (itemId == null) continue;
    const itemIdStr = String(itemId);

    if (syncPairedActionControl(el, itemIdStr)) {
      continue;
    }

    el.classList.toggle(
      "hn-action-hidden",
      shouldHideActionControl(domAction, itemIdStr, action)
    );
  }
}

async function activatePerformedActions(storageKey: string | null) {
  activePerformedActionsStorageKey = storageKey;
  if (!storageKey) {
    performedActions = PerformedActions.empty();
    applyAllStatesToRoot(document);
    return;
  }

  try {
    const data = await extensionApi.storage.local.get(storageKey);
    if (activePerformedActionsStorageKey !== storageKey) return;
    performedActions = PerformedActions.read(data[storageKey]);
  } catch {
    if (activePerformedActionsStorageKey !== storageKey) return;
    performedActions = PerformedActions.empty();
  }

  applyAllStatesToRoot(document);
}

function syncPerformedActionsFromStorageChanges(
  changes: Record<string, { newValue?: unknown }>,
  areaName: string
) {
  if (areaName !== "local") return;

  if (!activePerformedActionsStorageKey) return;

  const performedActionsChange = changes[activePerformedActionsStorageKey];
  if (!performedActionsChange) return;

  performedActions = PerformedActions.read(performedActionsChange.newValue);
  applyAllStatesToRoot(document);
}

function observeForNewControls() {
  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        applyAllStatesToRoot(node);
      }
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
}

async function sendRuntimeMessage(payload: unknown) {
  try {
    return await extensionApi.runtime.sendMessage(payload);
  } catch (error) {
    markExtensionAbsent();
    throw error;
  }
}

async function handleReplySubmit(
  btn: HTMLElement,
  parentId: number,
  replyTarget: HnHelperReplyTarget
) {
  const wrapper = btn.closest(REPLY_COMPOSER_SELECTOR);
  if (!(wrapper instanceof HTMLElement) || isReplyComposerSubmitting(wrapper)) {
    return;
  }

  const textarea = wrapper.querySelector("textarea");
  if (!(textarea instanceof HTMLTextAreaElement) || !textarea.value.trim()) {
    return;
  }

  setReplyComposerSubmittingState(wrapper, true);

  try {
    const message: HnHelperMessage = {
      type: "HN_REPLY_COMMENT",
      parentId,
      replyTarget,
      text: textarea.value,
    };
    const resp = (await sendRuntimeMessage(message)) as HnHelperActionResult;

    setReplyComposerSubmittingState(wrapper, false);
    if (!resp.ok) {
      if (resp.error === "not_logged_in") {
        showNotLoggedInNotice(message);
      } else if (resp.error === "hn_session_context_unavailable") {
        showTextNotice(HN_SESSION_CONTEXT_UNAVAILABLE_MESSAGE);
      } else if (resp.error === "reply_unconfirmed") {
        showTextNotice(HN_REPLY_UNCONFIRMED_MESSAGE);
      } else {
        showTextNotice(HN_REPLY_FAILED_MESSAGE);
      }
      return;
    }

    closeReplyComposer(wrapper);
    showSuccessNotice(HN_REPLY_SUCCESS_MESSAGE);
  } catch {
    setReplyComposerSubmittingState(wrapper, false);
    showTextNotice(HN_REPLY_UNCONFIRMED_MESSAGE);
  }
}

async function handleClick(event: MouseEvent) {
  const btn = closestActionButton(event.target);
  if (!btn) return;

  const action = btn.getAttribute(HELPER_ACTION_ATTR);
  if (!action) return;

  if (isActionPending(btn)) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }

  const replyAction = getReplySubmitAction(action);
  if (replyAction) {
    event.preventDefault();
    event.stopPropagation();

    const parentId = readItemId(btn, replyAction.itemIdAttr);
    if (parentId == null) return;
    await handleReplySubmit(btn, parentId, replyAction.replyTarget);
    return;
  }

  const domAction = ContentHnActions.getDomAction(action);
  if (!domAction) return;

  const itemId = readItemId(btn, domAction.itemIdAttr);
  if (itemId == null) return;

  const pendingControls = getRelatedActionControls(btn, action, itemId);
  setActionControlsPendingState(pendingControls, btn, true);

  // hide-story is the only action where the host also handles the click,
  // collapsing the story locally while the HN request runs in parallel.
  if (domAction.preventHostClick ?? true) {
    event.preventDefault();
    event.stopPropagation();
  }

  try {
    const message: HnHelperMessage = {
      type: domAction.messageType,
      itemId,
    };
    const resp = (await sendRuntimeMessage(message)) as HnHelperActionResult;

    if (!resp.ok) {
      setActionControlsPendingState(pendingControls, btn, false);
      if (resp.error === "not_logged_in") {
        showNotLoggedInNotice(message);
      } else if (resp.error === "hn_session_context_unavailable") {
        showTextNotice(HN_SESSION_CONTEXT_UNAVAILABLE_MESSAGE);
      } else {
        showTextNotice(HN_ACTION_FAILED_MESSAGE);
      }
      return;
    }

    const ledgerKey = resp.ledgerKey;
    if (ledgerKey !== activePerformedActionsStorageKey) {
      await activatePerformedActions(ledgerKey);
    }

    performedActions = PerformedActions.apply(
      performedActions,
      domAction,
      itemId
    );
    setActionControlsPendingState(pendingControls, btn, false);

    applyAllStatesToRoot(document);
  } catch {
    setActionControlsPendingState(pendingControls, btn, false);
    showTextNotice(HN_ACTION_FAILED_MESSAGE);
  }
}

export function initHckerContentScript(api: ExtensionApi = browser) {
  extensionApi = api;
  markExtensionPresent();

  // Synthetic page-script clicks are not user gestures and must not trigger HN.
  document.addEventListener(
    "click",
    (event) => {
      if (!event.isTrusted) return;
      void handleClick(event);
    },
    true
  );
  installHnSessionBridge(sendRuntimeMessage, (response) => {
    void activatePerformedActions(response.ledgerKey);
  });

  performedActions = PerformedActions.empty();
  activePerformedActionsStorageKey = null;
  applyAllStatesToRoot(document);
  observeForNewControls();

  extensionApi.storage.onChanged.addListener(
    syncPerformedActionsFromStorageChanges
  );
}

export default defineContentScript({
  matches: ["https://hcker.news/*"],
  runAt: "document_start",
  main() {
    initHckerContentScript();
  },
});
