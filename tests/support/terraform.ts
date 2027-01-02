import { readdirSync, readFileSync } from "node:fs";

// Reads the Terraform code as text, without an HCL library (ADR 0030).

const infra = new URL("../../infra/", import.meta.url);

// What starts at a position, by whether it is in code or in a quoted string.
// A comment marker counts only in code.
const inCode =
  /#.*|\/\/.*|\/\*[\s\S]*?\*\/|<<-?([\w-]+)\n(?:.*\n)*?[ \t]*\1(?=\n|$)|[\s\S]/y;
const inString = /\\[\s\S]|\$\$\{|%%\{|[$%]\{|[\s\S]/y;

/** The source without its comments. Strings and heredocs stay as they are. */
export function stripComments(source: string): string {
  const text = source.replaceAll("\r", "");
  // The open strings, braces and template expressions, innermost last.
  const open: ('"' | "{")[] = [];
  let code = "";

  for (let position = 0; position < text.length; ) {
    const quoted = open.at(-1) === '"';
    const pattern = quoted ? inString : inCode;
    pattern.lastIndex = position;
    const [token] = pattern.exec(text)!;
    position += token.length;

    if (!quoted && /^(#|\/\/|\/\*)/.test(token)) {
      // The line breaks of a block comment stay.
      code += token.replace(/[^\n]/g, "") || " ";
      continue;
    }
    code += token;

    if (token === '"') {
      if (quoted) open.pop();
      else open.push('"');
    } else if (quoted ? token === "${" || token === "%{" : token === "{") {
      open.push("{");
    } else if (!quoted && token === "}") {
      open.pop();
    }
  }

  return code;
}

/** The code of each .tf file of infra/, by file name, without comments. */
export function readTerraform(): Record<string, string> {
  return Object.fromEntries(
    readdirSync(infra)
      .filter((name) => name.endsWith(".tf"))
      .map((name) => [
        name,
        stripComments(readFileSync(new URL(name, infra), "utf8")),
      ]),
  );
}
