// What CI checks on the production image (spec 13). It needs Docker and Node.js,
// and no installed package. It removes the containers and the network that it
// creates. Run it with `node tests/image/check-image.mts <image>`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

import { fakeAdminPassword, signInAdminEnv } from "../support/admin-env.ts";
import { testTurnstileEnv } from "../support/turnstile-env.ts";

const image = process.argv[2];
assert.ok(image, "Usage: node tests/image/check-image.mts <image>");

const port = 3000;
const name = `suppot-image-check-${process.pid}`;
const appContainer = `${name}-app`;
const databaseContainer = `${name}-db`;
const network = `${name}-net`;

/** Every runtime variable that has no default, with public test values. */
const appEnv = (databaseUrl: string) => ({
  DATABASE_URL: databaseUrl,
  AI_PROVIDER: "fake",
  ...signInAdminEnv,
  ...testTurnstileEnv,
});

const docker = (...args: string[]) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 120_000,
  }).trim();

const envFlags = (env: Record<string, string>) =>
  Object.entries(env).flatMap(([key, value]) => ["--env", `${key}=${value}`]);

// Runs JavaScript with the Node.js of the image, in its folder.
const nodeInImage = (code: string, env: Record<string, string>) =>
  docker("run", "--rm", ...envFlags(env), image, "node", "-e", code);

function startApp(databaseUrl: string, ...options: string[]): string {
  docker(
    "run",
    "--detach",
    "--name",
    appContainer,
    // A free port of the loopback of this machine.
    "--publish",
    `127.0.0.1::${port}`,
    ...options,
    ...envFlags(appEnv(databaseUrl)),
    image,
  );

  return `http://${docker("port", appContainer, `${port}/tcp`).split("\n")[0]}`;
}

/** Asks until the answer is 200. Fails at the deadline. */
async function expectOk(url: string, deadline: number): Promise<void> {
  let last: unknown = "no request was made";

  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())),
      });
      if (response.status === 200) return;
      last = `status ${response.status}`;
    } catch (error) {
      // The server does not listen yet.
      last = error;
    }
    await sleep(100);
  }

  assert.fail(`${url} did not answer 200 in time: ${String(last)}`);
}

async function check(label: string, run: () => unknown): Promise<void> {
  await run();
  console.log(`ok - ${label}`);
}

async function checkImage(): Promise<void> {
  await check("the user of the container is not root", () => {
    assert.notEqual(docker("run", "--rm", image, "id", "-u"), "0");
  });

  await check("the history, variables and files hold no secret", () => {
    // Names of secrets and shapes of keys, connection strings and hashes.
    const secret =
      /SECRET|PASSWORD|API_?KEY|DATABASE_URL|sk-[\w-]{16,}|postgres(ql)?:\/\/|\$argon2/i;
    const history = docker("history", "--no-trunc", "--format", "{{.CreatedBy}}", image);
    const variables = docker("image", "inspect", "--format", "{{json .Config.Env}}", image);

    assert.doesNotMatch(history, secret);
    assert.doesNotMatch(variables, secret);
    assert.equal(docker("run", "--rm", image, "find", "/app", "-name", ".env*"), "");
  });

  await check("Argon2 verifies a password inside the image", () => {
    const verify = `require("@node-rs/argon2")
      .verify(process.env.ADMIN_PASSWORD_HASH, process.env.PASSWORD)
      .then((matches) => console.log(matches));`;
    const { ADMIN_PASSWORD_HASH } = signInAdminEnv;

    for (const [PASSWORD, expected] of [
      [fakeAdminPassword, "true"],
      ["not the password", "false"],
    ]) {
      assert.equal(nodeInImage(verify, { ADMIN_PASSWORD_HASH, PASSWORD }), expected);
    }
  });

  // Nothing listens on port 1 of the container.
  const unreachable = "postgres://suppot:suppot@127.0.0.1:1/suppot";
  let origin = "";

  await check("/api/health answers 200 within 5 seconds, without a database", async () => {
    const start = Date.now();
    origin = startApp(unreachable);
    await expectOk(`${origin}/api/health`, start + 5000);
    console.log(`  answered ${Date.now() - start} ms after the start`);

    const ready = await fetch(`${origin}/api/health/ready`);
    assert.equal(ready.status, 503);
  });

  // The published port reaches the address of the container, and this request
  // its loopback: the server listens on both, so on every interface.
  await check("the server listens on 0.0.0.0:3000", () => {
    const status = docker(
      "exec",
      appContainer,
      "node",
      "-e",
      `fetch("http://127.0.0.1:${port}/api/health").then((r) => console.log(r.status));`,
    );
    assert.equal(status, "200");
  });

  await check("the server serves public/ and .next/static", async () => {
    const chunk = docker("exec", appContainer, "find", ".next/static", "-name", "*.js")
      .split("\n")[0];
    assert.ok(chunk, "the image has no JavaScript file in .next/static");

    for (const path of ["/robots.txt", chunk.replace(".next/", "/_next/")]) {
      assert.equal((await fetch(`${origin}${path}`)).status, 200, path);
    }
  });

  docker("rm", "--force", appContainer);

  await check("a start against an empty database creates no table", async () => {
    docker("network", "create", network);
    docker(
      "run",
      "--detach",
      "--name",
      databaseContainer,
      "--network",
      network,
      "--env",
      "POSTGRES_PASSWORD=suppot",
      "pgvector/pgvector:pg18",
    );
    // Over TCP: the image's temporary init server listens on the socket only.
    const psql = (query: string) =>
      docker(
        "exec",
        databaseContainer,
        "psql",
        "postgres://postgres:suppot@127.0.0.1:5432/postgres",
        "--tuples-only",
        "--no-align",
        "--command",
        query,
      );
    const deadline = Date.now() + 60_000;
    for (;;) {
      try {
        psql("select 1");
        break;
      } catch (error) {
        if (Date.now() > deadline) throw error;
        await sleep(500);
      }
    }

    const url = `postgres://postgres:suppot@${databaseContainer}:5432/postgres`;
    const app = startApp(url, "--network", network);
    // The app has started and reaches the database.
    await expectOk(`${app}/api/health/ready`, Date.now() + 30_000);

    assert.equal(
      psql(
        "select count(*) from pg_tables where schemaname not in ('pg_catalog', 'information_schema')",
      ),
      "0",
    );
  });
}

try {
  await checkImage();
} catch (error) {
  // The log of the app, which holds no secret, says why it did not answer.
  spawnSync("docker", ["logs", appContainer], { stdio: "inherit" });
  throw error;
} finally {
  for (const args of [
    ["rm", "--force", "--volumes", appContainer, databaseContainer],
    ["network", "rm", network],
  ]) {
    spawnSync("docker", args, { stdio: "ignore" });
  }
}
