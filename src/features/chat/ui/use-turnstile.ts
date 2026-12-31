// The tokens of the bot check, from Cloudflare's widget (ADR 0025). Each call
// renders a new widget. It runs in the browser, so it imports no server code.
// The token is never logged or stored.
import { useCallback, useEffect, useRef } from "react";

import { err, ok, type Result } from "@/shared/lib/result";

import { abandonTurnstileLoad, loadTurnstile } from "./turnstile-script";
import type { GetToken } from "./use-chat";

/** Without a challenge, and with the loading of the script. */
const timeLimitMs = 10_000;

type Token = Result<string, "BOT_CHECK_UNAVAILABLE">;

const unavailable = (): Token =>
  err("BOT_CHECK_UNAVAILABLE", "The bot check gave no token.");

/**
 * `containerRef` goes on the element that shows the widget. It must stay in
 * the page as long as the hook is used. `getToken` takes one call at a time.
 */
export function useTurnstile(siteKey: string) {
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetId = useRef<string>(undefined);
  // Ends the call that waits for its token. Unset when none does.
  const cancel = useRef<() => void>(undefined);

  const removeWidget = useCallback(() => {
    if (widgetId.current === undefined) return;

    window.turnstile?.remove(widgetId.current);
    widgetId.current = undefined;
  }, []);

  // The cleanup also runs when Next.js hides a page that was left.
  useEffect(() => {
    // Early, so that the first question waits less. A failure shows up later,
    // in the call that needs the script.
    void loadTurnstile();

    return () => {
      cancel.current?.();
      removeWidget();
    };
  }, [removeWidget]);

  const getToken = useCallback<GetToken>(
    (signal) => {
      // No container: unmounted, or hidden.
      if (signal.aborted || cancel.current || !containerRef.current) {
        return Promise.resolve(unavailable());
      }
      removeWidget();

      return new Promise((resolve) => {
        let clock: ReturnType<typeof setTimeout> | undefined;
        let ended = false;
        let failed = false;

        // Only the first end counts: a widget can call back late.
        const end = (result: Token) => {
          if (ended) return;
          ended = true;
          failed = !result.ok;
          cancel.current = undefined;
          clearTimeout(clock);
          signal.removeEventListener("abort", fail);
          // After a success the widget stays: the documentation does not say
          // that its token stays valid without it.
          if (failed) removeWidget();
          resolve(result);
        };
        const fail = () => end(unavailable());

        const load = loadTurnstile();
        const startClock = () => {
          if (ended) return;
          clearTimeout(clock);
          clock = setTimeout(() => {
            abandonTurnstileLoad(load);
            fail();
          }, timeLimitMs);
        };

        cancel.current = fail;
        signal.addEventListener("abort", fail);
        startClock();

        void load.then((turnstile) => {
          const container = containerRef.current;
          if (ended) return;
          if (!turnstile || !container) return fail();

          try {
            widgetId.current = turnstile.render(container, {
              sitekey: siteKey,
              appearance: "interaction-only",
              theme: "light",
              retry: "never",
              "refresh-expired": "never",
              "refresh-timeout": "never",
              callback: (token) => end(ok(token)),
              "error-callback": fail,
              "unsupported-callback": fail,
              "timeout-callback": fail,
              // A visitor who solves a challenge takes the time needed. The
              // widget's own `timeout-callback` is the limit then.
              "before-interactive-callback": () => clearTimeout(clock),
              "after-interactive-callback": startClock,
            });
          } catch {
            return fail();
          }

          if (widgetId.current === undefined) return fail();
          // A callback inside `render` came before there was an id to remove.
          if (failed) removeWidget();
        });
      });
    },
    [siteKey, removeWidget],
  );

  return { containerRef, getToken };
}
