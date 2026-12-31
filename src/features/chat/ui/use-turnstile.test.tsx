// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { Activity, StrictMode, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Turnstile, WidgetOptions } from "./turnstile-script";
import type { GetToken } from "./use-chat";
import { useTurnstile } from "./use-turnstile";

const scriptUrl =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const siteKey = "1x00000000000000000000AA";

type Widget = { id: string; container: HTMLElement; options: WidgetOptions };

/** A `window.turnstile` whose callbacks the test calls. */
function fakeTurnstile() {
  const rendered: Widget[] = [];
  const present = new Set<string>();
  const api = {
    render: vi.fn<Turnstile["render"]>((container, options) => {
      const id = `widget-${rendered.length + 1}`;
      rendered.push({ id, container, options });
      present.add(id);
      return id;
    }),
    remove: vi.fn<Turnstile["remove"]>((id) => {
      present.delete(id);
    }),
  };
  const last = () => rendered.at(-1)!.options;

  return { api, rendered, present, last };
}

let turnstile: ReturnType<typeof fakeTurnstile>;

const install = () => vi.stubGlobal("turnstile", turnstile.api);
const scripts = () => [...document.querySelectorAll("script")];
const pass = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
/** What the browser does when the script has run, or could not be loaded. */
const finish = async (event: "load" | "error", script = scripts()[0]) => {
  script.dispatchEvent(new Event(event));
  await pass();
};

beforeEach(() => {
  vi.useFakeTimers();
  turnstile = fakeTurnstile();
});

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  // Ends a load that a test left open, as the loader outlives the test.
  for (const script of scripts()) await finish("error", script);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Mounted = { getToken: GetToken };

function mount(wrapper?: (props: { children: ReactNode }) => ReactNode) {
  const hook = {} as Mounted;
  function Widget() {
    const { containerRef, getToken } = useTurnstile(siteKey);
    hook.getToken = getToken;
    return <div ref={containerRef} />;
  }
  const view = render(<Widget />, { wrapper });
  const rerender = () => view.rerender(<Widget />);

  /** A call, and its result as soon as there is one. */
  const ask = async (signal = new AbortController().signal) => {
    const call = { result: undefined as unknown };
    await act(async () => {
      void hook.getToken(signal).then((result) => {
        call.result = result;
      });
    });
    return call;
  };

  return { ask, hook, rerender, unmount: view.unmount };
}

const token = (value: string) => ({ ok: true, value });
const unavailable = {
  ok: false,
  error: { code: "BOT_CHECK_UNAVAILABLE", message: expect.any(String) },
};

/** Calls a callback of the latest widget, or of the one given. */
const solve = async (value: string, options = turnstile.last()) => {
  options.callback(value);
  await pass();
};

describe("a token", () => {
  beforeEach(install);

  it("comes from a new widget for each call", async () => {
    const { ask } = mount();

    const first = await ask();
    await solve("token-1");
    expect(first.result).toEqual(token("token-1"));
    // Kept after a success, until the next call.
    expect([...turnstile.present]).toEqual(["widget-1"]);

    const second = await ask();
    expect([...turnstile.present]).toEqual(["widget-2"]);
    expect(second.result).toBeUndefined();
    await solve("token-2");

    expect(second.result).toEqual(token("token-2"));
    expect(turnstile.rendered).toHaveLength(2);
  });

  it("is never that of the widget before", async () => {
    const { ask } = mount();
    await ask();
    const old = turnstile.last();
    await solve("token-1");
    const second = await ask();

    await solve("token-1", old);
    old["error-callback"]();
    old["before-interactive-callback"]();
    old["after-interactive-callback"]();
    await pass();

    expect(second.result).toBeUndefined();
    expect([...turnstile.present]).toEqual(["widget-2"]);
    await solve("token-2");
    expect(second.result).toEqual(token("token-2"));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is asked for with the site key and the options of ADR 0025", async () => {
    const { ask } = mount();

    await ask();

    expect(turnstile.rendered[0].container).toBeInstanceOf(HTMLDivElement);
    expect(turnstile.last()).toStrictEqual({
      sitekey: siteKey,
      appearance: "interaction-only",
      theme: "light",
      retry: "never",
      "refresh-expired": "never",
      "refresh-timeout": "never",
      callback: expect.any(Function),
      "error-callback": expect.any(Function),
      "unsupported-callback": expect.any(Function),
      "timeout-callback": expect.any(Function),
      "before-interactive-callback": expect.any(Function),
      "after-interactive-callback": expect.any(Function),
    });
  });

  it("is refused to a second call while one is pending", async () => {
    const { ask } = mount();
    const first = await ask();

    const second = await ask();

    expect(second.result).toEqual(unavailable);
    expect(turnstile.rendered).toHaveLength(1);
    expect(turnstile.api.remove).not.toHaveBeenCalled();
    await solve("token-1");
    expect(first.result).toEqual(token("token-1"));
  });

  it("is neither logged nor stored", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (method) => vi.spyOn(console, method),
    );
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const { ask } = mount();

    await ask();
    await solve("secret-token");
    await ask();

    for (const spy of [...spies, setItem]) expect(spy).not.toHaveBeenCalled();
    expect(document.cookie).toBe("");
  });
});

