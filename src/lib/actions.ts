export type HnHelperLinkMessageType =
  | "HN_FAVORITE_ITEM"
  | "HN_UNFAVORITE_ITEM"
  | "HN_UPVOTE_ITEM"
  | "HN_UNVOTE_ITEM"
  | "HN_DOWNVOTE_ITEM"
  | "HN_UNDOWN_ITEM"
  | "HN_FLAG_ITEM"
  | "HN_UNFLAG_ITEM"
  | "HN_HIDE_ITEM"
  | "HN_UNHIDE_ITEM";

export type HnHelperReplyTarget = "comment" | "story";

export type HnHelperMessage =
  | {
      itemId: number;
      type: HnHelperLinkMessageType;
    }
  | {
      parentId: number;
      replyTarget: HnHelperReplyTarget;
      text: string;
      type: "HN_REPLY_COMMENT";
    };

export type HnHelperDomAction = {
  domAction: string;
  itemIdAttr: "data-hn-comment-id" | "data-hn-story-id";
  label: string;
  messageType: HnHelperLinkMessageType;
  preventHostClick?: false;
  state: "upvoted" | "downvoted" | "flagged" | "favorited" | "hidden";
  stateEffect: "perform" | "undo";
};

type HnHelperActionState = HnHelperDomAction["state"];
type HnHelperActionStateEffect = HnHelperDomAction["stateEffect"];
type HnHelperDomActionSource = {
  domAction: string;
  itemIdAttr: HnHelperDomAction["itemIdAttr"];
  preventHostClick?: false;
};

type HnHelperUrlRuleSource = {
  absentParams?: string[];
  params: Record<string, string>;
  path: string;
  requiredParams?: string[];
  text?: string;
};

export type HnHelperUrlRule = {
  absentParams: string[];
  params: Record<string, string>;
  path: string;
  requiredParams: string[];
  text?: string;
};

export type HnHelperLinkAction = {
  failedError: string;
  missingError: string;
  request: HnHelperUrlRule;
  success: {
    absent: HnHelperUrlRule[];
    present: HnHelperUrlRule[];
  };
};

type HnHelperLinkActionSource = {
  failedError: string;
  missingError: string;
  request: HnHelperUrlRuleSource;
  success: {
    absent?: HnHelperUrlRuleSource[];
    present?: HnHelperUrlRuleSource[];
  };
};

type HnHelperActionCatalogEntry = {
  domActions: HnHelperDomActionSource[];
  label: string;
  linkAction: HnHelperLinkActionSource;
  messageType: HnHelperLinkMessageType;
  state: HnHelperActionState;
  stateEffect: HnHelperActionStateEffect;
};

export type HnHelperPayloadValidation =
  | {
      ok: true;
      payload: HnHelperMessage;
    }
  | {
      error: string;
      ok: false;
    };

type HnHelperFailureResult = {
  error: string;
  ok: false;
};

export type HnHelperSessionResult =
  | {
      ok: true;
      username: string | null;
    }
  | HnHelperFailureResult;

export type HnHelperActionResult =
  | {
      ledgerKey: string | null;
      ok: true;
    }
  | HnHelperFailureResult;

export type HnHelperCurrentUserResult =
  | {
      ledgerKey: string | null;
      ok: true;
      username: string | null;
    }
  | HnHelperFailureResult;

const HN_ORIGIN = "https://news.ycombinator.com";
export const hnOrigin = HN_ORIGIN;
const ITEM_PAGE_PATH = "/item";
const REPLY_PAGE_PATH = "/reply";
const MAX_REPLY_TEXT_LENGTH = 15_000;

