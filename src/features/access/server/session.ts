// The admin session (ADR 0016): a stateless, encrypted cookie that holds only
// its expiry time. Only this feature uses iron-session.
import "server-only";
import { sealData, unsealData } from "iron-session";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { z } from "zod";

import { getSessionConfig } from "@/shared/config";
import { err, ok, type Result } from "@/shared/lib/result";

const cookieName = "admin_session";
const lifetimeSeconds = 8 * 60 * 60;

const sessionContentSchema = z.strictObject({
  /** In milliseconds since the epoch. */
  expiresAt: z.number().int(),
});

export type AdminSession = z.infer<typeof sessionContentSchema>;

// iron-session ends a seal with its format version, which the seal's signature
// does not cover: it accepts any text there. So the one it writes is required.
const sealedValue = /^[^~]+~2$/;

const cookieAttributes = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
});

/** Signs the admin in. Only a Server Action or a route handler can call it. */
export async function createSession(): Promise<void> {
  const store = await cookies();
  const { SESSION_SECRET } = getSessionConfig();
  const session: AdminSession = {
    expiresAt: Date.now() + lifetimeSeconds * 1000,
  };
  const value = await sealData(session, {
    password: SESSION_SECRET,
    ttl: lifetimeSeconds,
  });

  store.set(cookieName, value, {
    ...cookieAttributes(),
    maxAge: lifetimeSeconds,
  });
}

/**
 * Removes the cookie from this browser. A copy of it works until it expires.
 * Only a Server Action or a route handler can call it.
 */
export async function destroySession(): Promise<void> {
  const store = await cookies();
  if (!store.get(cookieName)) return;

  store.set(cookieName, "", { ...cookieAttributes(), maxAge: 0 });
}

/** The content of the cookie, or nothing when it cannot be opened. */
async function open(value: string, password: string): Promise<unknown> {
  if (!sealedValue.test(value)) return undefined;
  try {
    return await unsealData(value, { password, ttl: lifetimeSeconds });
  } catch {
    return undefined;
  }
}

/** The admin's session. It never writes the cookie, so use does not renew it. */
export async function requireAdmin(): Promise<
  Result<AdminSession, "UNAUTHENTICATED">
> {
  // cookies() stops a prerender at build time. A runtime prerender, for a
  // prefetch, resolves it, and io() stops that one. Both come before the clock
  // is read, here and inside unsealData, and outside any try.
  const value = (await cookies()).get(cookieName)?.value;
  await io();
  // Read even without a cookie, so that a bad secret does not look like being
  // signed out.
  const { SESSION_SECRET } = getSessionConfig();

  const content = value ? await open(value, SESSION_SECRET) : undefined;
  const session = sessionContentSchema.safeParse(content);

  // Our own check, with none of the tolerance of the library.
  if (!session.success || Date.now() >= session.data.expiresAt) {
    return err("UNAUTHENTICATED", "Sign in to continue.");
  }
  return ok(session.data);
}
