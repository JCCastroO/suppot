import { checkDatabase } from "@/shared/db/health";
import { errorResponse } from "@/shared/lib/errors";
import { route } from "@/shared/lib/route";

// Readiness: the database answers too.
export const GET = route(async () => {
  const database = await checkDatabase();

  return database.ok
    ? Response.json({ status: "ok" })
    : errorResponse(database.error);
});
