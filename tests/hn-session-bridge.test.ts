import { describe, expect, test, vi } from "vitest";

import { installHnSessionBridge } from "../src/lib/hn-session-bridge";

describe("hn-session-bridge", () => {
  test("activates only the newest ledger without exposing its key", async () => {
    const responders: Array<(response: unknown) => void> = [];
    const sendRuntimeMessage = vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          responders.push(resolve);
        })
    );
    const onSessionResponse = vi.fn();
    const postMessage = vi
      .spyOn(window, "postMessage")
      .mockImplementation(() => null);
    installHnSessionBridge(sendRuntimeMessage, onSessionResponse);

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        source: window,
        data: {
          source: "hcker.news",
          type: "HCKER_NEWS_HELPER_REQUEST_HN_SESSION",
          requestId: "session-1",
        },
      })
    );
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        source: window,
        data: {
          source: "hcker.news",
          type: "HCKER_NEWS_HELPER_REQUEST_HN_SESSION",
          requestId: "session-2",
        },
      })
    );

    responders[1]?.({
      ok: true,
      username: "new-account",
      ledgerKey: "hnHelperPerformedActions:v2:account:new-account",
    });

    await vi.waitFor(() => {
      expect(onSessionResponse).toHaveBeenCalledWith({
        ok: true,
        username: "new-account",
        ledgerKey: "hnHelperPerformedActions:v2:account:new-account",
      });
    });
    responders[0]?.({
      ok: true,
      username: "stale-account",
      ledgerKey: "hnHelperPerformedActions:v2:account:stale-account",
    });
    await Promise.resolve();

    expect(onSessionResponse).toHaveBeenCalledTimes(1);
    expect(sendRuntimeMessage).toHaveBeenCalledTimes(2);
    expect(sendRuntimeMessage).toHaveBeenNthCalledWith(1, {
      type: "HN_HELPER_GET_CURRENT_USER",
    });
    expect(sendRuntimeMessage).toHaveBeenNthCalledWith(2, {
      type: "HN_HELPER_GET_CURRENT_USER",
    });
    expect(postMessage).toHaveBeenCalledWith(
      {
        source: "hcker-news-helper",
        type: "HCKER_NEWS_HELPER_HN_SESSION",
        requestId: "session-2",
        ok: true,
        username: "new-account",
      },
      window.location.origin
    );
    for (const [message] of postMessage.mock.calls) {
      expect(message).not.toHaveProperty("ledgerKey");
    }
  });
});
