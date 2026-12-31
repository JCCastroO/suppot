// The loader of Cloudflare's Turnstile script (ADR 0025). It is our own, as
// `next/script` remembers a failed load and never tries again. It runs in the
// browser, so it imports no server code.

/** Cloudflare requires this exact address, without a proxy or a copy. */
const scriptUrl =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

export type WidgetOptions = {
  sitekey: string;
  appearance: "interaction-only";
  theme: "light";
  retry: "never";
  "refresh-expired": "never";
  "refresh-timeout": "never";
  callback: (token: string) => void;
  "error-callback": () => void;
  "unsupported-callback": () => void;
  "timeout-callback": () => void;
  "before-interactive-callback": () => void;
  "after-interactive-callback": () => void;
};

/** The part of `window.turnstile` that we use. */
export type Turnstile = {
  render: (
    container: HTMLElement,
    options: WidgetOptions,
  ) => string | undefined;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

export type TurnstileLoad = Promise<Turnstile | undefined>;

// The load that is under way, shared by all that wait for it. A load that
// succeeded is not kept here: `window.turnstile` says so.
let current: { script: HTMLScriptElement; load: TurnstileLoad } | undefined;

/**
 * Adds the script, unless it is there or on its way. It never rejects. Without
 * `window.turnstile` the load has failed: the script is removed, and the next
 * call adds it again.
 */
export function loadTurnstile(): TurnstileLoad {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (current) return current.load;

  const script = document.createElement("script");
  script.src = scriptUrl;
  script.async = true;

  const load: TurnstileLoad = new Promise((resolve) => {
    const settle = () => {
      // An abandoned load must not end the one that came after it.
      if (current?.script === script) current = undefined;
      if (!window.turnstile) script.remove();
      resolve(window.turnstile);
    };
    script.addEventListener("load", settle);
    script.addEventListener("error", settle);
  });

  current = { script, load };
  document.head.append(script);
  return load;
}

/**
 * Gives up a load that takes too long, so that the next call starts a new one.
 * Those that still wait for it get the script if it arrives after all.
 */
export function abandonTurnstileLoad(load: TurnstileLoad): void {
  if (current?.load !== load) return;

  current.script.remove();
  current = undefined;
}
