import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import ts from "typescript";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { adminRoute } from "@/features/access";
import { route } from "@/shared/lib/route";

import { fakeAdminEnv } from "./support/admin-env";
import {
  appFolder,
  type AppRoute,
  appRoutes,
  isAdmin,
  placeholderId,
  publicRoutes,
  routesOf,
  unmatched,
} from "./support/app-routes";

// Every admin page, route handler and Server Action checks the session
// (spec 06, ADR 0017). The files are found, not listed, so a new one is covered
// without a change here. tests/e2e/admin-protection.e2e.ts opens the pages.

const { session } = vi.hoisted(() => ({
  session: { cookie: undefined as string | undefined },
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "admin_session" && session.cookie !== undefined
        ? { name, value: session.cookie }
        : undefined,
  }),
}));
vi.mock("next/cache", () => ({ io: async () => {} }));
// Outside a request, the real connection() throws.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  connection: vi.fn(),
}));

/** The Server Actions that need no session, as "file#name". */
const publicActions = ["features/access/server/actions.ts#signIn"];

const src = join(__dirname, "../src");

const parse = (file: string, code: string) =>
  ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);

/** Whether the node or one inside it matches. Comments are no nodes. */
function some(node: ts.Node, matches: (node: ts.Node) => boolean): boolean {
  return (
    matches(node) ||
    (ts.forEachChild(node, (child) => some(child, matches) || undefined) ??
      false)
  );
}

const callsRequireAdmin = (node: ts.Node) =>
  some(
    node,
    (inner) =>
      ts.isCallExpression(inner) &&
      ts.isIdentifier(inner.expression) &&
      inner.expression.text === "requireAdmin",
  );

/** The problem of the source of an admin page, if it has one. */
function pageProblem(file: string, code: string): string | undefined {
  return callsRequireAdmin(parse(file, code))
    ? undefined
    : `${file} does not call requireAdmin`;
}

const isUseServer = (node: ts.Node) =>
  ts.isExpressionStatement(node) &&
  ts.isStringLiteral(node.expression) &&
  node.expression.text === "use server";

/** The directives at the start of a file. */
function prologueOf({ statements }: ts.SourceFile): ts.Statement[] {
  const end = statements.findIndex(
    (statement) =>
      !ts.isExpressionStatement(statement) ||
      !ts.isStringLiteral(statement.expression),
  );
  return statements.slice(0, end === -1 ? statements.length : end);
}

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) =>
  ts.canHaveModifiers(node) &&
  (ts.getModifiers(node)?.some((modifier) => modifier.kind === kind) ?? false);

/**
 * Every value that a file exports, with the code that runs for it. Without
 * code, such as for a re-export, it cannot be checked.
 */
function exportsOf(source: ts.SourceFile) {
  const locals = new Map<string, ts.Node>();
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.body) {
      locals.set(statement.name?.text ?? "default", statement);
    }
    if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList
        .declarations) {
        if (initializer) locals.set(name.getText(), initializer);
      }
    }
  }

  const found: { name: string; code?: ts.Node }[] = [];
  for (const statement of source.statements) {
    if (
      ts.isInterfaceDeclaration(statement) ||
      ts.isTypeAliasDeclaration(statement) ||
      hasModifier(statement, ts.SyntaxKind.DeclareKeyword)
    ) {
      continue;
    }

    if (ts.isExportAssignment(statement)) {
      const { expression } = statement;
      found.push({
        name: "default",
        code: ts.isIdentifier(expression)
          ? locals.get(expression.text)
          : expression,
      });
    } else if (ts.isExportDeclaration(statement)) {
      const { exportClause, isTypeOnly, moduleSpecifier } = statement;
      if (isTypeOnly) continue;
      if (!exportClause || !ts.isNamedExports(exportClause)) {
        found.push({ name: "*" });
        continue;
      }
      for (const element of exportClause.elements) {
        if (element.isTypeOnly) continue;
        const local = (element.propertyName ?? element.name).text;
        found.push({
          name: element.name.text,
          code: moduleSpecifier ? undefined : locals.get(local),
        });
      }
    } else if (hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      if (ts.isVariableStatement(statement)) {
        for (const { name, initializer } of statement.declarationList
          .declarations) {
          found.push({
            name: name.getText(),
            code: ts.isIdentifier(name) ? initializer : undefined,
          });
        }
      } else if (ts.isFunctionDeclaration(statement)) {
        // An overload has no body: the one with a body follows.
        if (!statement.body) continue;
        const isDefault = hasModifier(statement, ts.SyntaxKind.DefaultKeyword);
        found.push({
          name: isDefault ? "default" : statement.name!.text,
          code: statement,
        });
      } else {
        // A class, an enum, a namespace and so on.
        found.push({ name: statement.getText().split("\n")[0] });
      }
    }
  }
  return found;
}

/**
 * The Server Actions of a file, as "file#name", and the problems of the file.
 */
