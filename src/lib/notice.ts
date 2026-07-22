import type { HnHelperMessage } from "./actions";
import { buildHnPageUrl } from "./actions";

const HN_LOGIN_URL = "https://news.ycombinator.com/login";

type NoticeTone = "error" | "success";

let noticeEl: HTMLDivElement | null = null;
let noticeHostEl: HTMLDivElement | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

function ensureNotice() {
  if (noticeEl && noticeHostEl?.isConnected) {
    return { host: noticeHostEl, alert: noticeEl };
  }

  const mountRoot = document.body ?? document.documentElement;

  if (!noticeHostEl || !noticeEl) {
    noticeHostEl = document.createElement("div");
    noticeHostEl.className = "hn-helper-notice-host";

    noticeEl = document.createElement("div");
    noticeEl.setAttribute("aria-atomic", "true");
    noticeEl.className = "hn-helper-notice-alert";

    noticeHostEl.appendChild(noticeEl);
  }

  mountRoot.appendChild(noticeHostEl);
  return { host: noticeHostEl, alert: noticeEl };
}

function showNotice(
  renderNotice: (alert: HTMLDivElement) => void,
  tone: NoticeTone = "error"
) {
  const notice = ensureNotice();
  if (!notice) return;

  const { host, alert } = notice;
  const success = tone === "success";
  host.setAttribute("data-hn-notice-tone", tone);
  alert.setAttribute("role", success ? "status" : "alert");
  alert.setAttribute("aria-live", success ? "polite" : "assertive");
  alert.replaceChildren();
  renderNotice(alert);

  host.classList.add("is-visible");

  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    noticeTimer = null;
    host.classList.remove("is-visible");
  }, 7000);
}

export function showTextNotice(message: string) {
  showNotice((alert) => {
    alert.textContent = message;
  });
}

export function showSuccessNotice(message: string) {
  showNotice((alert) => {
    alert.textContent = message;
  }, "success");
}

function buildLoginUrl(message: HnHelperMessage) {
  const actionUrl = new URL(buildHnPageUrl(message));
  const loginUrl = new URL(HN_LOGIN_URL);
  loginUrl.searchParams.set(
    "goto",
    `${actionUrl.pathname.slice(1)}${actionUrl.search}`
  );
  return loginUrl.href;
}

export function showNotLoggedInNotice(message: HnHelperMessage) {
  showNotice((alert) => {
    const text = document.createElement("span");
    text.textContent = "Please ";
    alert.appendChild(text);

    const link = document.createElement("a");
    link.href = buildLoginUrl(message);
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "log in to Hacker News";
    alert.appendChild(link);

    const tail = document.createElement("span");
    tail.textContent = " and try again.";
    alert.appendChild(tail);
  });
}
