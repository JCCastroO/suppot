import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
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
  vi,
} from "vitest";

import { ingestDocument } from "@/features/knowledge";

import packageJson from "../package.json";

import { createTestDatabase } from "./support/database";
import { closePool } from "./support/pool";

// `npm run eval` run as it is, in a folder with its own .env.local, on the demo
// documents imported with the fake provider.

const root = fileURLToPath(new URL("../", import.meta.url));
const openPool = pathToFileURL(join(root, "tests/support/open-pool.mjs")).href;

const documents = [
  "account-help.pdf",
  "refund-policy.pdf",
  "shipping-policy.pdf",
  "warranty-policy.pdf",
];

// Read as text, since tests may not import scripts/.
const questions = JSON.parse(
  readFileSync(join(root, "scripts/evaluation/questions.json"), "utf8"),
) as { id: string; question: string; previousQuestion?: string }[];

const followUps = questions.filter((q) => q.previousQuestion !== undefined);

const heldOut = JSON.parse(
  readFileSync(
    join(root, "scripts/evaluation/held-out-questions.json"),
    "utf8",
  ),
) as { id: string }[];

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let folder: string;

async function query<Row>(statement: string): Promise<Row[]> {
  const client = new Client({ connectionString: database.url });
  await client.connect();

  try {
    return (await client.query(statement)).rows as Row[];
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  database = await createTestDatabase();
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("AI_PROVIDER", "fake");

  for (const name of documents) {
    const bytes = readFileSync(join(root, "fixtures", name));
    const imported = await ingestDocument({ name, bytes });
    if (!imported.ok) throw new Error(imported.error.code);
  }
  await closePool();
  vi.unstubAllEnvs();
  // The imports count toward the cap too.
  await query("DELETE FROM usage_daily");
}, 60_000);

afterAll(async () => {
  await database?.drop();
});

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "suppot-eval-"));
});

afterEach(async () => {
  rmSync(folder, { recursive: true, force: true });
  await query("DELETE FROM conversations");
  await query("DELETE FROM usage_daily");
});

// The test database is on localhost. The fake is less similar than OpenAI, so
// the minimum is lower.
const settings = (changes: Record<string, string> = {}) => ({
  DATABASE_URL: database.url,
  AI_PROVIDER: "fake",
  RETRIEVAL_MIN_SIMILARITY: "0.05",
  ...changes,
});

/** Replaces the transport, so that nothing can reach OpenAI. */
function preload(body: string): string {
  const path = join(folder, "transport.mjs");
  writeFileSync(path, `globalThis.fetch = async () => { ${body} };\n`);
  return pathToFileURL(path).href;
}

const noNetwork = () =>
  preload(
    'process.stderr.write("NETWORK CALL\\n"); throw new Error("no network");',
  );

const refusing = () =>
  preload("return Response.json({ error: {} }, { status: 401 });");

function evaluate(
  variables: Record<string, string> = settings(),
  transport = noNetwork(),
  args: string[] = [],
) {
  writeFileSync(
    join(folder, ".env.local"),
    Object.entries(variables)
      .map(([name, value]) => `${name}=${value}\n`)
      .join(""),
  );
  // Nothing of this process reaches the script, least of all a key or a real
  // database.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !/^(PG|DATABASE_|AI_|OPENAI_|RETRIEVAL_|MONTHLY_)/.test(name),
    ),
  );
  // The command of package.json, with the script at its full path.
  const [command, condition, script] = packageJson.scripts.eval.split(" ");
  expect(command).toBe("tsx");

  const result = spawnSync(
    process.execPath,
    [
      join(root, "node_modules/tsx/dist/cli.mjs"),
      condition,
      `--tsconfig=${join(root, "tsconfig.json")}`,
      // Reports a pool that the script left open.
      `--import=${openPool}`,
      `--import=${transport}`,
      join(root, script),
      ...args,
    ],
    {
      cwd: folder,
      env: inherited as NodeJS.ProcessEnv,
      encoding: "utf8",
      timeout: 60_000,
    },
  );

  const lines = result.stdout.split("\n").filter(Boolean);
  return {
    status: result.status,
    stderr: result.stderr,
    output: result.stdout + result.stderr,
    /** The printed lines that are not log lines. */
    printed: lines.filter((line) => !line.startsWith("{")),
  };
}

const count = async (table: string, where = "true") => {
  const [row] = await query<{ count: string }>(
    `SELECT count(*) FROM ${table} WHERE ${where}`,
  );
  return Number(row.count);
};

