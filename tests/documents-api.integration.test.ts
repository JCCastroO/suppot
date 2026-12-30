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

import { DELETE } from "@/app/api/documents/[id]/route";
import { GET } from "@/app/api/documents/route";
import { login } from "@/features/access";
import { getDb } from "@/shared/db/client";
import { documents } from "@/shared/db/schema";

import { fakeAdminPassword, signInAdminEnv } from "./support/admin-env";
import { appRoutes, isAdmin } from "./support/app-routes";
import { createTestDatabase } from "./support/database";
import { closePool } from "./support/pool";

// The routes of /api/documents with their guard, on a real database.

const { jar } = vi.hoisted(() => ({ jar: new Map<string, string>() }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name) } : undefined,
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));
vi.mock("next/cache", () => ({ io: async () => {} }));
// Outside a request, the real connection() throws.
vi.mock("next/server", () => ({ connection: vi.fn() }));

const host = "admin.example.com";
const origin = `https://${host}`;

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let id: string;

beforeAll(async () => {
  database = await createTestDatabase();
});

beforeEach(async () => {
  vi.stubEnv("DATABASE_URL", database.url);
  vi.stubEnv("SESSION_SECRET", signInAdminEnv.SESSION_SECRET);
  vi.stubEnv("ADMIN_PASSWORD_HASH", signInAdminEnv.ADMIN_PASSWORD_HASH);
  jar.clear();
  [{ id }] = await getDb()
    .insert(documents)
    .values({ name: "manual.pdf", status: "ready", pageCount: 1 })
    .returning({ id: documents.id });
});

afterEach(async () => {
  await getDb().delete(documents);
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await closePool();
  await database?.drop();
});

async function signIn() {
  const result = await login(fakeAdminPassword, "203.0.113.1");
  expect(result.ok).toBe(true);
}

const list = () =>
  GET(new Request(`${origin}/api/documents`, { headers: { host } }));

const remove = (headers: Record<string, string>) =>
  DELETE(
    new Request(`${origin}/api/documents/${id}`, {
      method: "DELETE",
      headers: { host, ...headers },
    }),
    { params: Promise.resolve({ id }) },
  );

const stored = () => getDb().select({ id: documents.id }).from(documents);

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ error: { code } });
}

it("is found by the route table as two admin route handlers", () => {
  const handlers = appRoutes()
    .filter((route) => route.kind === "route" && isAdmin(route))
    .map((route) => route.file);

  expect(handlers).toEqual(
    expect.arrayContaining([
      "api/documents/route.ts",
      "api/documents/[id]/route.ts",
    ]),
  );
});

describe("signed out", () => {
  it("cannot list the documents", async () => {
    await expectError(await list(), 401, "UNAUTHORIZED");
  });

  it("cannot delete a document", async () => {
    await expectError(await remove({ origin }), 401, "UNAUTHORIZED");

    expect(await stored()).toEqual([{ id }]);
  });
});

describe("signed in", () => {
  beforeEach(signIn);

  it("lists the documents", async () => {
    const response = await list();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject([{ id, name: "manual.pdf" }]);
  });

  it.each([
    ["from another origin", { origin: "https://evil.example" }],
    ["without an Origin", {}],
  ])("cannot delete %s", async (_, headers) => {
    await expectError(await remove(headers), 403, "FORBIDDEN");

    expect(await stored()).toEqual([{ id }]);
  });

  it("deletes a document from the same origin", async () => {
    const response = await remove({ origin });

    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe("");
    expect(await stored()).toEqual([]);
  });
});
