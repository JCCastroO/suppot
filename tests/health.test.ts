import { createServer, Socket, type AddressInfo, type Server } from "node:net";
import { connection } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { closePool } from "./support/pool";

// The health routes without a database. The answers of a real one are in
// health.integration.test.ts.

// Outside a request, the real connection() throws.
vi.mock("next/server", () => ({ connection: vi.fn() }));

const password = "s3cr3t-password";
const urlOn = (port: number) =>
  `postgres://suppot-user:${password}@127.0.0.1:${port}/suppot-db`;

let output: string;

beforeEach(() => {
  output = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output += String(chunk);
    return true;
  });
});

afterEach(async () => {
  await closePool();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
});

async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

const close = (server: Server) =>
  new Promise((resolve) => server.close(resolve));

describe("GET /api/health", () => {
  it("returns 200 at request time without calling the database", async () => {
    // A port with nothing behind it: the database is stopped.
    vi.stubEnv("DATABASE_URL", urlOn(1));
    const connect = vi.spyOn(Socket.prototype, "connect");
    const { GET } = await import("@/app/api/health/route");

    const response = await GET();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "ok" });
    expect(connect).not.toHaveBeenCalled();
    expect(globalThis).not.toHaveProperty("suppotPool");
    // connection() is what keeps the handler from being prerendered.
    expect(connection).toHaveBeenCalled();
  });
});

describe("GET /api/health/ready without an answering database", () => {
  async function expectUnavailable(url: string): Promise<void> {
    vi.stubEnv("DATABASE_URL", url);
    const { GET } = await import("@/app/api/health/ready/route");
    const started = Date.now();

    const response = await GET();

    expect(Date.now() - started).toBeLessThan(10_000);
    expect(response.status).toBe(503);
    const body = await response.json();
    // Exactly these fields: no host, SQL, stack or driver message.
    expect(body).toEqual({
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: "The service is temporarily unavailable.",
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
    });

    const lines = output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toMatchObject([
      {
        msg: "Database check failed",
        requestId: body.error.requestId,
        err: { name: expect.any(String) },
      },
    ]);
    for (const secret of [url, password, "suppot-user", "suppot-db"]) {
      expect(output).not.toContain(secret);
    }
  }

  it("returns 503 and logs when connections are refused", async () => {
    const server = createServer();
    const port = await listen(server);
    await close(server);

    await expectUnavailable(urlOn(port));
  });

  it(
    "returns 503 and logs when a connection is accepted and never answered",
    { timeout: 15_000 },
    async () => {
      const sockets: Socket[] = [];
      const server = createServer((socket) => sockets.push(socket));
      const port = await listen(server);

      try {
        await expectUnavailable(urlOn(port));
        expect(sockets).toHaveLength(1);
      } finally {
        for (const socket of sockets) socket.destroy();
        await close(server);
      }
    },
  );
});