function checkActions(file: string, code: string, allowed: string[]) {
  const source = parse(file, code);
  const prologue: ts.Node[] = prologueOf(source);
  const problems: string[] = [];

  const inline = some(
    source,
    (node) => isUseServer(node) && !prologue.includes(node),
  );
  if (inline) problems.push(`${file} has an inline "use server"`);
  if (!prologue.some(isUseServer)) return { actions: [], problems };

  const actions = exportsOf(source).map(({ name, code }) => {
    const action = `${file}#${name}`;
    if (!allowed.includes(action) && !(code && callsRequireAdmin(code))) {
      problems.push(`${action} does not call requireAdmin`);
    }
    return action;
  });
  return { actions, problems };
}

const methods = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

const cookies = {
  "no cookie": undefined,
  // It ends as a seal does, so that opening it is tried.
  "an invalid cookie": "not-a-session~2",
};

type Handler = (request: NextRequest, context: unknown) => Promise<Response>;

/** The problem of one handler when it is called without a session. */
async function handlerProblem(
  handler: Handler,
  method: string,
  { path, params }: AppRoute,
): Promise<string | undefined> {
  // From the same origin, so that only the session can be the reason.
  const request = new NextRequest(`http://localhost${path}`, {
    method,
    headers: {
      host: "localhost",
      origin: "http://localhost",
      ...(session.cookie && { cookie: `admin_session=${session.cookie}` }),
    },
  });

  let response: Response;
  try {
    response = await handler(request, { params: Promise.resolve(params) });
  } catch (error) {
    return `threw ${String(error)}`;
  }
  if (response.status !== 401) return `answered ${response.status}`;

  const body = await response.json().catch(() => undefined);
  return body?.error?.code === "UNAUTHORIZED"
    ? undefined
    : "answered 401 without the code UNAUTHORIZED";
}

/** The problems of the exports of an admin route.ts. */
async function routeProblems(
  exported: Record<string, unknown>,
  appRoute: AppRoute,
): Promise<string[]> {
  const found = methods.filter((method) => method in exported);
  if (!found.length) return [`${appRoute.file} exports no HTTP method`];

  const problems: string[] = [];
  for (const method of found) {
    for (const [name, cookie] of Object.entries(cookies)) {
      session.cookie = cookie;
      const problem = await handlerProblem(
        exported[method] as Handler,
        method,
        appRoute,
      );
      if (problem) {
        problems.push(`${method} ${appRoute.file} with ${name} ${problem}`);
      }
    }
  }
  return problems;
}

const routes = appRoutes();
const adminPages = routes.filter((r) => r.kind === "page" && isAdmin(r));
const adminHandlers = routes.filter((r) => r.kind === "route" && isAdmin(r));

const sources = readdirSync(src, { recursive: true, encoding: "utf8" })
  .map((path) => path.replaceAll("\\", "/"))
  .filter((path) => /\.[cm]?[jt]sx?$/.test(path))
  .map((path) =>
    checkActions(path, readFileSync(join(src, path), "utf8"), publicActions),
  );

