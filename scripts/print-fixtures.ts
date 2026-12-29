// Prints the demo documents of fixtures/source to fixtures/ with headless
// Chrome or Edge. See fixtures/README.md.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const documents = [
  "account-help",
  "refund-policy",
  "shipping-policy",
  "warranty-policy",
];

const browsers = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
];

const browser = process.env.CHROME_PATH ?? browsers.find(existsSync);
if (!browser) {
  console.error("No Chrome or Edge found. Set CHROME_PATH to its executable.");
  process.exit(1);
}

const fixtures = fileURLToPath(new URL("../fixtures/", import.meta.url));
// A profile of its own, so a browser that is already open does not take over.
const profile = mkdtempSync(join(tmpdir(), "suppot-print-"));

try {
  for (const name of documents) {
    const pdf = join(fixtures, `${name}.pdf`);
    rmSync(pdf, { force: true });
    execFileSync(
      browser,
      [
        "--headless",
        "--disable-gpu",
        `--user-data-dir=${profile}`,
        "--no-pdf-header-footer",
        `--print-to-pdf=${pdf}`,
        pathToFileURL(join(fixtures, "source", `${name}.html`)).href,
      ],
      { stdio: "ignore", timeout: 60_000 },
    );
    console.log(`${name}.pdf: ${statSync(pdf).size} bytes`);
  }
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
}
