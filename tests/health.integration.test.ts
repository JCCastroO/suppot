import { eq } from "drizzle-orm";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import type { PoolClient } from "pg";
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

import { GET } from "@/app/api/health/ready/route";
import { validateConfig } from "@/shared/config";
import { getDb, getPool } from "@/shared/db/client";
import { chunks, documents } from "@/shared/db/schema";

import { fakeAdminEnv } from "./support/admin-env";
import { fakeTurnstileEnv } from "./support/turnstile-env";
import { createTestDatabase } from "./support/database";
import { closePool } from "./support/pool";
import { databaseUrl, runOnServer } from "./support/server";

// The client and the readiness check against a real database of their own.

// Outside a request, the real connection() throws.
vi.mock("next/server", () => ({ connection: vi.fn() }));

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let output: string;

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.drop();
});

beforeEach(() => {
  output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("DATABASE_URL_DIRECT", "");
  vi.stubEnv("AI_PROVIDER", "fake");
  for (const [name, value] of Object.entries({
    ...fakeAdminEnv,
    ...fakeTurnstileEnv,
  })) {
    vi.stubEnv(name, value);
  }
});

afterEach(async () => {
  await closePool();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const databaseName = () => new URL(database.url).pathname.slice(1);

/** Runs a statement from another database of the server. */
const asAdmin = (statement: string) =>
  runOnServer(databaseUrl(database.url, "postgres"), statement);

/** Ends every connection to this file's database, and waits for it. */
const terminateConnections = () =>
  asAdmin(
    `SELECT pg_terminate_backend(pid, 5000) FROM pg_stat_activity
     WHERE datname = '${databaseName()}'`,
  );

async function expectReady(): Promise<void> {
  const response = await GET();

  expect(response.status, output).toBe(200);
  expect(await response.json()).toEqual({ status: "ok" });
}

async function expectUnavailable(): Promise<string> {
  const response = await GET();
  const body = await response.json();

  expect(response.status).toBe(503);
  expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
  return body.error.requestId;
}

describe("getDb", () => {
  it("writes and reads a document with a chunk, with DATABASE_URL only", async () => {
    validateConfig();
    const embedding = Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0));

    const [document] = await getDb()
      .insert(documents)
      .values({ name: "manual.pdf", status: "ready" })
      .returning();
    await getDb().insert(chunks).values({
      documentId: document.id,
      page: 1,
      position: 0,
      content: "Refunds take five days.",
      embedding,
    });

    const rows = await getDb()
      .select({
        name: documents.name,
        content: chunks.content,
        embedding: chunks.embedding,
      })
      .from(chunks)
      .innerJoin(documents, eq(chunks.documentId, documents.id))
      .where(eq(documents.id, document.id));
    expect(rows).toEqual([
      { name: "manual.pdf", content: "Refunds take five days.", embedding },
    ]);

    await getDb().delete(documents).where(eq(documents.id, document.id));
  });
});

describe("GET /api/health/ready", () => {
  it("returns 200 when the query succeeds", async () => {
    await expectReady();

    expect(output).toBe("");
  });

  it("goes from 200 to 503 and back to 200 with the same pool", async () => {
    await expectReady();
    const pool = getPool();

    try {
      await asAdmin(
        `ALTER DATABASE ${databaseName()} ALLOW_CONNECTIONS false`,
      );
      await terminateConnections();

      const requestId = await expectUnavailable();

      expect(output).toContain('"msg":"Database check failed"');
      expect(output).toContain(`"requestId":"${requestId}"`);
      expect(output).not.toContain(database.url);
      expect(output).not.toContain(new URL(database.url).host);
    } finally {
      await asAdmin(`ALTER DATABASE ${databaseName()} ALLOW_CONNECTIONS true`);
    }

    await expectReady();
    expect(getPool()).toBe(pool);
  });

  it(
    "returns 503 and destroys the connection when a query is never answered",
    { timeout: 15_000 },
    async () => {
      // Forwards to the database until it is frozen.
      const target = new URL(database.url);
      const sockets: Socket[] = [];
      let frozen = false;
      const proxy = createServer((client) => {
        const server = connect(Number(target.port), target.hostname);
        sockets.push(client, server);
        client.on("data", (data) => {
          if (!frozen) server.write(data);
        });
        server.on("data", (data) => client.write(data));
        client.on("error", () => server.destroy());
        server.on("error", () => client.destroy());
      });
      await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
      const url = new URL(database.url);
      url.hostname = "127.0.0.1";
      url.port = String((proxy.address() as AddressInfo).port);
      vi.stubEnv("DATABASE_URL", url.toString());
      // The configuration is cached, so the modules are loaded anew.
      vi.resetModules();
      const { GET: ready } = await import("@/app/api/health/ready/route");

      try {
        expect((await ready()).status).toBe(200);
        expect(getPool().totalCount).toBe(1);
        frozen = true;
        const started = Date.now();

        const response = await ready();

        expect(Date.now() - started).toBeLessThan(5000);
        expect(response.status).toBe(503);
        expect(getPool().totalCount).toBe(0);
      } finally {
        for (const socket of sockets) socket.destroy();
        await new Promise((done) => proxy.close(done));
        vi.resetModules();
      }
    },
  );
});

// An "error" event without a listener would be an uncaught exception, which
// ends the process and fails the run.
describe("a lost connection", () => {
  it("is logged when idle, and the same pool recovers", async () => {
    await expectReady();
    const pool = getPool();
    expect(pool.idleCount).toBe(1);

    await terminateConnections();
    await vi.waitFor(() => expect(pool.totalCount).toBe(0));

    expect(output).toContain('"msg":"Lost an idle database connection"');
    expect(output).toContain('"code":"57P01"');
    await expectReady();
    expect(getPool()).toBe(pool);
  });

  it("does not crash the process inside an open transaction", async () => {
    const pool = getPool();
    let held: PoolClient | undefined;
    pool.once("acquire", (client) => {
      held = client;
    });

    const transaction = getDb().transaction(async (tx) => {
      await tx.execute("select 1");
      // "end", not "error": a listener here would hide a missing one.
      const ended = new Promise((done) => held!.once("end", () => done(true)));
      await terminateConnections();
      await ended;
      await tx.execute("select 1");
    });

    await expect(transaction).rejects.toThrow();
    expect(pool.totalCount).toBe(0);
    await expectReady();
    expect(getPool()).toBe(pool);
  });
});