/** Fails if the output holds text of a question, an answer or a document. */
async function expectNoText(output: string) {
  const chunks = await query<{ content: string }>("SELECT content FROM chunks");
  const texts = [
    ...questions.flatMap((q) => [q.question, q.previousQuestion ?? []].flat()),
    ...chunks.flatMap(({ content }) =>
      content.split("\n").filter((line) => line.length > 20),
    ),
    "This is an answer",
    "Northwind",
    "I couldn't find",
  ];

  expect(texts.length).toBeGreaterThan(questions.length + 3);
  for (const text of texts) expect(output).not.toContain(text);
}

const reportFolder = () => join(folder, "docs", "eval");

/** The names of the reports, oldest first, without their extensions. */
function reportNames(): string[] {
  if (!existsSync(reportFolder())) return [];

  const files = readdirSync(reportFolder()).sort();
  const names = files
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -".json".length));
  expect(files).toEqual(
    names.flatMap((name) => [`${name}.json`, `${name}.md`]).sort(),
  );
  return names;
}

const reportPath = (file: string) => join(reportFolder(), file);
const readReport = (file: string) => readFileSync(reportPath(file), "utf8");

type Report = {
  configuration: Record<string, unknown>;
  questions: {
    id: string;
    answerable: boolean;
    result: { outcome: string };
    review: { verdict: string | null; inventsPolicy?: boolean | null };
  }[];
};

/** The only report of the folder, as its two texts. */
function onlyReport() {
  const names = reportNames();
  expect(names).toHaveLength(1);

  const json = readReport(`${names[0]}.json`);
  return {
    name: names[0],
    json,
    markdown: readReport(`${names[0]}.md`),
    data: JSON.parse(json) as Report,
  };
}

/** Neither the key, the database URL, nor their names. */
function expectNoSecrets(...reports: string[]) {
  const secrets = [
    "OPENAI_API_KEY",
    "DATABASE_URL",
    "sk-test-0123456789",
    database.url,
    new URL(database.url).password,
    "postgres://",
  ];

  for (const report of reports) {
    for (const secret of secrets) expect(report).not.toContain(secret);
  }
}

const saved = (name: string) =>
  ["json", "md"].map(
    (extension) => `Saved: ${join("docs", "eval", `${name}.${extension}`)}`,
  );

const line = (id: string) =>
  expect.stringMatching(
    new RegExp(
      `^${id}: (answered|not_found \\([a-z_]+\\)), best score \\d\\.\\d{4}$`,
    ),
  );

describe("package.json and CI", () => {
  it("runs the evaluation with the react-server condition", () => {
    expect(packageJson.scripts.eval).toBe(
      "tsx --conditions=react-server scripts/eval.ts",
    );
  });

  it("runs the evaluation from no other script or workflow", () => {
    const others = Object.entries(packageJson.scripts).filter(
      ([name, command]) => name !== "eval" && /\beval\b/.test(command),
    );
    const workflow = readFileSync(
      join(root, ".github/workflows/ci.yml"),
      "utf8",
    );

    expect(others).toEqual([]);
    expect(workflow).not.toMatch(/\beval\b|evaluation/);
  });
});