describe("a call without a token", () => {
  beforeEach(install);

  it.each([
    "error-callback",
    "unsupported-callback",
    "timeout-callback",
  ] as const)("ends on %s and removes the widget", async (callback) => {
    const { ask } = mount();
    const call = await ask();

    turnstile.last()[callback]();
    await pass();

    expect(call.result).toEqual(unavailable);
    expect(turnstile.present.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends on abort, removes the widget, and allows the next", async () => {
    const { ask } = mount();
    const controller = new AbortController();
    const call = await ask(controller.signal);

    controller.abort();
    await pass();

    expect(call.result).toEqual(unavailable);
    expect(turnstile.present.size).toBe(0);
    const next = await ask();
    await solve("token-2");
    expect(next.result).toEqual(token("token-2"));
  });

  it("renders nothing for a signal that is already aborted", async () => {
    const { ask } = mount();

    const call = await ask(AbortSignal.abort());

    expect(call.result).toEqual(unavailable);
    expect(turnstile.rendered).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends on unmount and removes the widget", async () => {
    const { ask, unmount } = mount();
    const call = await ask();

    unmount();
    await pass();

    expect(call.result).toEqual(unavailable);
    expect(turnstile.present.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("removes the widget of a success on unmount", async () => {
    const { ask, unmount } = mount();
    await ask();
    await solve("token-1");

    unmount();

    expect(turnstile.present.size).toBe(0);
  });

  it("renders nothing after unmount", async () => {
    const { hook, unmount } = mount();
    unmount();

    await expect(
      hook.getToken(new AbortController().signal),
    ).resolves.toEqual(unavailable);
    expect(turnstile.rendered).toHaveLength(0);
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("invalid sitekey");
      },
    ],
    ["gives no id", () => undefined],
  ])("ends when render %s", async (_, rendering) => {
    turnstile.api.render.mockImplementationOnce(rendering);
    const { ask } = mount();

    const call = await ask();

    expect(call.result).toEqual(unavailable);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("removes a widget that failed inside render", async () => {
    const original = turnstile.api.render.getMockImplementation()!;
    turnstile.api.render.mockImplementationOnce((container, options) => {
      const id = original(container, options);
      options["error-callback"]();
      return id;
    });
    const { ask } = mount();

    const call = await ask();

    expect(call.result).toEqual(unavailable);
    expect(turnstile.present.size).toBe(0);
  });
});

describe("the time limit", () => {
  beforeEach(install);

  it("is 10 seconds", async () => {
    const { ask } = mount();
    const call = await ask();

    await pass(9999);
    expect(call.result).toBeUndefined();
    await pass(1);

    expect(call.result).toEqual(unavailable);
    expect(turnstile.present.size).toBe(0);
  });

  it("stops during a challenge, and starts again from zero", async () => {
    const { ask } = mount();
    const call = await ask();
    await pass(8000);

    turnstile.last()["before-interactive-callback"]();
    await pass(60_000);
    expect(call.result).toBeUndefined();

    turnstile.last()["after-interactive-callback"]();
    await pass(9999);
    expect(call.result).toBeUndefined();
    await pass(1);
    expect(call.result).toEqual(unavailable);
  });

  it("lets a challenge solved after 60 seconds give its token", async () => {
    const { ask } = mount();
    const call = await ask();

    turnstile.last()["before-interactive-callback"]();
    await pass(60_000);
    await solve("token-1");

    expect(call.result).toEqual(token("token-1"));
  });
});

describe("the script", () => {
  it("is added once, also with two mounts", async () => {
    const first = mount();
    const second = mount();
    await first.ask();

    expect(scripts().map((script) => script.src)).toEqual([scriptUrl]);

    install();
    await finish("load");
    await second.ask();
    mount();

    expect(scripts()).toHaveLength(1);
    expect(turnstile.rendered).toHaveLength(2);
  });

  it("is waited for by a call", async () => {
    const { ask } = mount();
    const call = await ask();
    expect(turnstile.rendered).toHaveLength(0);

    install();
    await finish("load");
    await solve("token-1");

    expect(call.result).toEqual(token("token-1"));
  });

  it.each([
    ["fails to load", "error"],
    ["loads without window.turnstile", "load"],
  ] as const)("ends the call when it %s, and is added again", async (_, e) => {
    const { ask } = mount();
    const call = await ask();
    const failed = scripts()[0];

    await finish(e);

    expect(call.result).toEqual(unavailable);
    expect(scripts()).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);

    const next = await ask();
    expect(scripts()).toHaveLength(1);
    expect(scripts()[0]).not.toBe(failed);
    install();
    await finish("load");
    await solve("token-1");
    expect(next.result).toEqual(token("token-1"));
  });

  it("is added again by the next call after a failure on mount", async () => {
    const { ask } = mount();
    await finish("error");
    expect(scripts()).toHaveLength(0);

    await ask();

    expect(scripts()).toHaveLength(1);
  });

  it("counts in the 10 seconds", async () => {
    const { ask } = mount();
    const call = await ask();
    await pass(7000);
    install();
    await finish("load");

    await pass(2999);
    expect(call.result).toBeUndefined();
    await pass(1);

    expect(call.result).toEqual(unavailable);
  });

  it("is given up when it hangs, so the next call adds it again", async () => {
    const { ask } = mount();
    const call = await ask();
    const hanging = scripts()[0];

    await pass(10_000);
    expect(call.result).toEqual(unavailable);
    expect(scripts()).toHaveLength(0);

    const next = await ask();
    const second = scripts()[0];
    expect(second).not.toBe(hanging);

    // The old one fails late: the new load is still the shared one.
    await finish("error", hanging);
    mount();
    expect(scripts()).toEqual([second]);

    install();
    await finish("load", second);
    await solve("token-1");
    expect(next.result).toEqual(token("token-1"));
  });

  it("is kept for another mount when one call is aborted", async () => {
    const first = mount();
    const second = mount();
    const controller = new AbortController();
    const aborted = await first.ask(controller.signal);
    const other = await second.ask();

    controller.abort();
    await pass();
    expect(aborted.result).toEqual(unavailable);
    expect(scripts()).toHaveLength(1);

    install();
    await finish("load");
    await solve("token-1");
    expect(other.result).toEqual(token("token-1"));
    expect(turnstile.rendered).toHaveLength(1);
  });

  it("renders nothing when it loads after an abort", async () => {
    const { ask } = mount();
    const controller = new AbortController();
    await ask(controller.signal);
    controller.abort();

    install();
    await finish("load");

    expect(turnstile.rendered).toHaveLength(0);
  });

  it("renders nothing when it loads after unmount", async () => {
    const { ask, unmount } = mount();
    const call = await ask();
    const script = scripts()[0];
    unmount();

    install();
    await finish("load", script);

    expect(call.result).toEqual(unavailable);
    expect(turnstile.rendered).toHaveLength(0);
  });
});

describe("effects that run again", () => {
  it("adds one script and one widget in strict mode", async () => {
    const { ask } = mount(StrictMode);
    expect(scripts()).toHaveLength(1);
    const call = await ask();

    install();
    await finish("load");
    await solve("token-1");

    expect(call.result).toEqual(token("token-1"));
    expect(turnstile.present.size).toBe(1);
    await ask();
    expect(turnstile.present.size).toBe(1);
  });

  it("works after an Activity was hidden and shown", async () => {
    install();
    let mode: "visible" | "hidden" = "visible";
    const { ask, rerender } = mount(({ children }) => (
      <Activity mode={mode}>{children}</Activity>
    ));
    const before = await ask();

    mode = "hidden";
    rerender();
    await pass();
    expect(before.result).toEqual(unavailable);
    expect(turnstile.present.size).toBe(0);
    expect((await ask()).result).toEqual(unavailable);

    mode = "visible";
    rerender();
    await pass();
    const after = await ask();
    expect(turnstile.present.size).toBe(1);
    await solve("token-2");
    expect(after.result).toEqual(token("token-2"));
  });
});
