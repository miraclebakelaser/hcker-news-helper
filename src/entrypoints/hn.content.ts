import { browser } from "wxt/browser";
import { defineContentScript } from "wxt/utils/define-content-script";

import * as HnActions from "../lib/actions";
import type { HnHelperMessage } from "../lib/actions";
import * as HnActionRunner from "../lib/hn-action-runner";

const HN_ACTION_BRIDGE_MESSAGE_TYPE = "HN_HELPER_EXECUTE_IN_HN_PAGE";
const HN_BRIDGE_READY_MESSAGE_TYPE = "HN_HELPER_HN_PAGE_READY";
const HN_CURRENT_USER_BRIDGE_MESSAGE_TYPE =
  "HN_HELPER_GET_CURRENT_USER_IN_HN_PAGE";

type ExtensionApi = {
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
};
type HnBridgeMessage = {
  payload?: unknown;
  type?: unknown;
};

function getMessageType(message: unknown) {
  return message && typeof message === "object"
    ? (message as HnBridgeMessage).type
    : undefined;
}

export function initHnBridgeContentScript(
  extensionApi: ExtensionApi = browser
) {
  extensionApi.runtime.onMessage.addListener(
    (message, _sender, sendResponse) => {
      const messageType = getMessageType(message);

      if (messageType === HN_BRIDGE_READY_MESSAGE_TYPE) {
        sendResponse(true);
        return false;
      }

      if (messageType === HN_CURRENT_USER_BRIDGE_MESSAGE_TYPE) {
        HnActionRunner.getCurrentUser()
          .then(sendResponse)
          .catch(() => {
            sendResponse({ ok: false, error: "current_user_failed" });
          });
        return true;
      }

      if (messageType === HN_ACTION_BRIDGE_MESSAGE_TYPE) {
        const validation = HnActions.validateMessage(
          (message as HnBridgeMessage).payload
        );
        if (!validation.ok) {
          sendResponse({ ok: false, error: validation.error });
          return false;
        }

        HnActionRunner.executeHnAction(validation.payload as HnHelperMessage)
          .then(sendResponse)
          .catch(() => {
            sendResponse({ ok: false, error: "hn_action_failed" });
          });

        return true;
      }

      return false;
    }
  );
}

export default defineContentScript({
  matches: ["https://news.ycombinator.com/*"],
  runAt: "document_start",
  main() {
    initHnBridgeContentScript();
  },
});
