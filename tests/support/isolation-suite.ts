import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTestDatabase } from "./database";

// Two files call this and commit the same row. On a shared database, one of
// them would fail to create the table or to insert the key.
export function describeOwnDatabase(owner: string): void {
  describe(`the database of the ${owner} file`, () => {
    let database: Awaited<ReturnType<typeof createTestDatabase>>;
    const clients: Client[] = [];

    async function connect(): Promise<Client> {
      const client = new Client({ connectionString: database.url });
      await client.connect();
      clients.push(client);
      return client;
    }

    beforeAll(async () => {
      database = await createTestDatabase();
    });

    afterAll(async () => {
      await Promise.all(clients.map((client) => client.end()));
      await database?.drop();
    });

    it("sees only its own committed row", async () => {
      const writer = await connect();
      await writer.query(
        "CREATE TABLE same_row (id integer PRIMARY KEY, owner text NOT NULL)",
      );
      await writer.query("INSERT INTO same_row VALUES (1, $1)", [owner]);

      // A second connection sees the row, so it was really committed.
      const reader = await connect();
      const { rows } = await reader.query("SELECT id, owner FROM same_row");

      expect(rows).toEqual([{ id: 1, owner }]);
    });
  });
}