describe("npm run eval", { timeout: 90_000 }, () => {
  it("asks the 20 questions and prints a summary without any text", async () => {
    const { status, stderr, output, printed } = evaluate();

    expect(stderr).toBe("");
    expect(printed.slice(0, 20)).toEqual(questions.map(({ id }) => line(id)));
    expect(printed.slice(20)).toEqual([
      expect.stringMatching(
        /^Questions: 20\. Answered: [1-9]\d*, not found: \d+, errors: 0, not asked: 0\.$/,
      ),
      expect.stringMatching(/^Retrieval hits: \d+ of 14$/),
      expect.stringMatching(/^Expected page cited: \d+ of 14$/),
      expect.stringMatching(/^Correct refusals: \d of 6$/),
      expect.stringMatching(/^Wrong refusals: \d+ of 14$/),
      expect.stringMatching(
        /^Tokens: embedding [1-9]\d*, input [1-9]\d*, output [1-9]\d*$/,
      ),
      expect.stringMatching(/^Cost: \$0\.\d{6}$/),
      expect.stringMatching(/^Duration: \d+\.\d s$/),
      "Run complete.",
      ...saved(reportNames()[0]),
    ]);
    expect(status).toBe(0);
    await expectNoText(output);

    const report = onlyReport();
    expect(report.name).toMatch(
      /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ-questions$/,
    );
    expect(report.data.questions.map(({ id }) => id)).toEqual(
      questions.map(({ id }) => id),
    );
    const imported = await query<{
      name: string;
      page_count: number;
      created_at: Date;
    }>("SELECT name, page_count, created_at FROM documents ORDER BY name");
    expect(report.data.configuration).toEqual({
      questionSet: "questions.json",
      questionSetHash: expect.stringMatching(/^[0-9a-f]{64}$/),
      gitCommit: execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim(),
      uncommittedChanges: expect.any(Boolean),
      aiProvider: "fake",
      answerModel: "gpt-6-luna",
      reasoningEffort: "none",
      embeddingModel: "text-embedding-3-small",
      promptVersion: expect.any(String),
      topK: 5,
      minSimilarity: 0.05,
      maxChunkTokens: expect.any(Number),
      documents: imported.map((document) => ({
        name: document.name,
        pageCount: document.page_count,
        importedAt: document.created_at.toISOString(),
      })),
    });
    expect(report.markdown).toMatch(
      /^# Evaluation report\n\n\*\*fake provider, not a measurement\*\*\n/,
    );
    expectNoSecrets(report.json, report.markdown);

    // Each question has its own visitor, and a follow-up keeps it.
    const asked = 20 + followUps.length;
    expect(followUps.length).toBeGreaterThan(0);
    expect(await count("messages", "role = 'user'")).toBe(asked);
    expect(await count("conversations")).toBe(20);
    expect(await count("(SELECT DISTINCT visitor_id FROM conversations) v")).toBe(
      20,
    );
    // The cost of the summary is the cost that was settled, with no daily
    // count.
    const usage = await query<{ subject: string; cost_micros: string }>(
      "SELECT subject, cost_micros FROM usage_daily",
    );
    expect(usage.map(({ subject }) => subject)).toEqual(["global"]);
    expect(printed).toContain(
      `Cost: $${(Number(usage[0].cost_micros) / 1_000_000).toFixed(6)}`,
    );
  });

  it("records failed questions, goes on and exits with an error", async () => {
    const { status, output, printed } = evaluate(
      settings({ AI_PROVIDER: "openai", OPENAI_API_KEY: "sk-test-0123456789" }),
      refusing(),
    );

    expect(printed.slice(0, 20)).toEqual(
      questions.map(({ id }) => `${id}: error (INVALID_REQUEST)`),
    );
    expect(printed).toContain(
      "Questions: 20. Answered: 0, not found: 0, errors: 20, not asked: 0.",
    );
    expect(printed).toContain("Run complete.");
    expect(status).toBe(1);
    await expectNoText(output);
    const report = onlyReport();
    expect(report.markdown).toContain("**Not valid for comparison.**");
    expect(report.markdown).not.toContain("not a measurement");
    expectNoSecrets(report.json, report.markdown);
    // A follow-up whose previous question failed is not asked.
    expect(await count("messages", "role = 'user'")).toBe(20);
  });

  it("stops at the monthly cap and exits with an error", async () => {
    // Enough for a few questions.
    const { status, output, printed } = evaluate(
      settings({ MONTHLY_COST_CAP_USD: "0.002" }),
    );

    const lines = printed.slice(0, 20);
    const first = lines.findIndex((text) => text.endsWith(": not asked"));
    expect(first).toBeGreaterThan(0);
    expect(lines.slice(first)).toEqual(
      questions.slice(first).map(({ id }) => `${id}: not asked`),
    );
    expect(printed).toContain(
      "Run incomplete: the monthly cost cap was reached.",
    );
    expect(status).toBe(1);
    await expectNoText(output);
    const report = onlyReport();
    expect(report.markdown).toContain("**Incomplete run.**");
    expect(report.data.questions.at(-1)?.result.outcome).toBe("not_asked");
  });

  it("prints the summary and exits with an error when the save fails", () => {
    // A file where the folder of the reports goes.
    writeFileSync(join(folder, "docs"), "");

    const { status, stderr, printed } = evaluate();

    expect(printed.at(-1)).toBe("Run complete.");
    expect(stderr).toMatch(/^Unexpected error: name=\w+ code=\w+\n$/);
    expect(status).toBe(1);
  });

  it("writes a second report beside the first, then the held-out one", () => {
    expect(evaluate().status).toBe(0);
    const first = onlyReport();

    expect(evaluate().status).toBe(0);
    expect(reportNames()).toHaveLength(2);

    const { status, printed } = evaluate(settings(), noNetwork(), [
      "--held-out",
    ]);
    expect(status).toBe(0);
    expect(printed.slice(0, heldOut.length)).toEqual(
      heldOut.map(({ id }) => line(id)),
    );

    const names = reportNames();
    expect(names).toHaveLength(3);
    expect(readReport(`${first.name}.json`)).toBe(first.json);
    expect(readReport(`${first.name}.md`)).toBe(first.markdown);
    const held = JSON.parse(readReport(`${names[2]}.json`)) as Report;
    expect(names[2]).toMatch(/Z-held-out$/);
    expect(held.configuration.questionSet).toBe("held-out-questions.json");
    expect(held.configuration.questionSetHash).not.toBe(
      first.data.configuration.questionSetHash,
    );
    expect(held.questions.map(({ id }) => id)).toEqual(
      heldOut.map(({ id }) => id),
    );
  });

  it("renders a reviewed file again with no database, key or variable", () => {
    expect(evaluate().status).toBe(0);
    const report = onlyReport();
    expect(report.markdown).toContain("correctness not reviewed");

    for (const question of report.data.questions) {
      question.review.verdict = "correct";
      if (!question.answerable) question.review.inventsPolicy = false;
    }
    const reviewed = JSON.stringify(report.data);
    writeFileSync(reportPath(`${report.name}.json`), reviewed);

    const file = join("docs", "eval", `${report.name}.json`);
    const { status, stderr, printed } = evaluate({}, noNetwork(), [
      "--render",
      file,
    ]);

    expect(stderr).toBe("");
    expect(printed).toEqual([`Rendered: ${file.replace(/json$/, "md")}`]);
    expect(status).toBe(0);
    expect(reportNames()).toEqual([report.name]);
    expect(readReport(`${report.name}.json`)).toBe(reviewed);
    expect(readReport(`${report.name}.md`)).toContain(
      "- Correct answers: 20 of 20",
    );
  });

  it("prints how to use it for an unknown option, and starts no run", async () => {
    const { status, stderr, printed } = evaluate(settings(), noNetwork(), [
      "--heldout",
    ]);

    expect(stderr).toMatch(/^Usage .*\n {2}npm run eval /);
    expect(printed).toEqual([]);
    expect(status).toBe(1);
    expect(reportNames()).toEqual([]);
    expect(await count("conversations")).toBe(0);
  });

  const oneNamed = "WHERE name = 'account-help.pdf'";
  const add = (name: string) =>
    `INSERT INTO documents (name, status) VALUES ('${name}', 'ready')`;

  it.each([
    ["is missing", `DELETE FROM documents ${oneNamed}`],
    ["is not ready", `UPDATE documents SET status = 'failed' ${oneNamed}`],
    ["is there twice", add("account-help.pdf")],
    ["is extra", add("other.pdf")],
  ])("asks nothing when a document %s", async (_, change) => {
    // A copy, so that the documents of the other tests stay.
    const own = await query<Record<string, unknown>>("SELECT * FROM documents");
    await query("CREATE TABLE kept_documents AS TABLE documents");
    await query("CREATE TABLE kept_chunks AS TABLE chunks");

    try {
      await query(change);

      const { status, stderr, printed } = evaluate();

      expect(stderr).toBe(
        `Not started: the database must hold these documents and no other, each once and ready: ${documents.join(", ")}.\n`,
      );
      expect(printed).toEqual([]);
      expect(status).toBe(1);
      expect(reportNames()).toEqual([]);
      expect(await count("conversations")).toBe(0);
      expect(await count("usage_daily")).toBe(0);
    } finally {
      await query("DELETE FROM documents");
      await query("INSERT INTO documents SELECT * FROM kept_documents");
      await query("INSERT INTO chunks SELECT * FROM kept_chunks");
      await query("DROP TABLE kept_documents, kept_chunks");
    }
    expect(await count("documents")).toBe(own.length);
  });

  // Nothing listens on these, and a connection would end in another message.
  it.each([
    ["a remote host", "postgres://admin:s3cret@db.invalid:5432/app"],
    [
      "a host parameter",
      "postgres://admin:s3cret@localhost/app?host=db.invalid",
    ],
  ])("does not start with %s, without showing the URL", (_, url) => {
    const { status, stderr, printed } = evaluate(
      settings({ DATABASE_URL: url }),
    );

    expect(stderr).toBe(
      "Not started: the host of DATABASE_URL must be localhost, 127.0.0.1 or ::1, with no host parameter.\n",
    );
    expect(printed).toEqual([]);
    expect(status).toBe(1);
  });

  it.each(["held_out", "label", "render"])(
    "starts no run when npm kept the %s option",
    async (option) => {
      // As npm 11 does for an option without "--".
      vi.stubEnv(`npm_config_${option}`, "true");

      const { status, stderr, printed } = evaluate();
      vi.unstubAllEnvs();

      expect(stderr).toMatch(/^Usage \(the options go after --/);
      expect(printed).toEqual([]);
      expect(status).toBe(1);
      expect(reportNames()).toEqual([]);
      expect(await count("conversations")).toBe(0);
    },
  );

  it.each(["127.0.0.1", "[::1]"])("tries to connect to %s", (host) => {
    const { status, stderr, output } = evaluate(
      settings({ DATABASE_URL: `postgres://admin:s3cret@${host}:1/app` }),
    );

    expect(stderr).toMatch(/^Unexpected error: name=\w+ code=\w+\n$/);
    expect(output).not.toContain("s3cret");
    expect(status).toBe(1);
  });
});
