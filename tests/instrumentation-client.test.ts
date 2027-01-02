import { describe, expect, it } from "vitest";
import { z } from "zod";

import "@/instrumentation-client";

describe("the browser instrumentation", () => {
  it("keeps Zod from compiling code, which the policy refuses", () => {
    expect(z.config().jitless).toBe(true);
  });
});
