import { route } from "@/shared/lib/route";

// Liveness: the process answers. It must not depend on the database.
export const GET = route(async () => Response.json({ status: "ok" }));
