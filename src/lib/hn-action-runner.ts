// HN returns small server-rendered pages for actions. The background worker and
// HN-page session bridge share this parser so every browser context uses the
// same action semantics.
import type {
  HnHelperLinkAction,
  HnHelperMessage,
  HnHelperReplyTarget,
  HnHelperSessionResult,
  HnHelperUrlRule,
} from "./actions";
import * as HnActions from "./actions";

const HN_ORIGIN = HnActions.hnOrigin;
const CURRENT_USER_PAGE_URL = `${HN_ORIGIN}/`;

type HnPageFetchResult = {
  html: string;
  ok: boolean;
  url: URL;
};

type ReplyForm = {
  action: string;
  controls: URLSearchParams;
};

function decodeHtmlEntities(value: string) {
  // Decode ampersands last so double-encoded text like "&amp;lt;" stays literal.
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function readAttributes(tag: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const attrPattern =
    /(?<name>[a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"(?<doubleQuoted>[^"]*)"|'(?<singleQuoted>[^']*)'|(?<bare>[^\s"'=<>`]+))/g;
  for (const match of tag.matchAll(attrPattern)) {
    const { bare, doubleQuoted, name, singleQuoted } = match.groups ?? {};
    if (!name) continue;
    attributes[name.toLowerCase()] = decodeHtmlEntities(
      doubleQuoted ?? singleQuoted ?? bare ?? ""
    );
  }
  return attributes;
}

function resolveHnUrl(href: string) {
  const url = new URL(href, `${HN_ORIGIN}/`);
  return url.origin === HN_ORIGIN ? url : null;
}

function urlMatchesRule(url: URL | null, rule: HnHelperUrlRule) {
  if (!url || url.origin !== HN_ORIGIN || url.pathname !== rule.path) {
    return false;
  }

  for (const [name, value] of Object.entries(rule.params)) {
    if (url.searchParams.get(name) !== value) return false;
  }

  for (const name of rule.requiredParams) {
    if (!url.searchParams.get(name)) return false;
  }

  for (const name of rule.absentParams) {
    if (url.searchParams.has(name)) return false;
  }

  return true;
}

function readLinkText(innerHtml: string) {
  return decodeHtmlEntities(innerHtml.replace(/<[^>]*>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function linkTextMatchesRule(text: string, rule: HnHelperUrlRule) {
  return !rule.text || text === rule.text;
}

function isUserAuthoredContentTag(tag: string) {
  const className = readAttributes(tag).class;
  return (
    !!className &&
    /(?:^|\s)(?:commtext|titleline|toptext)(?:\s|$)/.test(className)
  );
}

function findActionHref(html: string, rule: HnHelperUrlRule) {
  const tokenPattern =
    /(?<containerOpen><(?:div|span)\b[^>]*>)|(?<containerClose><\/(?:div|span)\s*>)|(?<tag><a\b[^>]*>)(?<innerHtml>[\s\S]*?)<\/a>/gi;
  const authoredContentContainers: boolean[] = [];

  for (const match of html.matchAll(tokenPattern)) {
    const { containerClose, containerOpen, innerHtml, tag } =
      match.groups ?? {};
    if (containerOpen) {
      authoredContentContainers.push(isUserAuthoredContentTag(containerOpen));
      continue;
    }
    if (containerClose) {
      authoredContentContainers.pop();
      continue;
    }
    if (authoredContentContainers.includes(true)) continue;
    if (tag == null || innerHtml == null) continue;

    const href = readAttributes(tag).href;
    const url = href ? resolveHnUrl(href) : null;
    if (
      url &&
      urlMatchesRule(url, rule) &&
      linkTextMatchesRule(readLinkText(innerHtml), rule)
    ) {
      return url.href;
    }
  }

  return null;
}

function hasActionHref(html: string, rule: HnHelperUrlRule) {
  return !!findActionHref(html, rule);
}

function actionSuccessMatches(html: string, action: HnHelperLinkAction) {
  for (const rule of action.success.present) {
    if (!hasActionHref(html, rule)) return false;
  }

  for (const rule of action.success.absent) {
    if (hasActionHref(html, rule)) return false;
  }

  return true;
}

function findCurrentUsernameInTopbar(topbarHtml: string) {
  const linkPattern = /(?<tag><a\b[^>]*>)(?<innerHtml>[\s\S]*?)<\/a>/gi;
  for (const match of topbarHtml.matchAll(linkPattern)) {
    const { innerHtml, tag } = match.groups ?? {};
    if (tag == null || innerHtml == null) continue;

    const href = readAttributes(tag).href;
    const url = href ? resolveHnUrl(href) : null;
    if (!url || url.pathname !== "/user") continue;

    const username = url.searchParams.get("id");
    if (!username) continue;

    if (readLinkText(innerHtml) === username) return username;
  }

  return null;
}

function readCurrentUsername(html: string) {
  const topbarPattern =
    /<span\b[^>]*class=(?:"[^"]*\bpagetop\b[^"]*"|'[^']*\bpagetop\b[^']*'|[^\s>]*\bpagetop\b[^\s>]*)[^>]*>(?<innerHtml>[\s\S]*?)<\/span>/gi;
  for (const match of html.matchAll(topbarPattern)) {
    const username = findCurrentUsernameInTopbar(match.groups?.innerHtml ?? "");
    if (username) return username;
  }

  return null;
}

function isLoggedOutPage(html: string, pageUrl: URL) {
  return (
    pageUrl.pathname === "/login" ||
    /<a\b[^>]*href=(?:"login\b[^"]*"|'login\b[^']*'|login\b[^\s>]*)/i.test(
      html
    ) ||
    (/<input\b[^>]*name=(?:"acct"|'acct'|acct\b)/i.test(html) &&
      /<input\b[^>]*name=(?:"pw"|'pw'|pw\b)/i.test(html))
  );
}

async function fetchHnPage(url: string): Promise<HnPageFetchResult> {
  const response = await fetch(url, {
    credentials: "include",
    cache: "no-store",
  });

  return {
    html: await response.text(),
    ok: response.ok,
    url: new URL(response.url || url),
  };
}

async function executeLinkAction(
  message: HnHelperMessage,
  itemId: number
): Promise<HnHelperSessionResult> {
  const page = await fetchHnPage(HnActions.buildHnPageUrl(message));
  if (!page.ok) return { ok: false, error: "page_fetch_failed" };
  if (isLoggedOutPage(page.html, page.url)) {
    return { ok: false, error: "not_logged_in" };
  }
  const username = readCurrentUsername(page.html);

  const action = HnActions.getLinkAction(message.type, itemId);
  if (!action) return { ok: false, error: "unsupported_action" };

  if (actionSuccessMatches(page.html, action)) {
    return { ok: true, username };
  }

  const requestHref = findActionHref(page.html, action.request);
  if (!requestHref) return { ok: false, error: action.missingError };

  const result = await fetchHnPage(requestHref);
  if (!result.ok) return { ok: false, error: action.failedError };
  if (isLoggedOutPage(result.html, result.url)) {
    return { ok: false, error: "not_logged_in" };
  }

  // HN returns 200 for stale auth tokens and no-op action pages, so the
  // result page must prove the target state before we report success.
  if (actionSuccessMatches(result.html, action)) {
    return { ok: true, username };
  }

  const verifiedPage = await fetchHnPage(HnActions.buildHnPageUrl(message));
  if (!verifiedPage.ok) return { ok: false, error: action.failedError };
  if (isLoggedOutPage(verifiedPage.html, verifiedPage.url)) {
    return { ok: false, error: "not_logged_in" };
  }

  if (actionSuccessMatches(verifiedPage.html, action)) {
    return { ok: true, username };
  }

  return { ok: false, error: action.failedError };
}

function readFormControls(formHtml: string) {
  const controls = new URLSearchParams();
  const inputPattern = /<input\b[^>]*>/gi;
  for (const match of formHtml.matchAll(inputPattern)) {
    const attributes = readAttributes(match[0]);
    if (attributes.name) {
      controls.set(attributes.name, attributes.value || "");
    }
  }

  const textareaPattern =
    /<textarea\b(?<attributes>[^>]*)>(?<value>[\s\S]*?)<\/textarea>/gi;
  for (const match of formHtml.matchAll(textareaPattern)) {
    const attributes = readAttributes(match.groups?.attributes ?? "");
    if (attributes.name) {
      controls.set(
        attributes.name,
        decodeHtmlEntities(match.groups?.value ?? "")
      );
    }
  }

  return controls;
}

function findReplyForm(html: string, parentId: number): ReplyForm | null {
  const formPattern = /(?<tag><form\b[^>]*>)(?<body>[\s\S]*?)<\/form>/gi;
  for (const match of html.matchAll(formPattern)) {
    const formTag = match.groups?.tag ?? "";
    const formBody = match.groups?.body ?? "";
    if (!/<textarea\b[^>]*name=(?:"text"|'text'|text\b)/i.test(formBody)) {
      continue;
    }

    const controls = readFormControls(formBody);
    if (controls.get("parent") === String(parentId)) {
      return {
        action: readAttributes(formTag).action || "comment",
        controls,
      };
    }
  }

  return null;
}

function isStoryItemPage(pageUrl: URL, parentId: number) {
  return (
    pageUrl.pathname === "/item" &&
    pageUrl.searchParams.get("id") === String(parentId)
  );
}

function isStillInReplyFlow(
  html: string,
  pageUrl: URL,
  parentId: number,
  replyTarget: HnHelperReplyTarget
) {
  if (pageUrl.pathname === "/comment" || pageUrl.pathname === "/reply") {
    return true;
  }
  if (replyTarget === "story" && isStoryItemPage(pageUrl, parentId)) {
    return false;
  }
  return !!findReplyForm(html, parentId);
}

async function executeReplyAction(
  message: Extract<HnHelperMessage, { type: "HN_REPLY_COMMENT" }>,
  itemId: number
): Promise<HnHelperSessionResult> {
  const page = await fetchHnPage(HnActions.buildHnPageUrl(message));
  if (!page.ok) return { ok: false, error: "reply_failed" };
  if (isLoggedOutPage(page.html, page.url)) {
    return { ok: false, error: "not_logged_in" };
  }
  const username = readCurrentUsername(page.html);

  const replyForm = findReplyForm(page.html, itemId);
  if (!replyForm) return { ok: false, error: "reply_failed" };

  const params = new URLSearchParams(replyForm.controls);
  params.set("text", message.text);

  const actionUrl = resolveHnUrl(replyForm.action);
  if (!actionUrl || actionUrl.pathname !== "/comment") {
    return { ok: false, error: "reply_failed" };
  }

  let response: Response;
  let html: string;
  try {
    response = await fetch(actionUrl.href, {
      method: "POST",
      body: params,
      credentials: "include",
      redirect: "follow",
      cache: "no-store",
    });
    if (!response.ok) return { ok: false, error: "reply_failed" };
    html = await response.text();
  } catch {
    return { ok: false, error: "reply_unconfirmed" };
  }

  const finalUrl = new URL(response.url || HnActions.buildHnPageUrl(message));
  if (isLoggedOutPage(html, finalUrl)) {
    return { ok: false, error: "not_logged_in" };
  }

  if (isStillInReplyFlow(html, finalUrl, itemId, message.replyTarget)) {
    return { ok: false, error: "reply_failed" };
  }

  return { ok: true, username };
}

export async function executeHnAction(
  message: HnHelperMessage
): Promise<HnHelperSessionResult> {
  const itemId = HnActions.getMessageItemId(message);
  const linkAction = HnActions.getLinkAction(message.type, itemId);
  if (linkAction) return executeLinkAction(message, itemId);
  if (message.type === "HN_REPLY_COMMENT") {
    return executeReplyAction(message, itemId);
  }
  return { ok: false, error: "unsupported_action" };
}

export async function getCurrentUser(): Promise<HnHelperSessionResult> {
  const page = await fetchHnPage(CURRENT_USER_PAGE_URL);
  if (!page.ok) return { ok: false, error: "current_user_fetch_failed" };
  if (isLoggedOutPage(page.html, page.url)) return { ok: true, username: null };

  return { ok: true, username: readCurrentUsername(page.html) };
}