beforeEach(() => {
  session.cookie = undefined;
  vi.stubEnv("SESSION_SECRET", fakeAdminEnv.SESSION_SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the public lists", () => {
  it("have no route that matches nothing", () => {
    const paths = routes.map((r) => r.path);

    expect(unmatched(publicRoutes, paths)).toEqual([]);
  });

  it("have no Server Action that matches nothing", () => {
    const actions = sources.flatMap((source) => source.actions);

    expect(unmatched(publicActions, actions)).toEqual([]);
  });
});

describe("every admin page", () => {
  it("is found", () => {
    expect(adminPages).not.toEqual([]);
  });

  it("calls requireAdmin itself", () => {
    const problems = adminPages.flatMap(
      ({ file }) =>
        pageProblem(file, readFileSync(join(appFolder, file), "utf8")) ?? [],
    );

    expect(problems).toEqual([]);
  });
});

describe("every admin route handler", () => {
  it("is found", () => {
    expect(adminHandlers).not.toEqual([]);
  });

  it("answers 401 UNAUTHORIZED without a session", async () => {
    const problems: string[] = [];
    for (const appRoute of adminHandlers) {
      const exported = await import(join(appFolder, appRoute.file));
      problems.push(...(await routeProblems(exported, appRoute)));
    }

    expect(problems).toEqual([]);
  });
});

describe("every Server Action", () => {
  it("calls requireAdmin, unless public, and no directive is inline", () => {
    expect(sources.flatMap((source) => source.problems)).toEqual([]);
  });
});

// The checks above pass when nothing is wrong. These show that they can fail.

describe("the route table", () => {
  it("removes route groups and fills dynamic segments", () => {
    const table = routesOf([
      "(public)\\page.tsx",
      "admin/(tools)/documents/[id]/page.jsx",
      "api/files/[...slug]/route.js",
      "admin/layout.tsx",
    ]);

    expect(table.map(({ kind, path }) => [kind, path])).toEqual([
      ["page", "/"],
      ["page", `/admin/documents/${placeholderId}`],
      ["route", `/api/files/${placeholderId}`],
    ]);
    expect(table.map(({ params }) => params)).toEqual([
      {},
      { id: placeholderId },
      { slug: [placeholderId] },
    ]);
  });

  it.each([
    "admin/@modal/page.tsx",
    "admin/(.)documents/page.tsx",
    "admin/(..)(..)documents/page.tsx",
    "admin/_hidden/route.ts",
    "admin/[[...slug]]/page.tsx",
    "admin/%5Fname/page.tsx",
    "admin/page.mdx",
  ])("throws on %s", (file) => {
    expect(() => routesOf([file])).toThrow("Unknown");
  });

  it("counts an unlisted page as the admin's, and reports it", () => {
    const [page] = routesOf(["(public)/about/page.tsx"]);

    expect(isAdmin(page)).toBe(true);
    expect(
      pageProblem(page.file, "export default () => <main>About</main>;"),
    ).toBe("(public)/about/page.tsx does not call requireAdmin");
  });

  it("reports an entry of a public list that matches nothing", () => {
    expect(unmatched(["/", "/gone"], ["/"])).toEqual(["/gone"]);
  });
});

describe("the page check", () => {
  it.each([
    ["relies on a layout", "export default function Page() {}"],
    ["only names it in a comment", "// requireAdmin()\nexport default 1;"],
    ["only names it in a string", 'export default "requireAdmin()";'],
    ["only imports it", 'import { requireAdmin } from "@/features/access";'],
    ["re-exports a page", 'export { default } from "@/features/chat";'],
  ])("reports a page that %s", (_, code) => {
    expect(pageProblem("page.tsx", code)).toBeDefined();
  });

  it("accepts a page that calls it", () => {
    const code = "async function Page() { await requireAdmin(); }";

    expect(pageProblem("page.tsx", code)).toBeUndefined();
  });
});

describe("the handler check", () => {
  const [appRoute] = routesOf(["api/examples/[id]/route.ts"]);
  const handled = async () => Response.json([]);

  it("reports a handler that is not wrapped in adminRoute", async () => {
    await expect(
      routeProblems({ DELETE: route(handled) }, appRoute),
    ).resolves.toEqual([
      "DELETE api/examples/[id]/route.ts with no cookie answered 200",
      "DELETE api/examples/[id]/route.ts with an invalid cookie answered 200",
    ]);
  });

  it("accepts a wrapped handler, for every method", async () => {
    const exported = Object.fromEntries(
      methods.map((method) => [method, adminRoute(handled)]),
    );

    await expect(routeProblems(exported, appRoute)).resolves.toEqual([]);
  });

  it("reports a 401 with another code", async () => {
    const GET = async () =>
      Response.json({ error: { code: "OTHER" } }, { status: 401 });

    await expect(routeProblems({ GET }, appRoute)).resolves.toHaveLength(2);
  });

  it("reports a route that exports no method", async () => {
    await expect(routeProblems({}, appRoute)).resolves.toEqual([
      "api/examples/[id]/route.ts exports no HTTP method",
    ]);
  });
});

describe("the action check", () => {
  const check = (code: string) =>
    checkActions("a.ts", `"use server";\n${code}`, []).problems;

  it.each([
    ["x", "export async function x() {}"],
    ["x", "export async function x() { /* requireAdmin() */ }"],
    ["x", "export const x = async () => 'requireAdmin()';"],
    ["x", "export const x = wrap(async () => {});"],
    ["x", "async function y() {}\nexport { y as x };"],
    ["x", 'export { x } from "./b";'],
    ["x", 'import { x } from "./b";\nexport { x };'],
    ["*", 'export * from "./b";'],
    ["default", "export default async function () {}"],
    ["default", "export default async () => {};"],
    ["default", "async function x() {}\nexport default x;"],
    ["b", "export const a = () => requireAdmin(), b = async () => {};"],
    ["{ x }", "export const { x } = actions;"],
    ["export class X {}", "export class X {}"],
  ])("reports %s of %j", (name, code) => {
    expect(check(code)).toContain(`a.ts#${name} does not call requireAdmin`);
  });

  it.each([
    "export async function x() { await requireAdmin(); }",
    "export const x = async () => { await requireAdmin(); };",
    "export default async function () { await requireAdmin(); }",
    "const x = async () => requireAdmin();\nexport { x };",
    "export type X = string;\nexport interface Y {}",
    'export type { X } from "./b";',
  ])("accepts %j", (code) => {
    expect(check(code)).toEqual([]);
  });

  it("accepts an action of the public list only by its file", () => {
    const code = '"use server";\nexport async function signIn() {}';

    expect(checkActions("a.ts", code, ["a.ts#signIn"]).problems).toEqual([]);
    expect(checkActions("b.ts", code, ["a.ts#signIn"]).problems).toHaveLength(1);
  });

  it.each([
    'export default function Page() { async function x() { "use server"; } }',
    'export const x = async () => {\n  "use server";\n};',
    'import "server-only";\n"use server";',
  ])("reports the inline directive of %j", (code) => {
    expect(checkActions("a.tsx", code, []).problems).toEqual([
      'a.tsx has an inline "use server"',
    ]);
  });

  it("ignores a file that only names the directive", () => {
    const code = '// "use server"\nexport const text = "use server";';

    expect(checkActions("a.ts", code, [])).toEqual({
      actions: [],
      problems: [],
    });
  });
});
