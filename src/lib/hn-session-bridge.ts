const HCKER_PAGE_MESSAGE_SOURCE = "hcker.news";
const HELPER_MESSAGE_SOURCE = "hcker-news-helper";
const GET_CURRENT_USER_MESSAGE_TYPE = "HN_HELPER_GET_CURRENT_USER";
const HN_SESSION_REQUEST_MESSAGE_TYPE = "HCKER_NEWS_HELPER_REQUEST_HN_SESSION";
const HN_SESSION_RESPONSE_MESSAGE_TYPE = "HCKER_NEWS_HELPER_HN_SESSION";

type HnSessionResponse =
  | {
      ledgerKey: string | null;
      ok: true;
      username: string | null;
    }
  | {
      ledgerKey: null;
      ok: false;
      username: null;
    };
type OnHnSessionResponse = (response: HnSessionResponse) => void;
type SendRuntimeMessage = (payload: unknown) => Promise<unknown>;

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object";
}

function readHnSessionRequest(event: MessageEvent) {
  if (event.origin !== window.location.origin) return null;

  const data = event.data;
  if (!isObject(data)) return null;
  if (data.source !== HCKER_PAGE_MESSAGE_SOURCE) return null;
  if (data.type !== HN_SESSION_REQUEST_MESSAGE_TYPE) return null;
  return typeof data.requestId === "string" ? data.requestId : null;
}

function normalizeCurrentUserResponse(response: unknown): HnSessionResponse {
  if (!isObject(response) || response.ok !== true) {
    return { ok: false, username: null, ledgerKey: null };
  }

  return {
    ok: true,
    username: typeof response.username === "string" ? response.username : null,
    ledgerKey:
      typeof response.ledgerKey === "string" ? response.ledgerKey : null,
  };
}

function postHnSessionResponse(requestId: string, response: HnSessionResponse) {
  window.postMessage(
    {
      source: HELPER_MESSAGE_SOURCE,
      type: HN_SESSION_RESPONSE_MESSAGE_TYPE,
      requestId,
      ok: response.ok,
      username: response.username,
    },
    window.location.origin
  );
}

async function handleHnSessionRequest(
  sendRuntimeMessage: SendRuntimeMessage,
  requestId: string,
  onSessionResponse?: OnHnSessionResponse
) {
  let response: HnSessionResponse;
  try {
    const runtimeResponse = await sendRuntimeMessage({
      type: GET_CURRENT_USER_MESSAGE_TYPE,
    });
    response = normalizeCurrentUserResponse(runtimeResponse);
  } catch {
    response = { ok: false, username: null, ledgerKey: null };
  }

  postHnSessionResponse(requestId, response);
  onSessionResponse?.(response);
}

export function installHnSessionBridge(
  sendRuntimeMessage: SendRuntimeMessage,
  onSessionResponse?: OnHnSessionResponse
) {
  let latestRequestId: string | null = null;

  window.addEventListener("message", (event) => {
    const requestId = readHnSessionRequest(event);
    if (!requestId) return;

    latestRequestId = requestId;
    void handleHnSessionRequest(sendRuntimeMessage, requestId, (response) => {
      if (latestRequestId === requestId) onSessionResponse?.(response);
    });
  });
}
