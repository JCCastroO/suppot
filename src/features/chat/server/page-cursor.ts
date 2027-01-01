// The cursor of a paged list: the time and id of the last row of a page
// (ADR 0011). It comes back from the browser, so it is checked like any input.

import { z } from "zod";

export const pageSize = 25;

export type PageCursor = { createdAt: Date; id: string };

/** `<created_at in epoch milliseconds>_<id>` */
const cursorSchema = z
  .string()
  // 13 digits end in the year 2286, which the database can still compare.
  .regex(/^\d{1,13}_/)
  .transform((text) => {
    const [time, ...rest] = text.split("_");
    return { createdAt: new Date(Number(time)), id: rest.join("_") };
  })
  .pipe(z.object({ createdAt: z.date(), id: z.uuid() }));

export function encodeCursor({ createdAt, id }: PageCursor): string {
  return `${createdAt.getTime()}_${id}`;
}

/** Nothing for a value that is not a cursor: the list starts at its top. */
export function parseCursor(cursor: unknown): PageCursor | undefined {
  return cursorSchema.safeParse(cursor).data;
}