// HN responds 200 OK whether or not an action took effect. Each action
// therefore has a request link to follow and explicit link conditions that
// prove the item reached the intended state.
const actionCatalog: HnHelperActionCatalogEntry[] = [
  {
    messageType: "HN_FAVORITE_ITEM",
    state: "favorited",
    stateEffect: "perform",
    label: "favorite",
    domActions: [
      {
        domAction: "favorite-comment",
        itemIdAttr: "data-hn-comment-id",
      },
      {
        domAction: "favorite-story",
        itemIdAttr: "data-hn-story-id",
      },
    ],
    linkAction: {
      request: {
        path: "/fave",
        params: { id: "itemId" },
        requiredParams: ["auth"],
        absentParams: ["un"],
      },
      success: {
        present: [
          {
            path: "/fave",
            params: { id: "itemId", un: "t" },
            requiredParams: ["auth"],
          },
        ],
      },
      missingError: "fave_link_not_found",
      failedError: "favorite_failed",
    },
  },
  {
    messageType: "HN_UNFAVORITE_ITEM",
    state: "favorited",
    stateEffect: "undo",
    label: "un-favorite",
    domActions: [
      {
        domAction: "unfavorite-comment",
        itemIdAttr: "data-hn-comment-id",
      },
      {
        domAction: "unfavorite-story",
        itemIdAttr: "data-hn-story-id",
      },
    ],
    linkAction: {
      request: {
        path: "/fave",
        params: { id: "itemId", un: "t" },
        requiredParams: ["auth"],
      },
      success: {
        present: [
          {
            path: "/fave",
            params: { id: "itemId" },
            requiredParams: ["auth"],
            absentParams: ["un"],
          },
        ],
        absent: [
          {
            path: "/fave",
            params: { id: "itemId", un: "t" },
            requiredParams: ["auth"],
          },
        ],
      },
      missingError: "unfavorite_link_not_found",
      failedError: "unfavorite_failed",
    },
  },
  {
    messageType: "HN_UPVOTE_ITEM",
    state: "upvoted",
    stateEffect: "perform",
    label: "upvote",
    domActions: [
      {
        domAction: "upvote-comment",
        itemIdAttr: "data-hn-comment-id",
      },
      {
        domAction: "upvote-story",
        itemIdAttr: "data-hn-story-id",
      },
    ],
    linkAction: {
      request: {
        path: "/vote",
        params: { id: "itemId", how: "up" },
        requiredParams: ["auth"],
      },
      // HN uses how=un for both unvote and undown. Link text disambiguates
      // the state being verified.
      success: {
        present: [
          {
            path: "/vote",
            params: { id: "itemId", how: "un" },
            requiredParams: ["auth"],
            text: "unvote",
          },
        ],
      },
      missingError: "upvote_link_not_found",
      failedError: "upvote_failed",
    },
  },
  {
    messageType: "HN_UNVOTE_ITEM",
    state: "upvoted",
    stateEffect: "undo",
    label: "unvote",
    domActions: [
      {
        domAction: "unvote-comment",
        itemIdAttr: "data-hn-comment-id",
      },
      {
        domAction: "unvote-story",
        itemIdAttr: "data-hn-story-id",
      },
    ],
    linkAction: {
      request: {
        path: "/vote",
        params: { id: "itemId", how: "un" },
        requiredParams: ["auth"],
        text: "unvote",
      },
      success: {
        present: [
          {
            path: "/vote",
            params: { id: "itemId", how: "up" },
            requiredParams: ["auth"],
          },
        ],
        absent: [
          {
            path: "/vote",
            params: { id: "itemId", how: "un" },
            requiredParams: ["auth"],
            text: "unvote",
          },
        ],
      },
      missingError: "unvote_link_not_found",
      failedError: "unvote_failed",
    },
  },
  {
    messageType: "HN_DOWNVOTE_ITEM",
    state: "downvoted",
    stateEffect: "perform",
    label: "downvote",
    domActions: [
      {
        domAction: "downvote-comment",
        itemIdAttr: "data-hn-comment-id",
      },
    ],
    linkAction: {
      request: {
        path: "/vote",
        params: { id: "itemId", how: "down" },
        requiredParams: ["auth"],
      },
      success: {
        present: [
          {
            path: "/vote",
            params: { id: "itemId", how: "un" },
            requiredParams: ["auth"],
            text: "undown",
          },
        ],
      },
      missingError: "downvote_link_not_found",
      failedError: "downvote_failed",
    },
  },
  {
    messageType: "HN_UNDOWN_ITEM",
    state: "downvoted",
    stateEffect: "undo",
    label: "undown",
    domActions: [
      {
        domAction: "undown-comment",
        itemIdAttr: "data-hn-comment-id",
      },
    ],
    linkAction: {
      request: {
        path: "/vote",
        params: { id: "itemId", how: "un" },
        requiredParams: ["auth"],
        text: "undown",
      },
      success: {
        present: [
          {
            path: "/vote",
            params: { id: "itemId", how: "down" },
            requiredParams: ["auth"],
          },
        ],
        absent: [
          {
            path: "/vote",
            params: { id: "itemId", how: "un" },
            requiredParams: ["auth"],
            text: "undown",
          },
        ],
      },
      missingError: "undown_link_not_found",
      failedError: "undown_failed",
    },
  },
  {
    messageType: "HN_FLAG_ITEM",
    state: "flagged",
    stateEffect: "perform",
    label: "flag",
    domActions: [
      {
        domAction: "flag-comment",
        itemIdAttr: "data-hn-comment-id",
      },
      {
        domAction: "flag-story",
        itemIdAttr: "data-hn-story-id",
      },
    ],
    linkAction: {
      request: {
        path: "/flag",
        params: { id: "itemId" },
        requiredParams: ["auth"],
        absentParams: ["un"],
      },
      success: {
        present: [
          {
            path: "/flag",
            params: { id: "itemId", un: "t" },
            requiredParams: ["auth"],
          },
        ],
      },
      missingError: "flag_link_not_found",
      failedError: "flag_failed",
    },
  },
  {
    messageType: "HN_UNFLAG_ITEM",
    state: "flagged",
    stateEffect: "undo",
    label: "unflag",
    domActions: [
      {
        domAction: "unflag-comment",
        itemIdAttr: "data-hn-comment-id",
      },
      {
        domAction: "unflag-story",
        itemIdAttr: "data-hn-story-id",
      },
    ],
    linkAction: {
      request: {
        path: "/flag",
        params: { id: "itemId", un: "t" },
        requiredParams: ["auth"],
      },
      success: {
        present: [
          {
            path: "/flag",
            params: { id: "itemId" },
            requiredParams: ["auth"],
            absentParams: ["un"],
          },
        ],
        absent: [
          {
            path: "/flag",
            params: { id: "itemId", un: "t" },
            requiredParams: ["auth"],
          },
        ],
      },
      missingError: "unflag_link_not_found",
      failedError: "unflag_failed",
    },
  },
  {
    messageType: "HN_HIDE_ITEM",
    state: "hidden",
    stateEffect: "perform",
    label: "hide",
    domActions: [
      {
        domAction: "hide-story",
        itemIdAttr: "data-hn-story-id",
        preventHostClick: false,
      },
    ],
    linkAction: {
      request: {
        path: "/hide",
        params: { id: "itemId" },
        requiredParams: ["auth"],
        absentParams: ["un"],
      },
      success: {
        present: [
          {
            path: "/hide",
            params: { id: "itemId", un: "t" },
            requiredParams: ["auth"],
          },
        ],
      },
      missingError: "hide_link_not_found",
      failedError: "hide_failed",
    },
  },
  {
    messageType: "HN_UNHIDE_ITEM",
    state: "hidden",
    stateEffect: "undo",
    label: "unhide",
    domActions: [
      {
        domAction: "unhide-story",
        itemIdAttr: "data-hn-story-id",
      },
    ],
    linkAction: {
      request: {
        path: "/hide",
        params: { id: "itemId", un: "t" },
        requiredParams: ["auth"],
      },
      success: {
        present: [
          {
            path: "/hide",
            params: { id: "itemId" },
            requiredParams: ["auth"],
            absentParams: ["un"],
          },
        ],
        absent: [
          {
            path: "/hide",
            params: { id: "itemId", un: "t" },
            requiredParams: ["auth"],
          },
        ],
      },
      missingError: "unhide_link_not_found",
      failedError: "unhide_failed",
    },
  },
];

