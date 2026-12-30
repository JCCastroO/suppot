// The limits of an upload (spec 05). The page checks a file before it sends it,
// so this file is safe for the browser and imports only types (ADR 0018).

export const maxPdfBytes = 10 * 1024 * 1024;
