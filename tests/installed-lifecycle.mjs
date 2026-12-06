// Standalone acceptance check for two locally prepared source-archive installs.
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { createServer, get } from "node:http";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";

const args = process.argv.slice(2);
assert(
  args.length === 2 && args.every(isAbsolute),
  "Pass absolute old and new app paths",
);
const [oldApp, newApp] = args.map((path) => realpathSync(path));
assert.notEqual(oldApp, newApp);
for (const app of [oldApp, newApp]) {
  assert(
    !existsSync(join(app, ".git")),
    "Use unpacked archives, not checkouts",
  );
  assert(!existsSync(join(app, ".cache/native/owner-receiver.node")));
  for (const path of [
    "LICENSE",
    "NOTICE",
    "dist/third-party-notices/packages.json",
    "node_modules/@node-rs/argon2",
  ])
    assert(existsSync(join(app, path)), `Prepare installed ${path}`);
}
const index = (app) => readFileSync(join(app, "dist/index.html"), "utf8");
assert.notEqual(index(oldApp), index(newApp), "Use distinct browser builds");

const loopback = "127.0.0.1";
const chrome = "/usr/bin/google-chrome";
const home = mkdtempSync(join(tmpdir(), "console-installed-"));
const state = join(home, "state");
const backup = join(home, "backup");
const recovery = join(home, "recovery");
const incompatible = join(home, "incompatible");
const credential = randomBytes(24).toString("base64url");
const password = randomBytes(24).toString("base64url");
const env = {
  PATH: process.env.PATH ?? "/usr/bin:/bin",
  HOME: home,
  TMPDIR: home,
  XDG_CONFIG_HOME: join(home, "config"),
  XDG_CACHE_HOME: join(home, "cache"),
  CONSOLE_BIND_HOST: loopback,
};
let origin, processExit, child, browser, exposed;
let mode = "ok";
const calls = [];
const adminReceivedCookie = [];
const snapshotPath = "GET /observer/v1/snapshot";
const replayPath = "POST /observer/v1/replay";
const version = () => (mode === "unsupported" ? 2 : 1);
const upstream = createServer((req, reply) => {
  if (req.method === "GET" && req.url === "/admin") {
    adminReceivedCookie.push(Boolean(req.headers.cookie));
    return reply
      .writeHead(200, { "content-type": "text/html" })
      .end(
        '<title>Synthetic Router administration</title><link rel="icon" href="data:,">',
      );
  }
  const call = `${req.method} ${req.url}`;
  calls.push(call);
  req.resume();
  if (![snapshotPath, replayPath].includes(call))
    return reply.writeHead(404).end();
  if (mode === "denied" || req.headers.authorization !== `Bearer ${credential}`)
    return reply.writeHead(401).end();
  if (mode === "redirect")
    return reply
      .writeHead(302, { location: "/not-an-observer-operation" })
      .end();
  const cursor = {
    schema_version: 1,
    epoch: "a".repeat(32),
    sequence: 1,
    provenance: "b".repeat(64),
  };
  const data =
    call === snapshotPath
      ? {
          snapshot: {
            schema_version: 1,
            mode: "execution_gateway",
            resources: [],
            sources: [],
            discoveries: [],
          },
        }
      : {
          events: [],
          resync: null,
          resync_reason: null,
          provenance_current: true,
        };
  reply.writeHead(200, { "content-type": "application/json" });
  reply.end(JSON.stringify({ schema_version: version(), cursor, ...data }));
});

async function listen(server) {
  const listening = once(server, "listening");
  server.listen(0, loopback);
  await listening;
  return `http://${loopback}:${server.address().port}`;
}

function cli(app, directory, args, { input, fail } = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: app,
    env: { ...env, CONSOLE_STATE_DIR: directory },
    input,
    encoding: "utf8",
    timeout: 10000,
  });
  if (result.error) throw result.error;
  assert.ok(
    !`${result.stdout}${result.stderr}`.includes(credential),
    "CLI exposed observer key",
  );
  if (fail) {
    assert.equal(result.status, 1);
    assert.match(result.stderr, fail);
  } else assert.equal(result.status, 0, result.stderr);
}

