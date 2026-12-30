// The guard of every admin route handler (ADR 0017).
import "server-only";

import { errorResponse } from "@/shared/lib/errors";
import { route } from "@/shared/lib/route";

import { requireAdmin } from "./session";

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Whether `Origin` names the host of the request. The host is found as Next.js
 * finds it for Server Actions. Never `request.url`, which can hold the server's
 * internal address. The scheme is not compared: the app does not see HTTPS
 * behind the ingress.
 */
function isSameOrigin({ headers }: Request): boolean {
  const forwarded = headers.get("x-forwarded-host")?.split(",")[0].trim();
  const host = forwarded || headers.get("host");
  const origin = headers.get("origin");
  if (!host || !origin || !URL.canParse(origin)) return false;

  return new URL(origin).host.toLowerCase() === host.toLowerCase();
}

/**
 * `route` for the admin: 401 without a session, and then 403 for a request
 * that may change state and comes from another origin. No cache may keep any of
 * its responses.
 */
export function adminRoute<R extends Request, Rest extends unknown[]>(
  handler: (request: R, ...rest: Rest) => Promise<Response>,
): (request: R, ...rest: Rest) => Promise<Response> {
  const guarded = route(async (request: R, ...rest: Rest) => {
    const session = await requireAdmin();
    if (!session.ok) {
      return errorResponse({
        code: "UNAUTHORIZED",
        message: session.error.message,
      });
    }
    if (!safeMethods.has(request.method) && !isSameOrigin(request)) {
      return errorResponse({
        code: "FORBIDDEN",
        message: "This request came from another site.",
      });
    }

    return handler(request, ...rest);
  });

  // Around `route`, so that its 500 has the header too.
  return async (request: R, ...rest: Rest) => {
    const response = await guarded(request, ...rest);
    // A copy, because the headers of some responses cannot be changed.
    const uncached = new Response(response.body, response);
    uncached.headers.set("Cache-Control", "no-store");
    return uncached;
  };
}
