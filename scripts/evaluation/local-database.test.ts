import { describe, expect, it } from "vitest";

import { isLocalDatabaseUrl } from "./local-database";

const url = (host: string, query = "") =>
  `postgres://user:secret@${host}/suppot${query}`;

describe("isLocalDatabaseUrl", () => {
  it.each([
    url("localhost"),
    url("localhost:5432"),
    url("127.0.0.1:5432"),
    url("[::1]:5432"),
    url("[0:0:0:0:0:0:0:1]"),
    url("localhost", "?sslmode=disable"),
    "postgresql://localhost/suppot",
  ])("accepts %s", (local) => {
    expect(isLocalDatabaseUrl(local)).toBe(true);
  });

  it.each([
    url("db.example.com"),
    url("10.0.0.5:5432"),
    url("127.0.0.2"),
    url("0.0.0.0"),
    url("[::2]"),
    url("localhost.example.com"),
    // No host: pg would take it from PGHOST.
    "postgres:///suppot",
    url("localhost", "?host=db.example.com"),
    url("127.0.0.1", "?sslmode=require&host=db.example.com"),
    url("localhost", "?h%6Fst=db.example.com"),
    url("localhost", "?host="),
    "postgres://localhost@db.example.com/suppot",
  ])("refuses %s", (remote) => {
    expect(isLocalDatabaseUrl(remote)).toBe(false);
  });
});
