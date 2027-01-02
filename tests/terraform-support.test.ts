import { describe, expect, it } from "vitest";

import { readTerraform, stripComments } from "./support/terraform";

const code = (source: string) =>
  stripComments(source)
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n");

describe("stripComments", () => {
  it.each(["#", "//"])("removes a %s comment up to the end of the line", (mark) => {
    expect(code(`${mark} one "two\na = 1 ${mark} three\nb = 2`)).toBe(
      "\na = 1\nb = 2",
    );
  });

  it("removes block comments and keeps their line breaks", () => {
    expect(code('a = 1 /* "one\n# two */\nb = /* three */ 2')).toBe(
      "a = 1\n\nb =   2",
    );
  });

  it.each([
    'url = "https://example.com/a"',
    'mark = "#"',
    'glob = "/* not a comment */"',
    'quote = "a \\" # b"',
    'nested = "${join("#", ["//", "}"])} # kept"',
    'directive = "%{ if true }//%{ endif }"',
    'literal = "$${ # kept"',
  ])("keeps the string in %s", (line) => {
    expect(code(`${line} # removed`)).toBe(line);
  });

  it("removes a comment in an expression inside a string", () => {
    expect(code('a = "${1 /* one */}"')).toBe('a = "${1  }"');
  });

  it.each(["<<EOT", "<<-EOT"])("keeps the text of a %s heredoc", (start) => {
    const heredoc = `query = ${start}\n  // kept "\n  # kept\n  /* kept\n  EOT`;

    expect(code(`${heredoc}\n# removed\na = 1`)).toBe(`${heredoc}\n\na = 1`);
  });

  it("reads CRLF line endings", () => {
    expect(code("a = 1 # one\r\nb = 2\r\n")).toBe("a = 1\nb = 2\n");
  });
});

describe("readTerraform", () => {
  it("reads every .tf file of infra/ without its comments", () => {
    const files = readTerraform();

    expect(Object.keys(files)).toEqual(
      expect.arrayContaining(["providers.tf", "versions.tf"]),
    );
    expect(files["providers.tf"]).toContain('provider "neon" {}');
    expect(files["providers.tf"]).not.toContain("NEON_API_KEY");
  });
});
