import { describe, expect, it, vi } from "vitest";

import { validateConfig } from "@/shared/config";
import { register } from "@/instrumentation";

vi.mock("@/shared/config", () => ({ validateConfig: vi.fn() }));

describe("register", () => {
  it("validates the configuration at server start", () => {
    register();

    expect(validateConfig).toHaveBeenCalledExactlyOnceWith();
  });
});
