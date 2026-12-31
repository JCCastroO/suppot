import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import packageJson from "../package.json";

import { createTestDatabase } from "./support/database";

// The scripts of `npm run ingest` and `npm run search`, each run in a folder
// with its own .env.local.

const root = fileURLToPath(new URL("../", import.meta.url));
const openPool = pathToFileURL(join(root, "tests/support/open-pool.mjs")).href;

const names = [
  "refund-policy.pdf",
  "shipping-policy.pdf",
  "warranty-policy.pdf",
  "account-help.pdf",
];

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let folder: string;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database?.drop();
});

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "suppot-cli-"));
  // The PDF worker is started from the folder of the process (ADR 0014).
  symlinkSync(join(root, "src"), join(folder, "src"), "junction");
});

afterEach(async () => {
  // The link first, so that nothing behind it can be deleted.
  unlinkSync(join(folder, "src"));
  rmSync(folder, { recursive: true, force: true });
  await query("DELETE FROM documents");
  await query("DELETE FROM usage_daily");
});

async function query<Row>(statement: string): Promise<Row[]> {
  const client = new Client({ connectionString: database.url });
  await client.connect();

  try {
    return (await client.query(statement)).rows as Row[];
  } finally {
    await client.end();
  }
}

const envFile = () => `DATABASE_URL=${database.url}\nAI_PROVIDER=fake\n`;

type Options = {
  /** The content of .env.local, or none. */
  file?: string;
  /** Variables that are set before the script starts. */
  variables?: Record<string, string>;
  preload?: string;
};

function run(
  script: "ingest" | "search",
  args: string[],
  { file, variables, preload }: Options = { file: envFile() },
) {
  if (file !== undefined) writeFileSync(join(folder, ".env.local"), file);
  // Nothing of this process reaches the script, least of all a real database.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(DATABASE_|AI_|OPENAI_|RETRIEVAL_|MONTHLY_|ADMIN_|SESSION_)/.test(name),
    ),
  );

  return spawnSync(
    process.execPath,
    [
      join(root, "node_modules/tsx/dist/cli.mjs"),
      "--conditions=react-server",
      `--tsconfig=${join(root, "tsconfig.json")}`,
      // Reports a pool that the script left open.
      `--import=${openPool}`,
      ...(preload ? [`--import=${preload}`] : []),
      join(root, `scripts/${script}.ts`),
      ...args,
    ],
    {
      cwd: folder,
      env: { ...inherited, ...variables } as NodeJS.ProcessEnv,
      encoding: "utf8",
      timeout: 30_000,
    },
  );
}

/** A copy of a demo document in the folder of the run. */
function demo(name: string): string {
  mkdirSync(join(folder, "docs"), { recursive: true });
  copyFileSync(join(root, "fixtures", name), join(folder, "docs", name));
  return `./docs/${name}`;
}

/** The printed lines that are not log lines. */
const printed = (output: string) =>
  output.split("\n").filter((line) => line !== "" && !line.startsWith("{"));

/** A transport that refuses every call to OpenAI. */
function refusingTransport(): string {
  const path = join(folder, "refuse.mjs");
  writeFileSync(
    path,
    'globalThis.fetch = async () => Response.json({ error: {} }, { status: 401 });\n',
  );
  return pathToFileURL(path).href;
}

const openai = () =>
  `DATABASE_URL=${database.url}\nAI_PROVIDER=openai\nOPENAI_API_KEY=sk-test-0123456789\n`;

const secretUrl = "postgres://admin:s3cret@127.0.0.1:1/app";

describe("package.json", () => {
  it.each(["ingest", "search"])(
    "runs %s with the react-server condition",
    (script) => {
      expect(packageJson.scripts).toHaveProperty(
        script,
        `tsx --conditions=react-server scripts/${script}.ts`,
      );
    },
  );
});

