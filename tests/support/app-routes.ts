// Also loaded by Playwright, so it does not import "vitest" or src/.
import { readdirSync } from "node:fs";
import { join } from "node:path";

// The table of the routes under src/app, for the tests that prove that the admin
// is protected (ADR 0017). Every route is the admin's unless it is listed here.

/** The paths that anyone may open. A new public route is added here. */
export const publicRoutes = [
  "/",
  "/admin/login",
  "/api/health",
  "/api/health/ready",
  "/api/messages",
];

export const placeholderId = "00000000-0000-4000-8000-000000000000";

export const appFolder = join(__dirname, "../../src/app");

export type AppRoute = {
  /** Relative to src/app, with "/". */
  file: string;
  kind: "page" | "route";
  /** The URL path, with a placeholder UUID for each dynamic segment. */
  path: string;
  /** What Next.js passes to the route as `params`. */
  params: Record<string, string | string[]>;
};

const routeFile = /^(page|route)\.[^.]+$/;
const knownExtension = /\.(tsx|ts|jsx|js)$/;
const staticSegment = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const routeGroup = /^\([a-z0-9-]+\)$/;
// "[id]" and "[...slug]". Not "[[...slug]]", which also matches without it.
const dynamicSegment = /^\[(\.\.\.)?([A-Za-z0-9_]+)\]$/;

function routeOf(file: string): AppRoute {
  const folders = file.split("/");
  const name = folders.pop() as string;
  if (!knownExtension.test(name)) {
    throw new Error(`Unknown kind of route file: ${file}`);
  }

  const params: AppRoute["params"] = {};
  const segments = folders.flatMap((folder) => {
    if (routeGroup.test(folder)) return [];
    if (staticSegment.test(folder)) return [folder];

    const dynamic = dynamicSegment.exec(folder);
    // Guessing the URL of another syntax could leave a route untested.
    if (!dynamic) {
      throw new Error(`Unknown folder syntax "${folder}" in ${file}`);
    }
    const [, catchAll, param] = dynamic;
    params[param] = catchAll ? [placeholderId] : placeholderId;
    return [placeholderId];
  });

  return {
    file,
    kind: name.startsWith("page.") ? "page" : "route",
    path: `/${segments.join("/")}`,
    params,
  };
}

/** The routes among files given relative to src/app. */
export function routesOf(files: string[]): AppRoute[] {
  return files
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => routeFile.test(file.slice(file.lastIndexOf("/") + 1)))
    .map(routeOf);
}

export const appRoutes = (): AppRoute[] =>
  routesOf(readdirSync(appFolder, { recursive: true, encoding: "utf8" }));

export const isAdmin = ({ path }: AppRoute): boolean =>
  !publicRoutes.includes(path);

/** The entries of a public list that match nothing that was found. */
export const unmatched = (list: string[], found: string[]): string[] =>
  list.filter((entry) => !found.includes(entry));
