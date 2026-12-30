// The visitor's identity (ADR 0004): a signed cookie that holds a random id and
// nothing else. Never log the id or the cookie.
import "server-only";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { z } from "zod";

import { deriveKey } from "@/shared/lib/derive-key";

const cookieName = "visitor";
const lifetimeSeconds = 30 * 24 * 60 * 60;

// A UUID and the 43 base64url characters of its HMAC-SHA256.
const cookieSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[A-Za-z0-9_-]{43}$/,
  );

const signatureOf = (id: string) =>
  createHmac("sha256", deriveKey("visitor-cookie"))
    .update(id)
    .digest("base64url");

/**
 * The id in the visitor's cookie, or nothing when there is no cookie that we
 * signed. It never writes the cookie, so use does not renew it.
 */
export async function readVisitorId(): Promise<string | undefined> {
  const store = await cookies();
  const cookie = cookieSchema.safeParse(store.get(cookieName)?.value);
  if (!cookie.success) return undefined;

  const [id, signature] = cookie.data.split(".");
  // The text, not the bytes: the last character has bits that decoding drops.
  // The format check gives both sides the length that timingSafeEqual needs.
  const matches = timingSafeEqual(
    Buffer.from(signature),
    Buffer.from(signatureOf(id)),
  );
  return matches ? id : undefined;
}

/**
 * Gives the visitor a new id. Only a Server Action or a route handler can call
 * it, and before the response starts to stream.
 */
export async function issueVisitorId(): Promise<string> {
  // Before the id is drawn: cookies() stops a prerender at build time.
  const store = await cookies();
  const id = randomUUID();

  store.set(cookieName, `${id}.${signatureOf(id)}`, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: lifetimeSeconds,
  });
  return id;
}
