// The name of an uploaded file is untrusted, and is only ever shown.

const maxCharacters = 255;
const fallback = "document.pdf";

/** The last part of the name, without control characters. */
export function cleanDocumentName(name: string): string {
  const base = name
    .slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1)
    // NUL is one of them, and PostgreSQL text cannot hold it.
    .replace(/\p{Cc}/gu, "");
  if (base === "" || base === "." || base === "..") return fallback;

  // By code point, so that no character is cut in two.
  return Array.from(base).slice(0, maxCharacters).join("");
}