const domActionDefinitions: HnHelperDomAction[] = actionCatalog.flatMap(
  (action) =>
    action.domActions.map((domAction) => ({
      domAction: domAction.domAction,
      itemIdAttr: domAction.itemIdAttr,
      label: action.label,
      messageType: action.messageType,
      preventHostClick: domAction.preventHostClick,
      state: action.state,
      stateEffect: action.stateEffect,
    }))
);

const linkActionsByMessageType = new Map<
  HnHelperLinkMessageType,
  HnHelperLinkActionSource
>(actionCatalog.map((action) => [action.messageType, action.linkAction]));

const domActionsByName = new Map<string, HnHelperDomAction>(
  domActionDefinitions.map((action) => [action.domAction, action])
);

const replyTargets = new Set<HnHelperReplyTarget>(["comment", "story"]);

const supportedMessageTypes = new Set<HnHelperMessage["type"]>([
  ...actionCatalog.map((action) => action.messageType),
  "HN_REPLY_COMMENT",
]);

function parsePositiveSafeInteger(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }

  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    return null;
  }

  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function getDomAction(domAction: string): HnHelperDomAction | null {
  return domActionsByName.get(domAction) ?? null;
}

function materializeUrlRule(
  rule: HnHelperUrlRuleSource,
  itemId: number
): HnHelperUrlRule {
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(rule.params)) {
    params[name] = value === "itemId" ? String(itemId) : value;
  }

  return {
    params,
    path: rule.path,
    absentParams: rule.absentParams ?? [],
    requiredParams: rule.requiredParams ?? [],
    text: rule.text,
  };
}