describe("npm run ingest", { timeout: 60_000 }, () => {
  it.each(names)("imports %s and prints what was saved", async (name) => {
    const { status, stdout, stderr } = run("ingest", [demo(name)]);

    expect(stderr).toBe("");
    const [row] = await query<{ id: string }>("SELECT id FROM documents");
    expect(printed(stdout)).toEqual([
      `id: ${row.id}`,
      `name: ${name}`,
      "status: ready",
      "pages: 2",
    ]);
    // The result comes after the log lines, each of them whole.
    const lines = stdout.trimEnd().split("\n");
    expect(lines.slice(-4)).toEqual(printed(stdout));
    for (const line of lines.slice(0, -4)) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
    expect(stdout).not.toContain("Northwind");
    expect(status).toBe(0);
  });

  it("works with variables already set and no .env.local", () => {
    const { status, stdout, stderr } = run("ingest", [demo(names[0])], {
      variables: { DATABASE_URL: database.url, AI_PROVIDER: "fake" },
    });

    expect(stderr).toBe("");
    expect(stdout).toContain("status: ready");
    expect(status).toBe(0);
  });

  it("does not ignore an .env.local that cannot be read", () => {
    mkdirSync(join(folder, ".env.local"));

    const { status, stdout, stderr } = run("ingest", [demo(names[0])], {
      variables: { DATABASE_URL: database.url, AI_PROVIDER: "fake" },
    });

    expect(stderr).toContain("Unexpected error: name=");
    expect(stdout).toBe("");
    expect(status).toBe(1);
  });

  it.each([
    ["no argument", []],
    ["two arguments", ["a.pdf", "b.pdf"]],
  ])("prints how to use it with %s", (_, args) => {
    const { status, stdout, stderr } = run("ingest", args);

    expect(stderr).toBe("Usage: npm run ingest -- <file.pdf>\n");
    expect(stdout).toBe("");
    expect(status).toBe(1);
  });

  it.each([
    ["./missing.pdf", "ENOENT"],
    [".", "EISDIR"],
  ])("says why %s cannot be read", (path, code) => {
    const { status, stdout, stderr } = run("ingest", [path]);

    expect(stderr).toBe(`Could not read ${path}: ${code}\n`);
    expect(stdout).toBe("");
    expect(status).toBe(1);
  });

  it("prints the error code of a refused import", () => {
    writeFileSync(join(folder, "notes.pdf"), "Just some notes.");

    const { status, stdout, stderr } = run("ingest", ["notes.pdf"]);

    expect(stderr).toBe("Import failed: NOT_A_PDF. The file is not a PDF.\n");
    expect(printed(stdout)).toEqual([]);
    expect(status).toBe(1);
  });

  it("prints DEMO_PAUSED and fails at the monthly cap", async () => {
    // The default cap of $3, on the UTC day.
    await query(
      `INSERT INTO usage_daily (date, subject, cost_micros)
       VALUES ((now() AT TIME ZONE 'UTC')::date, 'global', 3000000)`,
    );

    const { status, stdout, stderr } = run("ingest", [demo(names[0])]);

    expect(stderr).toBe(
      "Import failed: DEMO_PAUSED. The demo has reached its monthly budget. It will be back next month.\n",
    );
    expect(printed(stdout)).toEqual([]);
    expect(status).toBe(1);
    expect(await query("SELECT status, error_code FROM documents")).toEqual([
      { status: "failed", error_code: "DEMO_PAUSED" },
    ]);
  });

  it("prints the error code of an import that fails halfway", async () => {
    const { status, stderr } = run("ingest", [demo(names[0])], {
      file: openai(),
      preload: refusingTransport(),
    });

    expect(stderr).toContain("Import failed: EMBEDDING_FAILED.");
    expect(status).toBe(1);
    expect(await query("SELECT status FROM documents")).toEqual([
      { status: "failed" },
    ]);
  });

  it("prints only the name and code of an unexpected exception", () => {
    const { status, stdout, stderr } = run("ingest", [demo(names[0])], {
      file: `DATABASE_URL=${secretUrl}\nAI_PROVIDER=fake\n`,
    });

    expect(stderr).toBe("Unexpected error: name=Error code=ECONNREFUSED\n");
    expect(stdout).not.toContain("s3cret");
    expect(status).toBe(1);
  });

  it("prints the message of a ConfigError", () => {
    const { status, stderr } = run("ingest", [demo(names[0])], {
      file: "AI_PROVIDER=fake\n",
    });

    expect(stderr).toBe("Invalid environment: DATABASE_URL is missing\n");
    expect(status).toBe(1);
  });
});

describe("npm run search", { timeout: 60_000 }, () => {
  it("needs no admin variable and no Turnstile key, as ingest", () => {
    const variables = {
      DATABASE_URL: database.url,
      AI_PROVIDER: "fake",
      TURNSTILE_SECRET_KEY: "",
      TURNSTILE_SITE_KEY: "",
    };

    const ingested = run("ingest", [demo(names[0])], { variables });
    const searched = run("search", ["refunds"], { variables });

    expect(ingested.stderr + searched.stderr).toBe("");
    expect([ingested.status, searched.status]).toEqual([0, 0]);
  });

  it("prints the document, page and similarity of each result", () => {
    run("ingest", [demo("refund-policy.pdf")]);

    const { status, stdout, stderr } = run("search", [
      "Shoes and boots must be unworn",
    ]);

    expect(stderr).toBe("");
    const results = printed(stdout);
    expect(results).toHaveLength(2);
    expect(results[0]).toMatch(
      /^1\. refund-policy\.pdf, page 2, similarity 0\.\d{3}$/,
    );
    expect(results[1]).toMatch(
      /^2\. refund-policy\.pdf, page 1, similarity 0\.\d{3}$/,
    );
    // Neither the text of a chunk nor the question.
    expect(stdout).not.toMatch(/unworn|Northwind/);
    expect(status).toBe(0);
  });

  it("says so when nothing can be found", () => {
    const { status, stdout, stderr } = run("search", ["refunds"]);

    expect(stderr).toBe("");
    expect(printed(stdout)).toEqual(["No results."]);
    expect(status).toBe(0);
  });

  it.each([
    ["no question", []],
    ["a blank question", ["  "]],
    ["a question without quotes", ["how", "long"]],
  ])("prints how to use it with %s", (_, args) => {
    const { status, stdout, stderr } = run("search", args);

    expect(stderr).toBe('Usage: npm run search -- "<question>"\n');
    expect(stdout).toBe("");
    expect(status).toBe(1);
  });

  it("prints the error code of a failed search", () => {
    const { status, stderr } = run("search", ["refunds"], {
      file: openai(),
      preload: refusingTransport(),
    });

    expect(stderr).toBe("Search failed: INVALID_REQUEST\n");
    expect(status).toBe(1);
  });

  it("prints only the name and code of an unexpected exception", () => {
    const { status, stderr } = run("search", ["refunds"], {
      file: `DATABASE_URL=${secretUrl}\nAI_PROVIDER=fake\n`,
    });

    expect(stderr).toBe("Unexpected error: name=Error code=ECONNREFUSED\n");
    expect(status).toBe(1);
  });
});