async function start(app, directory, fail, overrides = {}) {
  exposed = false;
  child = spawn(process.execPath, ["server/main.ts"], {
    cwd: app,
    env: {
      ...env,
      CONSOLE_STATE_DIR: directory,
      CONSOLE_ORIGIN: origin,
      ...overrides,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  processExit = once(child, "close");
  let log = "";
  const collect = (chunk) => {
    log += chunk;
    if (log.includes(credential) || log.includes(password)) {
      exposed = true;
      child.kill("SIGKILL");
    }
  };
  child.stderr.on("data", collect);
  const running = new Promise((resolve) =>
    child.stdout.on("data", (chunk) => {
      collect(chunk);
      if (log.includes("Creatidy Console listening at ")) resolve();
    }),
  );
  const closed = processExit.then(([code]) => {
    assert.ok(
      !log.includes(credential) && !log.includes(password),
      "Server exposed a fixture secret",
    );
    if (!fail) throw new Error("Console exited before readiness");
    assert.equal(code, 1);
    assert.match(log, fail);
  });
  const timer = AbortSignal.timeout(10000);
  const timedOut = new Promise((_, reject) =>
    timer.addEventListener("abort", () => reject(timer.reason), { once: true }),
  );
  await Promise.race([running, closed, timedOut]);
  if (fail) assert.notEqual(child.exitCode, null, "Expected startup to fail");
}

async function stop(signal = "SIGTERM") {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill(signal);
    const timer = setTimeout(() => child.kill("SIGKILL"), 3000);
    try {
      await processExit;
    } finally {
      clearTimeout(timer);
    }
  }
  child = undefined;
  assert.ok(!exposed, "Server exposed a fixture secret");
}

async function request(
  path,
  status,
  { cookie, body, method, originHeader = origin, headers = {} } = {},
) {
  const response = await fetch(`${origin}${path}`, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: {
      ...(cookie && { cookie }),
      ...(method === "POST" && originHeader && { origin: originHeader }),
      ...(body && { "content-type": "application/json" }),
      ...headers,
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert.equal(response.status, status, path);
  if (path.startsWith("/api/"))
    assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok(
    !text.includes(credential) && !text.includes(password),
    "Console exposed a fixture secret",
  );
  return { text, cookie: response.headers.get("set-cookie") };
}

async function assertWrongHostDenied() {
  await new Promise((resolve, reject) => {
    get(
      `${origin}/api/session`,
      { headers: { host: "wrong.invalid" }, signal: AbortSignal.timeout(5000) },
      (reply) => {
        reply.resume();
        if (reply.statusCode === 403) resolve();
        else
          reject(
            new Error(`Unexpected Host accepted with HTTP ${reply.statusCode}`),
          );
      },
    ).once("error", reject);
  });
}

const readRouter = async (cookie) =>
  JSON.parse((await request("/api/router", 200, { cookie })).text);
const refresh = async (cookie) =>
  JSON.parse(
    (await request("/api/router/refresh", 200, { cookie, method: "POST" }))
      .text,
  );
function copyState(from, to) {
  assert(!existsSync(to));
  execFileSync("cp", ["-a", "--", from, to], { env, timeout: 10000 });
  assertPrivateCopy(from, to);
}
function assertPrivateCopy(from, to) {
  const source = lstatSync(from);
  const copy = lstatSync(to);
  assert.equal(copy.uid, process.getuid());
  assert.equal(copy.mode & 0o077, 0);
  assert.equal(copy.mode, source.mode);
  if (source.isDirectory()) {
    const entries = readdirSync(from).sort();
    assert.deepEqual(readdirSync(to).sort(), entries);
    for (const entry of entries)
      assertPrivateCopy(join(from, entry), join(to, entry));
  } else {
    assert(source.isFile() && copy.isFile(), "Expected a regular state file");
    assert.ok(
      readFileSync(from).equals(readFileSync(to)),
      "State copy differs",
    );
  }
}
function archiveDigest(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
function restoreArchive(path, directory, expectedDigest) {
  assert.equal(
    archiveDigest(path),
    expectedDigest,
    "Backup integrity mismatch",
  );
  assert(!existsSync(directory));
  mkdirSync(directory, { mode: 0o700 });
  execFileSync("tar", ["-xf", path, "-C", directory], { env, timeout: 10000 });
  execFileSync("tar", ["-df", path, "-C", directory], { env, timeout: 10000 });
  assertPrivateCopy(backup, directory);
}
async function login() {
  const { cookie } = await request("/api/login", 200, {
    method: "POST",
    body: { password },
  });
  assert.match(cookie ?? "", /; HttpOnly(?:;|$)/i);
  assert.match(cookie, /; SameSite=Strict(?:;|$)/i);
  return cookie.split(";", 1)[0];
}
function schema(directory, writable = false) {
  const db = new DatabaseSync(join(directory, "console.sqlite"), {
    readOnly: !writable,
  });
  try {
    if (writable) db.exec("PRAGMA user_version = 999"); // Disposable negative fixture only.
    return db.prepare("PRAGMA user_version").get().user_version;
  } finally {
    db.close();
  }
}

async function setupInBrowser(page, directory, checkSingleUse = false) {
  const path = join(directory, "bootstrap-token");
  const token = readFileSync(path, "utf8").trim();
  page.setDefaultTimeout(5000);
  await page.goto(origin);
  if (checkSingleUse) {
    await request("/api/bootstrap", 400, {
      method: "POST",
      body: { token: "invalid-setup-authority", password },
    });
  }
  await page.getByLabel("Setup authority").fill(token);
  await page.getByLabel("Owner password", { exact: true }).fill(password);
  await page.getByLabel("Confirm owner password").fill(password);
  await page.getByRole("button", { name: "Create owner" }).click();
  await page.getByRole("heading", { name: "Sign in" }).waitFor();
  if (checkSingleUse) {
    assert(!existsSync(path));
    await request("/api/bootstrap", 400, {
      method: "POST",
      body: { token, password },
    });
  }
  await page.getByLabel("Owner password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("heading", { name: "Your console" }).waitFor();
  return (await page.context().cookies(origin))
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
}

try {
  const routerOrigin = await listen(upstream);
  const port = createServer();
  origin = (await listen(port)).replace(loopback, "localhost");
  await new Promise((resolve) => port.close(resolve));
  browser = await chromium.launch({
    executablePath: chrome,
    chromiumSandbox: true,
    env,
    timeout: 10000,
  });
  const freshState = join(home, "fresh-candidate");
  assert(!existsSync(freshState));
  cli(newApp, freshState, ["server/bootstrap.ts", "issue"]);
  await start(newApp, freshState);
  assert.equal((await request("/", 200)).text, index(newApp));
  const freshPage = await browser.newPage();
  const freshCookie = await setupInBrowser(freshPage, freshState, true);
  assert.equal((await readRouter(freshCookie)).status, "unconfigured");
  assert.equal(calls.length, 0);
  await freshPage.close();
  await stop();

  cli(oldApp, state, ["server/bootstrap.ts", "issue"]);
  await start(oldApp, state);
  assert.equal((await request("/", 200)).text, index(oldApp));
  await assertWrongHostDenied();
  await request("/api/router", 401);
  await request("/api/login", 403, {
    method: "POST",
    headers: { origin: "http://wrong.invalid" },
    body: { password },
  });
  const page = await browser.newPage();
  const oldCookie = await setupInBrowser(page, state);
  assert.equal((await readRouter(oldCookie)).status, "unconfigured");
  cli(
    oldApp,
    state,
    ["server/router-cli.ts", "set", "http://wrong.invalid:1234"],
    { input: credential, fail: /loopback/i },
  );
  cli(oldApp, state, ["server/router-cli.ts", "set", routerOrigin], {
    input: `${credential}\n`,
  });
  assert.equal((await readRouter(oldCookie)).status, "configured");
  assert.equal(calls.length, 0);
  assert.equal((await refresh(oldCookie)).status, "connected");
  assert.deepEqual(calls, [snapshotPath]);
  assert.deepEqual(
    await page.evaluate(() => [localStorage.length, sessionStorage.length]),
    [0, 0],
  );
  const chromeVersion = browser.version();
  await stop();

  const oldVersion = schema(state);
  assert.equal(statSync(state).mode & 0o777, 0o700);
  for (const path of ["console.sqlite", "clock-guard", "router.json"])
    assert.equal(statSync(join(state, path)).mode & 0o777, 0o600);
  copyState(state, backup);
  const backupArchive = join(home, "state.tar");
  execFileSync("tar", ["-cf", backupArchive, "-C", backup, "."], {
    env,
    timeout: 10000,
  });
  chmodSync(backupArchive, 0o600);
  const recordedDigest = archiveDigest(backupArchive);

  copyState(backup, incompatible);
  schema(incompatible, true);
  const incompatibleDb = readFileSync(join(incompatible, "console.sqlite"));
  await start(newApp, incompatible, /Unsupported state version/);
  assert.ok(
    readFileSync(join(incompatible, "console.sqlite")).equals(incompatibleDb),
  );
  await stop();

  const invalidLaunch = join(home, "invalid-launch");
  await start(newApp, invalidLaunch, /HTTP binding must be loopback/, {
    // A non-loopback value that cannot expose a real listener even on regression.
    CONSOLE_BIND_HOST: "non-loopback.invalid",
  });
  await stop();
  await start(newApp, invalidLaunch, /HTTPS requires a configured TLS/, {
    CONSOLE_ORIGIN: origin.replace("http:", "https:"),
  });
  await stop();
  assert(!existsSync(invalidLaunch), "Invalid launch opened private state");

  await start(newApp, state);
  assert.equal((await request("/", 200)).text, index(newApp));
  await assertWrongHostDenied();
  assert.equal(
    JSON.parse((await request("/api/session", 200, { cookie: oldCookie })).text)
      .kernelSnapshotStatus,
    "unavailable",
  );
  const newCookie = await login();
  assert.equal((await readRouter(newCookie)).status, "configured");
  for (const originHeader of [null, "http://wrong.invalid"]) {
    await request("/api/router/refresh", 403, {
      method: "POST",
      cookie: newCookie,
      originHeader,
    });
  }
  await page.reload();
  await page.getByRole("heading", { name: "Your console" }).waitFor();
  await page
    .getByText(
      "Configured, but not yet observed. Refresh to request a snapshot.",
    )
    .waitFor();
  assert.equal(calls.length, 1);
  await page.getByRole("button", { name: "Refresh Router" }).click();
  await page.getByText("Inspect Router observations").waitFor();
  assert.equal((await readRouter(newCookie)).status, "connected");
  // Open Router directly in the same browser context, without the optional link.
  assert.ok(
    (await page.context().cookies(origin)).some(
      ({ name }) => name === "console",
    ),
  );
  assert.equal((await page.goto(`${routerOrigin}/admin`))?.status(), 200);
  assert.deepEqual(
    adminReceivedCookie,
    [false],
    "Router admin received a browser cookie",
  );
  await browser.close();
  browser = undefined;
  for (const negative of ["unsupported", "denied", "redirect"]) {
    mode = negative;
    const result = await refresh(newCookie);
    assert.equal(
      result.status,
      negative === "redirect" ? "unsupported" : negative,
    );
    assert.equal(result.facts, null);
  }
  assert.deepEqual(calls, [
    snapshotPath,
    snapshotPath,
    replayPath,
    snapshotPath,
    snapshotPath,
  ]);
  await stop();
  assert.equal(
    schema(state),
    oldVersion,
    "This revision pair should not migrate state",
  );
  // Start again from the recorded tuple in a new process with no inherited
  // Console settings; the browser origin and Router settings must survive.
  mode = "ok";
  await start(newApp, state);
  assert.equal(new URL(origin).hostname, "localhost");
  assert.equal((await request("/", 200)).text, index(newApp));
  assert.equal((await readRouter(newCookie)).status, "configured");
  assert.equal(calls.length, 5);
  await stop();
  // Attempt a second cutover from the same pre-update state, independent of
  // the successful update. Failure to observe Router means it is not accepted.
  const rejectedState = join(home, "rejected-cutover");
  copyState(backup, rejectedState);
  await start(newApp, rejectedState);
  const rejectedCookie = await login();
  assert.equal((await readRouter(rejectedCookie)).status, "configured");
  assert.equal(calls.length, 5);
  mode = "denied";
  const failedObservation = await refresh(rejectedCookie);
  assert.equal(failedObservation.status, "denied");
  assert.equal(failedObservation.facts, null);
  assert.deepEqual(calls.slice(5), [snapshotPath]);
  await stop();
  const rejectedDb = readFileSync(join(rejectedState, "console.sqlite"));
  const rejectedRouter = readFileSync(join(rejectedState, "router.json"));
  assert.ok(!rejectedDb.equals(readFileSync(join(backup, "console.sqlite"))));

  const damagedArchive = join(home, "damaged.tar");
  execFileSync("cp", ["-a", "--", backupArchive, damagedArchive], {
    env,
    timeout: 10000,
  });
  execFileSync("tar", ["--delete", "-f", damagedArchive, "./router.json"], {
    env,
    timeout: 10000,
  });
  assert.throws(
    () => restoreArchive(damagedArchive, recovery, recordedDigest),
    /Backup integrity mismatch/,
  );
  assert(
    !existsSync(recovery),
    "Incomplete backup reached the recovery destination",
  );
  restoreArchive(backupArchive, recovery, recordedDigest);
  cli(oldApp, recovery, ["server/bootstrap.ts", "revoke-sessions"]);
  await start(oldApp, recovery);
  assert.equal((await request("/", 200)).text, index(oldApp));
  for (const cookie of [oldCookie, newCookie, rejectedCookie])
    await request("/api/router", 401, { cookie });
  const recoveredCookie = await login();
  assert.equal((await readRouter(recoveredCookie)).status, "configured");
  assert.equal(calls.length, 6);
  mode = "ok";
  assert.equal((await refresh(recoveredCookie)).status, "connected");
  assert.equal(calls.at(-1), snapshotPath);
  assert.equal(calls.length, 7);
  await stop();

  // Exercise the documented stopped-server recovery commands for this copy.
  cli(oldApp, recovery, ["server/router-cli.ts", "clear"]);
  assert(!existsSync(join(recovery, "router.json")));
  cli(oldApp, recovery, ["server/router-cli.ts", "set", routerOrigin], {
    input: `${credential}\n`,
  });
  assert(existsSync(join(recovery, "router.json")));
  assert.ok(
    readFileSync(join(rejectedState, "router.json")).equals(rejectedRouter),
  );
  assert.ok(
    readFileSync(join(rejectedState, "console.sqlite")).equals(rejectedDb),
  );
  await start(oldApp, recovery);
  assert.equal((await readRouter(recoveredCookie)).status, "configured");
  assert.equal(calls.length, 7);
  assert.equal((await refresh(recoveredCookie)).status, "connected");
  assert.deepEqual(calls.slice(7), [snapshotPath]);
  console.log(
    `Installed Router-only lifecycle passed: ${process.platform}/${process.arch} ${process.version}; Chrome ${chromeVersion}; SQLite schema ${oldVersion}.`,
  );
} finally {
  try {
    await Promise.all([
      stop(),
      browser?.close(),
      new Promise((resolve) => upstream.close(resolve)),
    ]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