function getLinkAction(
  messageType: string,
  itemId: number
): HnHelperLinkAction | null {
  const action = linkActionsByMessageType.get(
    messageType as HnHelperLinkMessageType
  );
  if (!action) return null;

  return {
    failedError: action.failedError,
    missingError: action.missingError,
    request: materializeUrlRule(action.request, itemId),
    success: {
      absent: (action.success.absent ?? []).map((rule) =>
        materializeUrlRule(rule, itemId)
      ),
      present: (action.success.present ?? []).map((rule) =>
        materializeUrlRule(rule, itemId)
      ),
    },
  };
}

function getStateChange(messageType: string) {
  const action = actionCatalog.find(
    (candidate) => candidate.messageType === messageType
  );
  return action
    ? { state: action.state, stateEffect: action.stateEffect }
    : null;
}

function getMessageItemId(message: HnHelperMessage): number {
  return message.type === "HN_REPLY_COMMENT"
    ? message.parentId
    : message.itemId;
}

function isReplyTarget(value: unknown): value is HnHelperReplyTarget {
  return (
    typeof value === "string" && replyTargets.has(value as HnHelperReplyTarget)
  );
}

function isSupportedMessageType(
  messageType: unknown
): messageType is HnHelperMessage["type"] {
  return (
    typeof messageType === "string" &&
    supportedMessageTypes.has(messageType as HnHelperMessage["type"])
  );
}

function validateMessage(message: unknown): HnHelperPayloadValidation {
  if (!message || typeof message !== "object") {
    return { ok: false, error: "invalid_payload" };
  }

  const candidate = message as {
    itemId?: unknown;
    parentId?: unknown;
    replyTarget?: unknown;
    text?: unknown;
    type?: unknown;
  };

  if (!isSupportedMessageType(candidate.type)) {
    return { ok: false, error: "unsupported_action" };
  }

  const itemId = parsePositiveSafeInteger(
    candidate.type === "HN_REPLY_COMMENT"
      ? candidate.parentId
      : candidate.itemId
  );
  if (itemId == null) {
    return { ok: false, error: "invalid_item_id" };
  }

  if (candidate.type === "HN_REPLY_COMMENT") {
    if (typeof candidate.text !== "string") {
      return { ok: false, error: "invalid_reply_text" };
    }

    if (!isReplyTarget(candidate.replyTarget)) {
      return { ok: false, error: "invalid_reply_target" };
    }

    const rawText = candidate.text;
    if (!rawText.trim() || rawText.length > MAX_REPLY_TEXT_LENGTH) {
      return { ok: false, error: "invalid_reply_text" };
    }

    return {
      ok: true,
      payload: {
        type: "HN_REPLY_COMMENT",
        parentId: itemId,
        replyTarget: candidate.replyTarget,
        text: rawText,
      },
    };
  }

  return {
    ok: true,
    payload: {
      type: candidate.type,
      itemId,
    },
  };
}

function buildHnPageUrl(message: HnHelperMessage): string {
  const itemId = getMessageItemId(message);
  const path =
    message.type === "HN_REPLY_COMMENT" && message.replyTarget !== "story"
      ? REPLY_PAGE_PATH
      : ITEM_PAGE_PATH;
  return `${HN_ORIGIN}${path}?id=${itemId}`;
}

export {
  buildHnPageUrl,
  getDomAction,
  getLinkAction,
  getMessageItemId,
  getStateChange,
  isSupportedMessageType,
  parsePositiveSafeInteger,
  validateMessage,
};
