import { describe, expect, it } from "vitest";

import { readOptions } from "./options";

describe("the options of npm run eval", () => {
  it("runs the main questions by default, never the held-out ones", () => {
    expect(readOptions([])).toEqual({
      kind: "run",
      heldOut: false,
      label: "questions",
    });
  });

  it("runs the held-out questions when asked", () => {
    expect(readOptions(["--held-out"])).toEqual({
      kind: "run",
      heldOut: true,
      label: "held-out",
    });
  });

  it("takes a label", () => {
    expect(readOptions(["--label", "top-k-8"])).toMatchObject({
      label: "top-k-8",
    });
  });

  it("takes a label of at most 50 characters", () => {
    expect(readOptions(["--label", "a".repeat(50)])).toBeDefined();
    expect(readOptions(["--label", "a".repeat(51)])).toBeUndefined();
  });

  it("renders a JSON file", () => {
    expect(readOptions(["--render", "docs/eval/a.json"])).toEqual({
      kind: "render",
      file: "docs/eval/a.json",
    });
  });

  // As npm 11 sets them for an option without "--".
  it.each([
    ["npm_config_held_out", "true"],
    ["npm_config_held_out", ""],
    ["npm_config_label", "x"],
    ["npm_config_render", "a.json"],
  ])("refuses to run when npm kept an option: %s=%j", (name, value) => {
    expect(readOptions([], { [name]: value })).toBeUndefined();
  });

  it.each([
    [["--unknown"]],
    [["--help"]],
    [["held-out"]],
    [["--held-out=yes"]],
    [["--label"]],
    [["--label", "../outside"]],
    [["--label="]],
    [["--render"]],
    [["--render", "report.md"]],
    [["--render", "a.json", "--held-out"]],
    [["--render", "a.json", "--label", "b"]],
  ])("refuses %j", (args) => {
    expect(readOptions(args)).toBeUndefined();
  });
});
