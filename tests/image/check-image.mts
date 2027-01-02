// What CI checks on the production image (spec 13). It needs Docker and Node.js,
// and no installed package. It removes the containers and the network that it
// creates. Run it with `node tests/image/check-image.mts <image>`.
// It applies the migrations of drizzle/ to its own database with psql.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { request, type IncomingMessage } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

import { fakeAdminPassword, signInAdminEnv } from "../support/admin-env.ts";
import { testTurnstileEnv } from "../support/turnstile-env.ts";

const image = process.argv[2];
assert.ok(image, "Usage: node tests/image/check-image.mts <image>");

const port = 3000;
const name = `suppot-image-check-${process.pid}`;
const appContainer = `${name}-app`;
const databaseContainer = `${name}-db`;
const commandContainer = `${name}-command`;
const network = `${name}-net`;

// The database of this check, as the containers of its network reach it.
const databaseUrl = `postgres://postgres:suppot@${databaseContainer}:5432/postgres`;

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

  return publishedOrigin();
}

// Docker may choose another port each time the container starts.
const publishedOrigin = () =>
  `http://${docker("port", appContainer, `${port}/tcp`).split("\n")[0]}`;

const inspectApp = (format: string) =>
  docker("inspect", "--format", format, appContainer);

// Asks from inside the container, as the proxy of a published port may accept a
// connection that the server never sees. Prints "accepted", or the error code
// once a connection fails. With `until`, asks again while it is accepted.
function connectInside(until?: "refused"): string {
  const code = `
    const deadline = Date.now() + 5000;
    const attempt = () => {
      const socket = require("node:net").connect(${port}, "127.0.0.1");
      socket.on("connect", () => {
        socket.destroy();
        if (${until === "refused"} && Date.now() < deadline) setTimeout(attempt, 50);
        else console.log("accepted");
      });
      socket.on("error", (error) => console.log(error.code));
    };
    attempt();`;

  return docker("exec", appContainer, "node", "-e", code);
}

// Runs psql in the database container, over TCP: the image's temporary init
// server listens on the socket only.
const runPsql = (args: string[], input?: string) =>
  execFileSync(
    "docker",
    [
      "exec",
      "--interactive",
      databaseContainer,
      "psql",
      "postgres://postgres:suppot@127.0.0.1:5432/postgres",
      "--set=ON_ERROR_STOP=1",
      ...args,
    ],
    { encoding: "utf8", input, stdio: "pipe", timeout: 120_000 },
  ).trim();

const psql = (query: string) =>
  runPsql(["--tuples-only", "--no-align", "--command", query]);

// In the order of the journal of Drizzle.
function applyMigrations(): void {
  const folder = new URL("../../drizzle/", import.meta.url);
  const read = (path: string) => readFileSync(new URL(path, folder), "utf8");
  const { entries } = JSON.parse(read("meta/_journal.json")) as {
    entries: { tag: string }[];
  };

  runPsql(["--quiet"], entries.map(({ tag }) => read(`${tag}.sql`)).join("\n"));
}

// As the scheduled job runs it: another command than the server, the user of
// the image and one variable.
function deleteOldConversations(url: string) {
  const { status, stdout, stderr } = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "--name",
      commandContainer,
      "--network",
      network,
      ...envFlags({ DATABASE_URL: url }),
      image,
      "node",
      "commands/delete-old-conversations.js",
    ],
    { encoding: "utf8", timeout: 120_000 },
  );

  return { status, stdout: stdout.trim(), stderr: stderr.trim() };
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

    const app = startApp(databaseUrl, "--network", network);
    // The app has started and reaches the database.
    await expectOk(`${app}/api/health/ready`, Date.now() + 30_000);

    assert.equal(
      psql(
        "select count(*) from pg_tables where schemaname not in ('pg_catalog', 'information_schema')",
      ),
      "0",
    );
  });

  // The app of the check before has a connection to the database and no open
  // request. 143 is the code of a shutdown that Next.js completed (ADR 0029): a
  // container that `docker stop` had to kill has 137. The time is checked too, as
  // the default limit of `docker stop` is not the same in every engine.
  await check("docker stop ends the app with exit code 143", () => {
    const start = Date.now();
    docker("stop", appContainer);
    const time = Date.now() - start;
    console.log(`  stopped in ${time} ms`);
    assert.equal(inspectApp("{{.State.ExitCode}}"), "143");
    assert.ok(time < 10_000, `docker stop took ${time} ms`);
  });

  await check("after SIGTERM, no new connection is accepted", async () => {
    docker("start", appContainer);
    const app = publishedOrigin();
    await expectOk(`${app}/api/health/ready`, Date.now() + 30_000);

    // A request without its body keeps the server running after the signal.
    const open = request(`${app}/api/messages`, {
      method: "POST",
      agent: false,
      headers: {
        "Content-Type": "application/json",
        "Content-Length": "2",
        // The server says when it has the request.
        Expect: "100-continue",
      },
    });
    let answered = false;
    const response = once(open, "response").then(([message]) => {
      answered = true;
      return message as IncomingMessage;
    });
    // Awaited below, unless a check fails first.
    response.catch(() => {});
    await once(open, "continue", { signal: AbortSignal.timeout(10_000) });

    assert.equal(connectInside(), "accepted");
    docker("kill", "--signal", "SIGTERM", appContainer);
    assert.equal(connectInside("refused"), "ECONNREFUSED");
    assert.equal(inspectApp("{{.State.Running}}"), "true");
    assert.equal(answered, false);

    // The open request is still served, and then the app ends.
    open.end("{}");
    const message = await response;
    assert.equal(message.statusCode, 400);
    message.resume();
    assert.equal(docker("wait", appContainer), "143");
  });

  await check("the command deletes only conversations older than 90 days", () => {
    applyMigrations();
    psql(
      `insert into conversations (visitor_id, created_at)
       values (gen_random_uuid(), now() - interval '91 days'),
              (gen_random_uuid(), now() - interval '89 days')`,
    );

    // The second run finds nothing, and says so too.
    for (const deleted of [1, 0]) {
      const result = deleteOldConversations(databaseUrl);
      assert.equal(result.status, 0, result.stderr);
      const { msg, deletedConversations } = JSON.parse(result.stdout);
      assert.deepEqual(
        { msg, deletedConversations },
        { msg: "Old conversations deleted", deletedConversations: deleted },
      );
    }

    assert.equal(
      psql(
        "select count(*), bool_and(created_at > now() - interval '90 days') from conversations",
      ),
      "1|t",
    );
  });

  await check("the command fails without printing the connection string", () => {
    const result = deleteOldConversations(unreachable);

    assert.equal(result.status, 1);
    assert.equal(
      `${result.stdout}${result.stderr}`,
      "Unexpected error: name=Error code=ECONNREFUSED",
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
    [
      "rm",
      "--force",
      "--volumes",
      appContainer,
      commandContainer,
      databaseContainer,
    ],
    ["network", "rm", network],
  ]) {
    spawnSync("docker", args, { stdio: "ignore" });
  }
}
