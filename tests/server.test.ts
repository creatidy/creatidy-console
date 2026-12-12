import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request as httpRequest } from "node:http";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { DatabaseSync, StatementSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../server/app.ts";
import { openState } from "../server/state.ts";
import {
  clearRouterConfig,
  writeRouterConfig,
} from "../server/router-config.ts";
import { credentialsPath } from "../server/project-execution.ts";
import { prepareLocalOwnerCommand } from "../server/kernel-owner-v1.ts";
import type { Session } from "fastify";

const directories: string[] = [];
const origin = "http://127.0.0.1:4173";
const headers = {
  host: "127.0.0.1:4173",
  origin,
  "content-type": "application/json",
};
const token = "synthetic-setup-authority";
const password = "synthetic-owner-password";

async function fixture(
  clock = () => Date.now(),
  kernelOwner?: import("../server/app.ts").AppOptions["kernelOwner"],
  beforeListen?: (app: Awaited<ReturnType<typeof createApp>>) => void,
) {
  const dir = mkdtempSync(join(tmpdir(), "console-test-"));
  directories.push(dir);
  const assets = join(dir, "assets");
  mkdirSync(assets);
  writeFileSync(
    join(assets, "index.html"),
    "<!doctype html><title>fixture</title>",
  );
  const state = openState(dir, clock);
  state.db
    .prepare("INSERT INTO settings (name, value) VALUES ('bootstrap', ?)")
    .run(
      JSON.stringify({
        digest: createHash("sha256").update(token).digest("hex"),
        expires: clock() + 60_000,
      }),
    );
  state.db.close();
  const app = await createApp({
    stateDirectory: dir,
    staticDirectory: assets,
    origin,
    now: clock,
    ...(kernelOwner
      ? {
          kernelOwner: {
            ...kernelOwner,
            get approvalSupported() {
              return (
                kernelOwner.approvalSupported ?? !!kernelOwner.readApprovalScope
              );
            },
          },
        }
      : {}),
  });
  beforeListen?.(app);
  if (kernelOwner?.readSnapshot)
    await app.listen({ host: "127.0.0.1", port: 0 });
  return { app, dir, assets };
}

afterEach(() => {
  for (const dir of directories.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("authenticated application", () => {
  it("distinguishes actual Kilo writer overlap from a stalled Git check or a revoked session", async () => {
    const { app, dir } = await fixture();
    const workspace = mkdtempSync(join(tmpdir(), "console-project-checkout-"));
    directories.push(workspace);
    const env = {
      PATH: "/usr/bin:/bin",
      HOME: dir,
      TMPDIR: dir,
      CONSOLE_STATE_DIR: dir,
    };
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: workspace, env });
    git("init", "-q");
    git(
      "remote",
      "add",
      "origin",
      "https://forgejo.creatidy.com/example/project.git",
    );
    writeRouterConfig(
      dir,
      "http://127.0.0.1:9321",
      "synthetic-inventory-observer",
    );
    const stub = join(dir, "kilo-stub");
    writeFileSync(
      stub,
      '#!/bin/sh\nif test "$1" = --version; then printf "7.8.40\\n"; fi\n',
      { mode: 0o700 },
    );
    const command = join(dir, "launcher-fixture.mjs");
    writeFileSync(
      command,
      `import { projectKiloCommand, readCheckoutGit } from ${JSON.stringify(new URL("../server/project-kilo.ts", import.meta.url).href)};
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
if (process.env.TEST_BARRIER === 'stdin') {
  const iterate = process.stdin[Symbol.asyncIterator];
  process.stdin[Symbol.asyncIterator] = function () {
    process.send('waiting for credential input');
    return iterate.call(this);
  };
}
let reads = 0;
let holdWriter = process.env.TEST_BARRIER === 'writer';
const exec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  const result = exec.call(this, sql);
  if (sql === 'BEGIN IMMEDIATE' && holdWriter && reads === 2) {
    holdWriter = false;
    process.send('launcher holds SQLite writer');
    const wait = new Int32Array(new SharedArrayBuffer(4));
    const deadline = Date.now() + 3000;
    while (!existsSync(process.env.TEST_RELEASE)) {
      if (Date.now() >= deadline) throw new Error('test writer barrier expired');
      Atomics.wait(wait, 0, 0, 10);
    }
  }
  return result;
};
try {
  await projectKiloCommand(() => [${JSON.stringify(stub)}], async (cwd, args) => {
    if (args[0] === 'remote' && ++reads === 2 && process.env.TEST_BARRIER === 'git') {
      const release = new Promise((resolve) => process.once('message', resolve));
      process.send('waiting for final Git read');
      await release;
    }
    return readCheckoutGit(cwd, args);
  });
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { process.disconnect(); }
`,
    );
    let child: ReturnType<typeof spawn> | undefined;
    try {
      await app.listen({ host: "127.0.0.1", port: 0 });
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/bootstrap",
            headers,
            payload: { token, password },
          })
        ).statusCode,
      ).toBe(200);
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      expect(login.statusCode).toBe(200);
      const auth = {
        ...headers,
        cookie: String(login.headers["set-cookie"]).split(";")[0]!,
      };
      const url = "/api/project-profile";
      const save = (revision: string, model = "synthetic-model") =>
        app.inject({
          method: "POST",
          url,
          headers: auth,
          payload: { revision, repository: "example/project", model },
        });
      const saved = await save("");
      expect(saved.statusCode).toBe(200);
      const { profile } = saved.json();
      for (const [operation, barrier] of [
        ["configure", "git"],
        ["launch", "git"],
        ["configure", "writer"],
        ["launch", "writer"],
      ] as const) {
        const releaseWriter = join(dir, `release-${operation}-${barrier}`);
        const running = spawn(
          process.execPath,
          [command, operation, workspace],
          {
            env: { ...env, TEST_BARRIER: barrier, TEST_RELEASE: releaseWriter },
            stdio: ["pipe", "ignore", "pipe", "ipc"],
            timeout: 6000,
          },
        );
        child = running;
        const closed = new Promise((done) => running.once("close", done));
        let failure = "";
        running.stderr!.on("data", (part) => {
          failure += part.toString();
        });
        running.stdin!.on("error", () => undefined);
        const stalled = new Promise((done) => {
          running.once("message", done);
          running.once("close", () => done(null));
        });
        running.stdin!.end(
          operation === "configure"
            ? "synthetic-inference-client\nsynthetic-execution-observer\n"
            : undefined,
        );
        expect(await stalled, failure).toBe(
          barrier === "git"
            ? "waiting for final Git read"
            : "launcher holds SQLite writer",
        );
        const checked = await app.inject({
          url: "/api/kernel/session-check",
          headers: auth,
        });
        expect(checked.headers["set-cookie"]).toBeUndefined();
        if (barrier === "writer") {
          expect(checked.statusCode).toBe(503);
          expect(checked.json()).toEqual({
            code: "session_check_busy",
            error: "Session check temporarily unavailable",
          });
          const anonymous = await app.inject({
            url: "/api/kernel/session-check",
            headers,
          });
          expect(anonymous.statusCode).toBe(401);
          const blockedSave = await save(
            profile.revision,
            "synthetic-other-model",
          );
          expect(blockedSave.statusCode).toBe(503);
          expect(blockedSave.json().code).toBe("project_save_busy");
          expect(blockedSave.headers["set-cookie"]).toBeUndefined();
          writeFileSync(releaseWriter, "ready", { mode: 0o600 });
        } else {
          expect(checked.statusCode).toBe(200);
          expect(checked.json()).toMatchObject({ authenticated: true });
          running.send("continue");
        }
        expect(await closed, failure).toBe(0);
        const after = await app.inject({
          url: "/api/kernel/session-check",
          headers: auth,
        });
        expect(after.statusCode).toBe(200);
        expect(after.json()).toMatchObject({ authenticated: true });
        expect(after.headers["set-cookie"]).toBeUndefined();
      }
      expect((await app.inject({ url, headers: auth })).json()).toEqual({
        profile,
      });
      const existingPair = readFileSync(credentialsPath(dir));
      for (const change of [
        "same-origin",
        "different-origin",
        "clear",
      ] as const) {
        const running = spawn(
          process.execPath,
          [command, "configure", workspace],
          {
            env: { ...env, TEST_BARRIER: "stdin" },
            stdio: ["pipe", "ignore", "pipe", "ipc"],
            timeout: 5000,
          },
        );
        child = running;
        const closed = new Promise((done) => running.once("close", done));
        let failure = "";
        running.stderr!.on("data", (part) => {
          failure += part.toString();
        });
        running.stdin!.on("error", () => undefined);
        const waiting = new Promise((done) => {
          running.once("message", done);
          running.once("close", () => done(null));
        });
        expect(await waiting, failure).toBe("waiting for credential input");
        const writer = new DatabaseSync(join(dir, "console.sqlite"));
        try {
          writer.exec("BEGIN IMMEDIATE");
          if (change === "clear") clearRouterConfig(dir);
          else
            writeRouterConfig(
              dir,
              change === "same-origin"
                ? "http://127.0.0.1:9321"
                : "http://127.0.0.1:9322",
              "synthetic-inventory-observer",
            );
          writer.exec("ROLLBACK");
        } finally {
          writer.close();
        }
        running.stdin!.end(
          "synthetic-next-inference\nsynthetic-next-observer\n",
        );
        expect(await closed, failure).toBe(1);
        expect(failure).toContain("Router connection changed.");
        expect(readFileSync(credentialsPath(dir)).equals(existingPair)).toBe(
          true,
        );
      }
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/logout",
            headers: auth,
            payload: {},
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (await app.inject({ url: "/api/kernel/session-check", headers: auth }))
          .statusCode,
      ).toBe(401);
    } finally {
      child?.kill();
      await app.close();
    }
  }, 10000);

  it("keeps one local, session-protected project profile across restart", async () => {
    const { app, dir, assets } = await fixture();
    let active = app;
    const url = "/api/project-profile";
    const proposed = {
      revision: "",
      repository: "example/synthetic-project",
      model: "sr-pin:synthetic/compact+v1",
    };
    try {
      expect((await app.inject({ url, headers })).statusCode).toBe(403);
      await app.listen({ host: "127.0.0.1", port: 0 });
      expect((await app.inject({ url, headers })).statusCode).toBe(401);
      expect(
        (await app.inject({ method: "POST", url, headers, payload: proposed }))
          .statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/bootstrap",
            headers,
            payload: { token, password },
          })
        ).statusCode,
      ).toBe(200);
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      expect(login.statusCode).toBe(200);
      const auth = {
        ...headers,
        cookie: String(login.headers["set-cookie"]).split(";")[0]!,
      };
      const read = () => active.inject({ url, headers: auth });
      const observe = (
        requestHeaders: typeof auth | typeof headers,
        payload?: object,
      ) =>
        active.inject({
          method: "POST",
          url: "/api/project-execution",
          headers: payload
            ? requestHeaders
            : Object.fromEntries(
                Object.entries(requestHeaders).filter(
                  ([key]) => key !== "content-type",
                ),
              ),
          ...(payload ? { payload } : {}),
        });
      expect((await observe(headers)).statusCode).toBe(401);
      expect(
        (await observe({ ...auth, origin: "https://example.invalid" }))
          .statusCode,
      ).toBe(403);
      expect(
        (await observe(auth, { request_id: "chatcmpl-" + "a".repeat(32) }))
          .statusCode,
      ).toBe(400);
      expect((await observe(auth)).json()).toEqual({ status: "no_profile" });
      const save = (payload: object, requestHeaders = auth) =>
        active.inject({
          method: "POST",
          url,
          headers: requestHeaders,
          payload,
        });
      expect((await read()).json()).toEqual({ profile: null });
      expect(
        (await save(proposed, { ...auth, origin: "https://example.invalid" }))
          .statusCode,
      ).toBe(403);
      for (const payload of [
        { ...proposed, credential: "synthetic-not-an-identifier" },
        { ...proposed, repository: "https://example.invalid/example/project" },
        { ...proposed, repository: "example/.." },
        { ...proposed, model: "https://example.invalid/model" },
        { ...proposed, model: "" },
      ])
        expect((await save(payload)).statusCode).toBe(400);
      const first = await save(proposed);
      expect(first.statusCode).toBe(200);
      const { profile } = first.json();
      expect(profile).toEqual({
        ...proposed,
        revision: expect.stringMatching(/^[0-9a-f]{32}$/),
      });
      expect((await save(proposed)).statusCode).toBe(409);
      for (const contention of ["begin", "commit"]) {
        const blocker = new DatabaseSync(join(dir, "console.sqlite"));
        const exec = DatabaseSync.prototype.exec;
        let begins = 0;
        const barrier = vi
          .spyOn(DatabaseSync.prototype, "exec")
          .mockImplementation(function (this: DatabaseSync, sql) {
            // Session lookup and renewal each take a lock before the profile transaction.
            if (sql === "BEGIN IMMEDIATE" && ++begins === 3) {
              if (contention === "begin") exec.call(blocker, "BEGIN IMMEDIATE");
              else {
                exec.call(blocker, "BEGIN");
                blocker.prepare("SELECT value FROM settings").get();
              }
            }
            return exec.call(this, sql);
          });
        try {
          const blocked = await save({
            ...profile,
            model: "synthetic-blocked",
          });
          expect(begins).toBe(3);
          if (contention === "begin") {
            expect(blocked.statusCode).toBe(503);
            expect(blocked.json().code).toBe("project_save_busy");
          } else {
            expect(blocked.statusCode).toBe(500);
            expect(blocked.json().code).toBeUndefined();
          }
        } finally {
          barrier.mockRestore();
          blocker.close();
        }
        expect((await read()).json()).toEqual({ profile });
      }
      const edited = await save({
        ...profile,
        model: "exact-replacement:latest",
      });
      expect(edited.statusCode).toBe(200);
      expect(edited.json().profile.revision).not.toBe(profile.revision);
      expect((await save(profile)).statusCode).toBe(409);
      await app.close();
      active = await createApp({
        stateDirectory: dir,
        staticDirectory: assets,
        origin,
      });
      await active.listen({ host: "127.0.0.1", port: 0 });
      const reopened = await read();
      expect(reopened.statusCode).toBe(200);
      expect(reopened.headers["cache-control"]).toBe("no-store");
      expect(reopened.headers["set-cookie"]).toBeUndefined();
      expect(reopened.json()).toEqual(edited.json());
      expect(
        (
          await active.inject({
            method: "POST",
            url: "/api/logout",
            headers: auth,
            payload: {},
          })
        ).statusCode,
      ).toBe(200);
      expect((await read()).statusCode).toBe(401);
      expect((await save(edited.json().profile)).statusCode).toBe(401);
    } finally {
      await active.close();
    }
  });

  it("does not interleave snapshot reads with approval revalidation or dispatch", async () => {
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const readApprovalScope = vi.fn(async () => ({
      digest: "b".repeat(64),
      proposalDigest: "a".repeat(64),
      text: "synthetic scope",
    }));
    const readSnapshot = vi.fn(async () => ({
      scope: "program",
      epoch: "a".repeat(32),
      sequence: "0",
      revision: null,
      startPage: 0,
      nextPage: null,
      status: "absent",
      history: "initial" as const,
      counts: {},
      workUnits: [],
      attempts: [],
      decisions: [],
      correlations: [],
      commandCoverage: { sampled: 0, total: 0, complete: true },
    }));
    const sendCommand = vi.fn(async () => ({ kind: "unknown" as const }));
    const { app } = await fixture(() => Date.now(), {
      scope: "program",
      readProposal: async () => ({
        digest: "a".repeat(64),
        text: "synthetic proposal",
      }),
      readApprovalScope,
      readRevision: async () => ({ revision: "-1", status: "absent" }),
      readSnapshot,
      canSend: () => true,
      sendCommand,
      close: () => {},
    });
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const auth = {
        ...headers,
        cookie: String(login.headers["set-cookie"]).split(";")[0]!,
      };
      const post = (url: string, payload: object) =>
        app.inject({ method: "POST", url, headers: auth, payload });
      const reviewed = await post("/api/kernel/owner-review", {
        expires_at: "3000000000",
      });
      expect(reviewed.statusCode).toBe(200);
      readApprovalScope.mockImplementationOnce(async () => {
        started();
        await blocked;
        return {
          digest: "b".repeat(64),
          proposalDigest: "a".repeat(64),
          text: "synthetic scope",
        };
      });
      const confirmation = post("/api/kernel/owner", {
        action: "approve",
        review: reviewed.json().review,
      }).then((result) => result);
      await entered;
      expect((await post("/api/kernel/snapshot", {})).json()).toEqual({
        status: "busy",
      });
      expect(readSnapshot).not.toHaveBeenCalled();
      expect(sendCommand).not.toHaveBeenCalled();
      release();
      expect((await confirmation).json()).toEqual({ kind: "unknown" });
      expect(sendCommand).toHaveBeenCalledOnce();
      expect((await post("/api/kernel/snapshot", {})).json().status).toBe(
        "observed",
      );
    } finally {
      release();
      await app.close();
    }
  });

  it("exposes a complete login response to an ordinary HTTP client", async () => {
    const { app } = await fixture();
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      await app.listen({ host: "127.0.0.1", port: 0 });
      const address = app.server.address();
      if (!address || typeof address === "string")
        throw new Error("No local test port");
      const result = await new Promise<{
        status: number | undefined;
        body: string;
        cookies: string[] | undefined;
      }>((resolve, reject) => {
        const request = httpRequest(
          {
            hostname: "127.0.0.1",
            port: address.port,
            path: "/api/login",
            method: "POST",
            headers,
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.once("end", () =>
              resolve({
                status: response.statusCode,
                body: Buffer.concat(chunks).toString("utf8"),
                cookies: response.headers["set-cookie"],
              }),
            );
            response.once("error", reject);
          },
        );
        request.setTimeout(5000, () =>
          request.destroy(new Error("HTTP timeout")),
        );
        request.once("error", reject);
        request.end(JSON.stringify({ password }));
      });
      expect(result.status).toBe(200);
      expect(JSON.parse(result.body)).toEqual({ ok: true });
      const cookie = result.cookies?.[0]?.split(";")[0];
      expect(cookie).toBeTruthy();
      const session = await app.inject({
        method: "GET",
        url: "/api/session",
        headers: { ...headers, cookie: cookie! },
      });
      expect(session.json().authenticated).toBe(true);
    } finally {
      await app.close();
    }
  });
  it("does not close the producer capability when a browser request aborts", async () => {
    let release!: () => void;
    let started!: () => void;
    let finished!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const completed = new Promise<void>((resolve) => {
      finished = resolve;
    });
    const close = vi.fn();
    const readSnapshot = vi.fn(
      () =>
        new Promise<{
          scope: string;
          epoch: string;
          sequence: string;
          revision: null;
          startPage: number;
          nextPage: number | null;
          status: string;
          history: "initial";
          counts: Record<string, never>;
          workUnits: never[];
          attempts: never[];
          decisions: never[];
          correlations: never[];
          commandCoverage: {
            sampled: number;
            total: number;
            complete: boolean;
          };
        }>((resolve) => {
          release = () => {
            resolve({
              scope: "synthetic",
              epoch: "a".repeat(32),
              sequence: "0",
              revision: null,
              startPage: 0,
              nextPage: null,
              status: "absent",
              history: "initial",
              counts: {},
              workUnits: [],
              attempts: [],
              decisions: [],
              correlations: [],
              commandCoverage: { sampled: 0, total: 0, complete: true },
            });
            finished();
          };
          started();
        }),
    );
    let arrivals = 0;
    let full!: () => void;
    let socketClosed!: () => void;
    let replacementArrived!: () => void;
    const filled = new Promise<void>((resolve) => {
      full = resolve;
    });
    const closed = new Promise<void>((resolve) => {
      socketClosed = resolve;
    });
    const replaced = new Promise<void>((resolve) => {
      replacementArrived = resolve;
    });
    const { app } = await fixture(
      Date.now,
      {
        scope: "synthetic",
        readProposal: async () => ({
          digest: "a".repeat(64),
          text: "synthetic",
        }),
        readSnapshot,
        close,
      },
      (backend) => {
        backend.addHook("preHandler", async (request, reply) => {
          if (request.url !== "/api/kernel/snapshot") return;
          if (++arrivals === 1) reply.raw.once("close", socketClosed);
          if (arrivals === 16) setImmediate(full);
          if (arrivals === 18) setImmediate(replacementArrived);
        });
      },
    );
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const address = app.server.address();
      if (!address || typeof address === "string")
        throw new Error("No local test port");
      let client!: ReturnType<typeof httpRequest>;
      const pending = new Promise<Error>((resolve) => {
        client = httpRequest(
          {
            hostname: "127.0.0.1",
            port: address.port,
            path: "/api/kernel/snapshot",
            method: "POST",
            headers: { ...headers, cookie },
          },
          (response) => {
            response.resume();
            resolve(new Error(`Unexpected HTTP status ${response.statusCode}`));
          },
        );
        client.once("error", resolve);
        client.end("{}");
      });
      const early = await Promise.race([waiting.then(() => null), pending]);
      if (early) throw early;
      const read = () =>
        app
          .inject({
            method: "POST",
            url: "/api/kernel/snapshot",
            headers: { ...headers, cookie },
            payload: {},
          })
          .then((response) => response.json().status);
      const survivors = Array.from({ length: 15 }, read);
      await filled;
      const excess = read();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const reply = await Promise.race([
        excess,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve("queued"), 250);
        }),
      ]);
      clearTimeout(timer);
      expect.soft(reply).toBe("busy");
      client.destroy();
      await closed;
      const result = await pending;
      expect(result).toBeInstanceOf(Error);
      expect(close).not.toHaveBeenCalled();
      const replacement = read();
      await replaced;
      release();
      await completed;
      expect(await Promise.all([...survivors, replacement])).toEqual(
        Array(16).fill("observed"),
      );
      expect(await excess).toBe("busy");
      expect(readSnapshot).toHaveBeenCalledOnce();
      expect(close).not.toHaveBeenCalled();
    } finally {
      release?.();
      await app.close();
    }
  });
  it("protects offline MI publication inspection and retained-file comparison", async () => {
    const { app } = await fixture();
    await app.listen({ host: "127.0.0.1", port: 0 });
    const payload = {
      applicability: {
        scope: "synthetic",
        channel: null,
        configuration: null,
        source_ids: [],
      },
      observations: [],
      statements: [],
      notices: [],
      uncertain_campaigns: [],
    };
    const frame = {
      format_version: 1,
      payload_schema: "mi.public-evidence-working/2",
      produced_at: "2026-01-01T00:00:00Z",
      scope: "synthetic",
      members: [],
      sources: [],
      payload: JSON.stringify(payload),
    };
    const artifact = JSON.stringify(frame);
    const expected = {
      format_version: 1,
      payload_schema: frame.payload_schema,
      sha256: createHash("sha256").update(artifact).digest("hex"),
    };
    const snapshot = {
      schema: "mi.operator-working/1",
      product: "model-intelligence",
      instance: "synthetic",
      evaluated_at: "2026-01-01T00:00:00Z",
      capabilities: {
        reads: ["status", "inspect", "export"],
        commands: [],
        replay: false,
      },
      publication: {
        state: "available",
        reference: expected,
        artifact,
        diagnostics: [],
      },
      health: {
        state: "missing",
        sha256: null,
        data: null,
        correlation: "unavailable",
      },
      facts: {
        latest: [],
        future: [],
        stale: [],
        unknown_freshness: [],
        notices: [],
        uncertain_campaigns: [],
        conflicts: [],
        projection: { offers: [], models: [], surfaces: [], conflicts: [] },
      },
      history: {
        scope: "retained-publication-cuts-only",
        replay: false,
        checkpoint: null,
        relation: "initial",
        evidence_added: [],
        projection_changed: null,
      },
    };
    const text = JSON.stringify(snapshot);
    try {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/mi/inspect-publication",
            headers,
            payload: { text, expected },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/mi/inspect-publication",
            headers: { ...headers, origin: "https://attacker.example" },
            payload: { text, expected },
          })
        ).statusCode,
      ).toBe(403);
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const auth = { ...headers, cookie };
      const result = await app.inject({
        method: "POST",
        url: "/api/mi/inspect-publication",
        headers: auth,
        payload: { text, expected, previous: { text, expected } },
      });
      expect(result.json().status).toBe("checked");
      expect(result.json().comparison).toBe("duplicate");
      expect(result.json().history).toBe("unavailable");
      expect(result.headers["cache-control"]).toContain("no-store");
      const mismatch = await app.inject({
        method: "POST",
        url: "/api/mi/inspect-publication",
        headers: auth,
        payload: { text, expected: { ...expected, sha256: "0".repeat(64) } },
      });
      expect(mismatch.json()).toEqual({ status: "rejected" });
      const changed = JSON.stringify({ ...snapshot, instance: "different" });
      const resync = await app.inject({
        method: "POST",
        url: "/api/mi/inspect-publication",
        headers: auth,
        payload: { text: changed, expected, previous: { text, expected } },
      });
      expect(resync.json()).toEqual({ status: "resync-required" });
      await app.inject({
        method: "POST",
        url: "/api/logout",
        headers: auth,
        payload: {},
      });
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/mi/inspect-publication",
            headers: auth,
            payload: { text, expected },
          })
        ).statusCode,
      ).toBe(401);
    } finally {
      await app.close();
    }
  });
  it("requires a session and same origin for offline MI inspection", async () => {
    const { app } = await fixture();
    await app.listen({ host: "127.0.0.1", port: 0 });
    const empty = {
      schema: "mi.operator-working/1",
      product: "model-intelligence",
      instance: "synthetic-instance",
      evaluated_at: "2026-11-13T00:00:00Z",
      capabilities: {
        reads: ["status", "inspect", "export"],
        commands: [],
        replay: false,
      },
      publication: {
        state: "empty",
        reference: null,
        artifact: null,
        diagnostics: [],
      },
      health: {
        state: "missing",
        sha256: null,
        data: null,
        correlation: "unavailable",
      },
      facts: {
        latest: [],
        future: [],
        stale: [],
        unknown_freshness: [],
        notices: [],
        uncertain_campaigns: [],
        conflicts: [],
        projection: { offers: [], models: [], surfaces: [], conflicts: [] },
      },
      history: {
        scope: "retained-publication-cuts-only",
        replay: false,
        checkpoint: null,
        relation: "unavailable",
        evidence_added: [],
        projection_changed: null,
      },
    };
    const text = JSON.stringify(empty);
    try {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/mi/inspect-empty",
            headers,
            payload: { text },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/mi/inspect-empty",
            headers: { ...headers, origin: "https://attacker.example" },
            payload: { text },
          })
        ).statusCode,
      ).toBe(403);
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const auth = { ...headers, cookie };
      const result = await app.inject({
        method: "POST",
        url: "/api/mi/inspect-empty",
        headers: auth,
        payload: { text },
      });
      expect(result.json()).toEqual({
        status: "empty",
        instance: "synthetic-instance",
        evaluatedAt: "2026-11-13T00:00:00Z",
        health: "missing",
      });
      expect(result.headers["cache-control"]).toContain("no-store");
      for (const [state, status] of [
        ["invalid", "producer-invalid"],
        ["unsupported", "producer-unsupported"],
      ] as const) {
        const reported = await app.inject({
          method: "POST",
          url: "/api/mi/inspect-empty",
          headers: auth,
          payload: {
            text: JSON.stringify({
              ...empty,
              publication: {
                state,
                reference: null,
                artifact: null,
                diagnostics: ["retained-publication-invalid-or-unreadable"],
              },
            }),
          },
        });
        expect(reported.json()).toEqual({ status });
      }
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/mi/inspect-empty",
            headers: auth,
            payload: { text, extra: true },
          })
        ).statusCode,
      ).toBe(400);
      await app.inject({
        method: "POST",
        url: "/api/logout",
        headers: auth,
        payload: {},
      });
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/mi/inspect-empty",
            headers: auth,
            payload: { text },
          })
        ).statusCode,
      ).toBe(401);
    } finally {
      await app.close();
    }
  });
  it("isolates queued scope reads by session and does not queue a selected snapshot", async () => {
    let release!: () => void;
    let started!: () => void;
    let arrivals = 0;
    let arrived!: () => void;
    const waiting = new Promise<void>((resolve) => {
      started = resolve;
    });
    const bothArrived = new Promise<void>((resolve) => {
      arrived = resolve;
    });
    const readSnapshot = vi.fn(async (selection?: { page: number }) => ({
      scope: "program",
      epoch: "a".repeat(32),
      sequence: "0",
      revision: null,
      startPage: selection?.page ?? 0,
      nextPage: null,
      status: "absent",
      history: "initial" as const,
      counts: {},
      workUnits: [],
      attempts: [],
      decisions: [],
      correlations: [],
      commandCoverage: { sampled: 0, total: 0, complete: true },
    }));
    const readApprovalScope = vi.fn(async () => ({
      digest: "b".repeat(64),
      proposalDigest: "a".repeat(64),
      text: "synthetic scope",
    }));
    const url = "/api/kernel/approval-scope";
    const { app } = await fixture(
      () => Date.now(),
      {
        scope: "program",
        readProposal: () =>
          new Promise((resolve) => {
            release = () =>
              resolve({ digest: "a".repeat(64), text: "synthetic" });
            started();
          }),
        readSnapshot,
        readApprovalScope,
        close: () => {},
      },
      (app) => {
        app.addHook("preHandler", async (request) => {
          if (request.url === url && ++arrivals === 3) setImmediate(arrived);
        });
      },
    );
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const firstLogin = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const secondLogin = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const first = {
        ...headers,
        cookie: String(firstLogin.headers["set-cookie"]).split(";")[0]!,
      };
      const second = {
        ...headers,
        cookie: String(secondLogin.headers["set-cookie"]).split(";")[0]!,
      };
      const proposal = app.inject({
        method: "GET",
        url: "/api/kernel/owner",
        headers: first,
      });
      await waiting;
      const selection = { page: 10, epoch: "a".repeat(32), sequence: "0" };
      const readPage = () =>
        app.inject({
          method: "POST",
          url: "/api/kernel/snapshot",
          headers: second,
          payload: selection,
        });
      const contended = readPage();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve("queued"), 250);
      });
      const result = await Promise.race([
        contended.then((response) => response.json().status as string),
        deadline,
      ]);
      clearTimeout(timer);
      expect.soft(result).toBe("busy");
      const read = (requestHeaders: typeof first) =>
        app.inject({ method: "GET", url, headers: requestHeaders });
      const revoked = read(first);
      const active = read(second);
      const duplicate = read(second);
      await bothArrived;
      expect(readSnapshot).not.toHaveBeenCalled();
      expect(readApprovalScope).not.toHaveBeenCalled();
      await app.inject({
        method: "POST",
        url: "/api/logout",
        headers: first,
        payload: {},
      });
      release();
      await contended;
      expect((await proposal).statusCode).toBe(401);
      expect((await revoked).statusCode).toBe(401);
      const scope = (await active).json();
      expect(scope.status).toBe("connected");
      expect((await duplicate).json()).toEqual(scope);
      expect(readApprovalScope).toHaveBeenCalledOnce();
      expect((await readPage()).json()).toMatchObject({
        status: "observed",
        snapshot: { startPage: 10 },
      });
      expect(readSnapshot).toHaveBeenCalledExactlyOnceWith(selection);
    } finally {
      await app.close();
    }
  });
  it.each(["connected", "revoked"])(
    "rejects a contended initial snapshot and authenticates a retry when %s",
    async (mode) => {
      let release!: () => void;
      let started!: () => void;
      let snapshotArrived!: () => void;
      const waiting = new Promise<void>((resolve) => {
        started = resolve;
      });
      const arrived = new Promise<void>((resolve) => {
        snapshotArrived = resolve;
      });
      const readSnapshot = vi.fn(async () => ({
        scope: "program",
        epoch: "a".repeat(32),
        sequence: "0",
        revision: null,
        startPage: 0,
        nextPage: null,
        status: "absent",
        history: "initial" as const,
        counts: {},
        workUnits: [],
        attempts: [],
        decisions: [],
        correlations: [],
        commandCoverage: { sampled: 0, total: 0, complete: true },
      }));
      const { app } = await fixture(
        () => Date.now(),
        {
          scope: "program",
          readProposal: () =>
            new Promise((resolve) => {
              release = () =>
                resolve({ digest: "a".repeat(64), text: "synthetic" });
              started();
            }),
          readSnapshot,
          close: () => {},
        },
        (app) => {
          app.addHook("onRequest", async (request) => {
            if (request.url === "/api/kernel/snapshot") snapshotArrived();
          });
        },
      );
      try {
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token, password },
        });
        const login = await app.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        });
        const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
        const auth = { ...headers, cookie };
        const proposal = app.inject({
          method: "GET",
          url: "/api/kernel/owner",
          headers: auth,
        });
        await waiting;
        const read = () =>
          app.inject({
            method: "POST",
            url: "/api/kernel/snapshot",
            headers: auth,
            payload: {},
          });
        const snapshot = read();
        await arrived;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const deadline = new Promise<string>((resolve) => {
          timer = setTimeout(() => resolve("queued"), 250);
        });
        const result = await Promise.race([
          snapshot.then((response) => response.json().status as string),
          deadline,
        ]);
        clearTimeout(timer);
        expect.soft(result).toBe("busy");
        expect(readSnapshot).not.toHaveBeenCalled();
        if (mode === "revoked") {
          await app.inject({
            method: "POST",
            url: "/api/logout",
            headers: auth,
            payload: {},
          });
        }
        release();
        await snapshot;
        if (mode === "connected") {
          expect((await proposal).json().status).toBe("connected");
          expect((await read()).json().status).toBe("observed");
          expect(readSnapshot).toHaveBeenCalledOnce();
        } else {
          expect((await proposal).statusCode).toBe(401);
          expect((await read()).statusCode).toBe(401);
          expect(readSnapshot).not.toHaveBeenCalled();
        }
      } finally {
        await app.close();
      }
    },
  );
  it.each([
    ["snapshot", "abandoned"],
    ["approval-scope", "abandoned"],
    ["approval-scope", "expired"],
    ["approval-scope", "live coalesced waiter"],
  ] as const)(
    "admits no deferred %s without a live waiter (%s)",
    async (operation, mode) => {
      let release!: () => void;
      let entered!: () => void;
      let arrived!: () => void;
      let closed!: () => void;
      const proposalEntered = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const snapshotArrived = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      const snapshotClosed = new Promise<void>((resolve) => {
        closed = resolve;
      });
      const readSnapshot = vi.fn(async () => {
        throw new Error("Unexpected descriptor read");
      });
      const readApprovalScope = vi.fn(async () => ({
        digest: "b".repeat(64),
        proposalDigest: "a".repeat(64),
        text: "synthetic scope",
      }));
      const path = `/api/kernel/${operation}`;
      let arrivals = 0;
      let secondArrived!: () => void;
      const secondArrival = new Promise<void>((resolve) => {
        secondArrived = resolve;
      });
      let elapsed = 0;
      const monotonic = vi
        .spyOn(performance, "now")
        .mockImplementation(() => elapsed);
      const { app } = await fixture(
        Date.now,
        {
          scope: "synthetic",
          readProposal: () =>
            new Promise((resolve) => {
              release = () =>
                resolve({ digest: "a".repeat(64), text: "synthetic" });
              entered();
            }),
          readSnapshot,
          readApprovalScope,
          approvalSupported: false,
          approvalScopeSupported: true,
          close: () => {},
        },
        (backend) => {
          backend.addHook("preHandler", async (request, reply) => {
            if (request.url !== path) return;
            if (++arrivals === 1) {
              reply.raw.once("close", closed);
              setImmediate(arrived);
            } else setImmediate(secondArrived);
          });
        },
      );
      try {
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token, password },
        });
        const login = await app.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        });
        const auth = {
          ...headers,
          cookie: String(login.headers["set-cookie"]).split(";")[0]!,
        };
        const proposal = app.inject({
          method: "GET",
          url: "/api/kernel/owner",
          headers: auth,
        });
        await proposalEntered;
        const address = app.server.address();
        if (!address || typeof address === "string")
          throw new Error("No local test port");
        const post = operation === "snapshot";
        const client = httpRequest({
          hostname: "127.0.0.1",
          port: address.port,
          path,
          method: post ? "POST" : "GET",
          headers: post ? auth : { host: auth.host, cookie: auth.cookie },
        });
        const status = new Promise<number>((resolve) => {
          client.on("error", () => resolve(0));
          client.on("response", (response) => {
            response.resume();
            resolve(response.statusCode ?? 0);
          });
        });
        client.end(post ? "{}" : undefined);
        await snapshotArrived;
        const survivor =
          mode === "live coalesced waiter"
            ? app.inject({ method: "GET", url: path, headers: auth })
            : null;
        if (survivor) await secondArrival;
        if (mode === "expired") elapsed += 4001;
        else {
          client.destroy();
          await snapshotClosed;
        }
        release();
        expect((await proposal).json().status).toBe("connected");
        expect([mode === "expired" ? 503 : 0, post ? 200 : -1]).toContain(
          await status,
        );
        if (survivor) expect((await survivor).json().status).toBe("connected");
        expect(readSnapshot).not.toHaveBeenCalled();
        expect(readApprovalScope).toHaveBeenCalledTimes(survivor ? 1 : 0);
      } finally {
        monotonic.mockRestore();
        release?.();
        await app.close();
      }
    },
  );
  it.each(["closed", "revoked"])(
    "protects held snapshots and distinguishes busy, closure and logout (%s)",
    async (mode) => {
      let release!: (value: {
        scope: string;
        epoch: string;
        sequence: string;
        revision: string | null;
        startPage: number;
        nextPage: number | null;
        status: string;
        history: "initial" | "continuous" | "gap" | "unknown";
        counts: Record<string, { sampled: number; total: number }>;
        workUnits: ((string | null)[] | null)[];
        attempts: ((string | null)[] | null)[];
        decisions: import("../server/kernel-owner-transport.ts").KernelDecision[];
        correlations: import("../server/kernel-owner-transport.ts").KernelCorrelation[];
        commandCoverage: { sampled: number; total: number; complete: boolean };
      }) => void;
      let started!: () => void;
      const waiting = new Promise<void>((resolve) => {
        started = resolve;
      });
      const readSnapshot = vi.fn(
        () =>
          new Promise<Parameters<typeof release>[0]>((resolve) => {
            release = resolve;
            started();
          }),
      );
      let snapshotAvailable = true;
      const readProposal = vi.fn(async () => ({
        digest: "a".repeat(64),
        text: "synthetic",
      }));
      const { app } = await fixture(() => Date.now(), {
        scope: "program",
        readProposal,
        readSnapshot,
        snapshotAvailable: () => snapshotAvailable,
        close: () => {},
      });
      try {
        expect(
          (
            await app.inject({
              method: "POST",
              url: "/api/kernel/snapshot",
              headers,
              payload: {},
            })
          ).statusCode,
        ).toBe(401);
        expect(
          (
            await app.inject({
              method: "POST",
              url: "/api/kernel/snapshot",
              headers: { ...headers, origin: "https://attacker.example" },
              payload: {},
            })
          ).statusCode,
        ).toBe(403);
        expect(readSnapshot).not.toHaveBeenCalled();
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token, password },
        });
        const login = await app.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        });
        const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
        const auth = { ...headers, cookie };
        for (const payload of [
          { page: -1, epoch: "a".repeat(32), sequence: "1" },
          { page: 1, epoch: "a".repeat(32), sequence: "01" },
          { page: 1, epoch: "a".repeat(32), sequence: "1", extra: true },
        ]) {
          expect(
            (
              await app.inject({
                method: "POST",
                url: "/api/kernel/snapshot",
                headers: auth,
                payload,
              })
            ).statusCode,
          ).toBe(400);
        }
        expect(readSnapshot).not.toHaveBeenCalled();
        const pending = app.inject({
          method: "POST",
          url: "/api/kernel/snapshot",
          headers: auth,
          payload: {},
        });
        await waiting;
        const second = await app.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        });
        const secondAuth = {
          ...headers,
          cookie: String(second.headers["set-cookie"]).split(";")[0]!,
        };
        const loadProposal = () =>
          app.inject({
            method: "GET",
            url: "/api/kernel/owner",
            headers: secondAuth,
          });
        const firstProposal = loadProposal();
        let deadline: ReturnType<typeof setTimeout> | undefined;
        const busy = await Promise.race([
          firstProposal.then((response) => response.statusCode),
          new Promise<number>((resolve) => {
            deadline = setTimeout(() => resolve(0), 250);
          }),
        ]);
        clearTimeout(deadline);
        expect.soft(busy).toBe(503);
        expect(readProposal).not.toHaveBeenCalled();
        const check = () =>
          app.inject({
            method: "GET",
            url: "/api/kernel/session-check",
            headers: secondAuth,
          });
        expect((await check()).json()).toEqual({
          authenticated: true,
          snapshotStatus: "ready",
        });
        snapshotAvailable = false;
        const closed = await check();
        expect(closed.json()).toEqual({
          authenticated: true,
          snapshotStatus: "disconnected",
        });
        expect(closed.headers["set-cookie"]).toBeUndefined();
        expect(readSnapshot).toHaveBeenCalledOnce();
        expect
          .soft(
            (
              await app.inject({
                method: "POST",
                url: "/api/kernel/snapshot",
                headers: secondAuth,
                payload: {},
              })
            ).json().status,
          )
          .toBe("disconnected");
        if (mode === "revoked")
          await app.inject({
            method: "POST",
            url: "/api/logout",
            headers: auth,
            payload: {},
          });
        release({
          scope: "synthetic-private-scope",
          epoch: "a".repeat(32),
          sequence: "0",
          revision: null,
          startPage: 0,
          nextPage: null,
          status: "absent",
          history: "initial",
          counts: {},
          workUnits: [],
          attempts: [],
          decisions: [],
          correlations: [],
          commandCoverage: { sampled: 0, total: 0, complete: true },
        });
        const result = await pending;
        await firstProposal;
        if (mode === "revoked") expect(result.statusCode).toBe(401);
        else expect(result.json()).toEqual({ status: "disconnected" });
        expect(result.body).not.toContain("synthetic-private-scope");
        expect((await loadProposal()).json().status).toBe("connected");
      } finally {
        await app.close();
      }
    },
  );
  it.each([
    "before confirmation",
    "during revalidation",
    "after initiation",
  ] as const)("distinguishes disconnect %s", async (phase) => {
    let confirming = false;
    const sent = phase === "after initiation";
    const sendCommand = vi.fn(async () => {
      throw new Error("Disconnected during send");
    });
    const { app, dir } = await fixture(Date.now, {
      scope: "program",
      get approvalSupported() {
        return !(confirming && phase === "before confirmation");
      },
      readProposal: async () => ({
        text: "proposal",
        digest: "a".repeat(64),
      }),
      readApprovalScope: async () => {
        if (confirming && phase === "during revalidation")
          throw new Error("Disconnected during scope read");
        return {
          text: "scope",
          digest: "b".repeat(64),
          proposalDigest: "a".repeat(64),
        };
      },
      readRevision: async () => ({ revision: "-1", status: "absent" }),
      canSend: () => true,
      sendCommand,
      close: () => {},
    });
    try {
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/bootstrap",
            headers,
            payload: { token, password },
          })
        ).statusCode,
      ).toBe(200);
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const auth = {
        ...headers,
        cookie: String(login.headers["set-cookie"]).split(";")[0]!,
      };
      const review = await app.inject({
        method: "POST",
        url: "/api/kernel/owner-review",
        headers: auth,
        payload: { expires_at: String(Math.floor(Date.now() / 1000) + 120) },
      });
      expect(review.statusCode).toBe(200);
      confirming = true;
      const result = await app.inject({
        method: "POST",
        url: "/api/kernel/owner",
        headers: auth,
        payload: { action: "approve", review: review.json().review },
      });
      expect(result.statusCode).toBe(503);
      expect(result.json()).toMatchObject({
        kind: sent ? "unknown" : "not-sent",
      });
      expect(sendCommand).toHaveBeenCalledTimes(sent ? 1 : 0);
      const db = new DatabaseSync(join(dir, "console.sqlite"));
      try {
        expect(db.prepare("SELECT outcome FROM owner_commands").all()).toEqual(
          sent ? [{ outcome: "unknown" }] : [],
        );
      } finally {
        db.close();
      }
    } finally {
      await app.close();
    }
  });

  it.each([
    ["admission", "backward", 2, -1000],
    ["dispatch", "backward", 4, -1000],
    ["admission", "expiry then recovery", 2, 31 * 60_000],
    ["dispatch", "expiry then recovery", 4, 31 * 60_000],
    ["admission", "confirmation expiry", 2, 60_000],
    ["dispatch", "confirmation expiry", 4, 60_000],
  ] as const)(
    "refuses approval at final %s with %s",
    async (_phase, scenario, finalSample, jump) => {
      const confirmationOnly = scenario === "confirmation expiry";
      let time = Date.now();
      let samplesUntilJump = 0;
      let jumps = 0;
      const clock = () => {
        if (samplesUntilJump > 0 && --samplesUntilJump === 0) {
          jumps++;
          if (confirmationOnly) return (time += jump);
          return time + jump;
        }
        return time;
      };
      const sendCommand = vi.fn();
      const { app, dir, assets } = await fixture(clock, {
        scope: "program",
        readProposal: async () => ({
          digest: "a".repeat(64),
          text: "proposal",
        }),
        readApprovalScope: async () => ({
          digest: "b".repeat(64),
          proposalDigest: "a".repeat(64),
          text: "scope",
        }),
        readRevision: async () => ({ revision: "-1", status: "absent" }),
        canSend: () => {
          samplesUntilJump = finalSample;
          return true;
        },
        sendCommand,
        close: () => {},
      });
      let cookie: string;
      const check = (backend: typeof app) =>
        backend.inject({
          method: "GET",
          url: "/api/kernel/session-check",
          headers: { ...headers, cookie },
        });
      try {
        const bootstrap = await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token, password },
        });
        expect(bootstrap.statusCode).toBe(200);
        const login = await app.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        });
        expect(login.statusCode).toBe(200);
        cookie = String(login.headers["set-cookie"]).split(";")[0]!;
        expect((await check(app)).statusCode).toBe(200);
        // Seed outstanding synthetic setup authority alongside the session so
        // the same committed revocation must remove both, not just fence approval.
        const db = new DatabaseSync(join(dir, "console.sqlite"));
        try {
          db.prepare("INSERT INTO settings VALUES ('bootstrap', ?)").run(
            JSON.stringify({
              digest: createHash("sha256").update(token).digest("hex"),
              expires: time + 120_000,
            }),
          );
          const review = await app.inject({
            method: "POST",
            url: "/api/kernel/owner-review",
            headers: { ...headers, cookie },
            payload: { expires_at: String(Math.floor(time / 1000) + 120) },
          });
          expect(review.statusCode).toBe(200);
          const result = await app.inject({
            method: "POST",
            url: "/api/kernel/owner",
            headers: { ...headers, cookie },
            payload: { action: "approve", review: review.json().review },
          });
          expect(result.statusCode).toBe(503);
          expect(jumps).toBe(1);
          expect(sendCommand).not.toHaveBeenCalled();
          expect(
            db.prepare("SELECT command_id FROM owner_commands").all(),
          ).toEqual([]);
          time += 1000;
          expect((await check(app)).statusCode).toBe(
            confirmationOnly ? 200 : 401,
          );
          const setup = db
            .prepare("SELECT value FROM settings WHERE name = 'bootstrap'")
            .get();
          expect(setup !== undefined).toBe(confirmationOnly);
        } finally {
          db.close();
        }
      } finally {
        await app.close();
      }
      const restarted = await createApp({
        stateDirectory: dir,
        staticDirectory: assets,
        origin,
        now: clock,
      });
      try {
        expect((await check(restarted)).statusCode).toBe(
          confirmationOnly ? 200 : 401,
        );
        const db = new DatabaseSync(join(dir, "console.sqlite"));
        try {
          const setup = db
            .prepare("SELECT value FROM settings WHERE name = 'bootstrap'")
            .get();
          expect(setup !== undefined).toBe(confirmationOnly);
        } finally {
          db.close();
        }
      } finally {
        await restarted.close();
      }
    },
  );

  it("recovers only the paired exact original over the read-only route after restart", async () => {
    const time = Date.now();
    const pairing = { producer: "kernel", recipient: "console" };
    let sent: ReturnType<typeof prepareLocalOwnerCommand> | undefined;
    const { app, dir, assets } = await fixture(() => time, {
      scope: "program",
      pairing,
      historyVersion: 2,
      readProposal: async () => ({ digest: "a".repeat(64), text: "proposal" }),
      readApprovalScope: async () => ({
        digest: "b".repeat(64),
        proposalDigest: "a".repeat(64),
        owner: "actor",
        text: "scope",
      }),
      readRevision: async () => ({ revision: "-1", status: "absent" }),
      canSend: () => true,
      sendCommand: async (command) => {
        sent = command;
        return { kind: "unknown" };
      },
      close: () => {},
    });
    const bootstrap = await app.inject({
      method: "POST",
      url: "/api/bootstrap",
      headers,
      payload: { token, password },
    });
    expect(bootstrap.statusCode).toBe(200);
    const login = await app.inject({
      method: "POST",
      url: "/api/login",
      headers,
      payload: { password },
    });
    expect(login.statusCode).toBe(200);
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    const auth = { ...headers, cookie };
    try {
      const review = await app.inject({
        method: "POST",
        url: "/api/kernel/owner-review",
        headers: auth,
        payload: { expires_at: String(Math.floor(time / 1000) + 1) },
      });
      expect(review.statusCode).toBe(200);
      const submit = await app.inject({
        method: "POST",
        url: "/api/kernel/owner",
        headers: auth,
        payload: { action: "approve", review: review.json().review },
      });
      expect(submit.json()).toEqual({ kind: "unknown" });
      expect(sent?.binding).toMatchObject({
        ...pairing,
        historyVersion: 2,
        actorDigest: createHash("sha256").update('"actor"').digest("hex"),
      });
    } finally {
      await app.close();
    }
    const sendCommand = vi.fn();
    const readDisposition = vi.fn(
      async (command: ReturnType<typeof prepareLocalOwnerCommand>) => {
        expect(command.frame()).toEqual(sent!.frame());
        expect(command.binding).toEqual(sent!.binding);
        return { kind: "terminal-refusal", reason: "stale-revision" } as const;
      },
    );
    const replacement = (recipient: string) =>
      createApp({
        stateDirectory: dir,
        staticDirectory: assets,
        origin,
        now: () => time + 5000,
        kernelOwner: {
          scope: "program",
          pairing: { ...pairing, recipient },
          historyVersion: 2,
          proposalSupported: false,
          approvalSupported: false,
          readProposal: async () => {
            throw new Error("not supported");
          },
          canSend: () => true,
          canReadDisposition: () => true,
          readDisposition,
          sendCommand,
          close: () => {},
        },
      });
    const request = {
      method: "POST" as const,
      url: "/api/kernel/owner-replay",
      headers: auth,
      payload: { commandId: sent!.commandId },
    };
    const wrong = await replacement("wrong");
    try {
      expect((await wrong.inject(request)).statusCode).toBe(409);
      expect(readDisposition).not.toHaveBeenCalled();
    } finally {
      await wrong.close();
    }
    const recovered = await replacement(pairing.recipient);
    try {
      expect(
        (
          await recovered.inject({
            ...request,
            headers: { ...auth, origin: "https://other.test" },
          })
        ).statusCode,
      ).toBe(403);
      expect((await recovered.inject({ ...request, headers })).statusCode).toBe(
        401,
      );
      const journal = () =>
        recovered.inject({
          method: "GET",
          url: "/api/kernel/owner-journal",
          headers: auth,
        });
      expect((await journal()).json().commands[0]).toMatchObject({
        ...pairing,
        outcome: "unknown",
        canRecover: true,
        canReplay: false,
      });
      expect((await recovered.inject(request)).json()).toEqual({
        kind: "terminal-refusal",
        reason: "stale-revision",
      });
      expect((await journal()).json().commands[0]).toMatchObject({
        outcome: "refused",
        receipt: null,
        canRecover: false,
      });
      expect((await recovered.inject(request)).statusCode).toBe(409);
      expect(readDisposition).toHaveBeenCalledTimes(1);
      expect(sendCommand).not.toHaveBeenCalled();
    } finally {
      await recovered.close();
    }
  });
  it("retries a transient receipt persistence failure immediately without another command", async () => {
    const statements = new WeakSet<StatementSync>();
    let failures = 0;
    let attempts = 0;
    const prepare = DatabaseSync.prototype.prepare;
    const run = StatementSync.prototype.run;
    const prepareSpy = vi
      .spyOn(DatabaseSync.prototype, "prepare")
      .mockImplementation(function (this: DatabaseSync, sql: string) {
        const statement = prepare.call(this, sql);
        if (sql.startsWith("UPDATE owner_commands SET outcome = ?"))
          statements.add(statement);
        return statement;
      });
    const runSpy = vi
      .spyOn(StatementSync.prototype, "run")
      .mockImplementation(function (this: StatementSync, ...args) {
        if (statements.has(this)) {
          attempts++;
          if (failures++ === 0)
            throw new Error("synthetic transient write failure");
        }
        return run.apply(this, args);
      });
    const sendCommand = vi.fn(
      async (command: ReturnType<typeof prepareLocalOwnerCommand>) => ({
        kind: "historical-receipt-shape" as const,
        action: "approve" as const,
        status: "approved" as const,
        settlement: null,
        decision_id: String(command.request.decision_id),
        spec_digest: "c".repeat(64),
        expires_at: 2000000000n,
      }),
    );
    const { app, dir } = await fixture(() => Date.now(), {
      scope: "program",
      readProposal: async () => ({ digest: "a".repeat(64), text: "proposal" }),
      readApprovalScope: async () => ({
        digest: "b".repeat(64),
        proposalDigest: "a".repeat(64),
        text: "scope",
      }),
      readRevision: async () => ({ revision: "-1", status: "absent" }),
      canSend: () => true,
      sendCommand,
      close: () => {},
    });
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const auth = {
        ...headers,
        cookie: String(login.headers["set-cookie"]).split(";")[0]!,
      };
      const review = await app.inject({
        method: "POST",
        url: "/api/kernel/owner-review",
        headers: auth,
        payload: { expires_at: "2000000000" },
      });
      const submitted = await app.inject({
        method: "POST",
        url: "/api/kernel/owner",
        headers: auth,
        payload: { action: "approve", review: review.json().review },
      });
      expect(submitted.json().kind).toBe("historical-receipt-shape");
      expect(attempts).toBe(2);
      expect(sendCommand).toHaveBeenCalledTimes(1);
      const state = openState(dir);
      expect(
        state.db.prepare("SELECT outcome FROM owner_commands").get()?.outcome,
      ).toBe("historical");
      state.db.close();
    } finally {
      runSpy.mockRestore();
      prepareSpy.mockRestore();
      await app.close();
    }
  });
  it.each([
    "submission-receipt",
    "submission-unknown",
    "replay-receipt",
    "replay-unknown",
  ] as const)(
    "handles %s after dispatch transaction COMMIT fails",
    async (scenario) => {
      const replay = scenario.startsWith("replay");
      const unknown = scenario.endsWith("unknown");
      let original: ReturnType<typeof prepareLocalOwnerCommand> | undefined;
      let armed = false;
      let resolveResult!: (
        result: import("../server/kernel-owner-v1.ts").OwnerObservation,
      ) => void;
      const delayed = new Promise<
        import("../server/kernel-owner-v1.ts").OwnerObservation
      >((resolve) => {
        resolveResult = resolve;
      });
      const exec = DatabaseSync.prototype.exec;
      const spy = vi
        .spyOn(DatabaseSync.prototype, "exec")
        .mockImplementation(function (this: DatabaseSync, sql: string) {
          if (armed && sql === "COMMIT") {
            armed = false;
            throw new Error("synthetic commit failure");
          }
          return exec.call(this, sql);
        });
      const sendCommand = vi.fn(
        (command: ReturnType<typeof prepareLocalOwnerCommand>) => {
          original = command;
          if (replay) return Promise.resolve({ kind: "unknown" as const });
          armed = true;
          return delayed;
        },
      );
      const replayCommand = vi.fn(() => {
        armed = true;
        return delayed;
      });
      const { app } = await fixture(() => Date.now(), {
        scope: "program",
        readProposal: async () => ({
          digest: "a".repeat(64),
          text: "proposal",
        }),
        readApprovalScope: async () => ({
          digest: "b".repeat(64),
          proposalDigest: "a".repeat(64),
          text: "scope",
        }),
        readRevision: async () => ({ revision: "-1", status: "absent" }),
        canSend: () => true,
        sendCommand,
        canReplay: (command) => command === original,
        replayCommand,
        close: () => {},
      });
      try {
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token, password },
        });
        const login = await app.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        });
        const auth = {
          ...headers,
          cookie: String(login.headers["set-cookie"]).split(";")[0]!,
        };
        const review = await app.inject({
          method: "POST",
          url: "/api/kernel/owner-review",
          headers: auth,
          payload: { expires_at: "2000000000" },
        });
        const submit = await app.inject({
          method: "POST",
          url: "/api/kernel/owner",
          headers: auth,
          payload: { action: "approve", review: review.json().review },
        });
        if (replay) {
          expect(submit.json()).toEqual({ kind: "unknown" });
          expect(
            (
              await app.inject({
                method: "POST",
                url: "/api/kernel/owner-replay",
                headers: auth,
                payload: { commandId: original!.commandId },
              })
            ).statusCode,
          ).toBe(503);
        } else expect(submit.statusCode).toBe(503);
        resolveResult(
          unknown
            ? { kind: "unknown" }
            : {
                kind: "historical-receipt-shape",
                action: "approve",
                status: "approved",
                settlement: null,
                decision_id: String(original!.request.decision_id),
                spec_digest: "c".repeat(64),
                expires_at: 2000000000n,
              },
        );
        await delayed;
        const history = await app.inject({
          method: "GET",
          url: "/api/kernel/owner-journal",
          headers: auth,
        });
        expect(history.json().commands[0]).toMatchObject({
          outcome: unknown ? "unknown" : "historical",
          canReplay: unknown,
        });
        expect(sendCommand).toHaveBeenCalledTimes(1);
        expect(replayCommand).toHaveBeenCalledTimes(replay ? 1 : 0);
      } finally {
        spy.mockRestore();
        await app.close();
      }
    },
  );
  it("does not infer approval capability from available methods", async () => {
    const readApprovalScope = vi.fn(async () => ({
      digest: "b".repeat(64),
      proposalDigest: "a".repeat(64),
      text: "scope",
    }));
    const sendCommand = vi.fn(async () => ({ kind: "unknown" as const }));
    const { app } = await fixture(() => Date.now(), {
      scope: "program",
      approvalSupported: false,
      readProposal: async () => ({ digest: "a".repeat(64), text: "proposal" }),
      readApprovalScope,
      readRevision: async () => ({ revision: "-1", status: "absent" }),
      canSend: () => true,
      sendCommand,
      close: () => {},
    });
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const auth = {
        ...headers,
        cookie: String(login.headers["set-cookie"]).split(";")[0]!,
      };
      const owner = await app.inject({
        method: "GET",
        url: "/api/kernel/owner",
        headers: auth,
      });
      expect(owner.json().actions).toEqual([]);
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/kernel/approval-scope",
            headers: auth,
          })
        ).json(),
      ).toEqual({ status: "unavailable" });
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner-review",
            headers: auth,
            payload: { expires_at: "2000000000" },
          })
        ).statusCode,
      ).toBe(503);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner",
            headers: auth,
            payload: { action: "approve", review: "a".repeat(64) },
          })
        ).statusCode,
      ).toBe(503);
      expect(readApprovalScope).not.toHaveBeenCalled();
      expect(sendCommand).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
  it("rejects expired approval deadlines before review and before fresh submission", async () => {
    let time = 1_900_000_000_999;
    const sendCommand = vi.fn(async () => ({ kind: "unknown" as const }));
    const { app, dir } = await fixture(() => time, {
      scope: "program",
      readProposal: async () => ({ digest: "a".repeat(64), text: "proposal" }),
      readApprovalScope: async () => ({
        digest: "b".repeat(64),
        proposalDigest: "a".repeat(64),
        text: "scope",
      }),
      readRevision: async () => ({ revision: "-1", status: "absent" }),
      canSend: () => true,
      sendCommand,
      close: () => {},
    });
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const auth = {
        ...headers,
        cookie: String(login.headers["set-cookie"]).split(";")[0]!,
      };
      const review = (expires_at: string) =>
        app.inject({
          method: "POST",
          url: "/api/kernel/owner-review",
          headers: auth,
          payload: { expires_at },
        });
      expect((await review("1900000000")).statusCode).toBe(409);
      const valid = await review("1900000001");
      expect(valid.statusCode).toBe(200);
      time = 1_900_000_001_000;
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner",
            headers: auth,
            payload: { action: "approve", review: valid.json().review },
          })
        ).statusCode,
      ).toBe(409);
      expect(sendCommand).not.toHaveBeenCalled();
      const state = openState(dir, () => time);
      expect(state.db.prepare("SELECT * FROM owner_commands").all()).toEqual(
        [],
      );
      state.db.close();
    } finally {
      await app.close();
    }
  });
  it.each(["submission", "replay"] as const)(
    "retains a validated %s receipt across repeated local SQLite failures without resending",
    async (path) => {
      let original: ReturnType<typeof prepareLocalOwnerCommand> | undefined;
      const receipt = (
        command: ReturnType<typeof prepareLocalOwnerCommand>,
      ) => ({
        kind: "historical-receipt-shape" as const,
        action: "approve" as const,
        status: "approved" as const,
        settlement: null,
        decision_id: String(command.request.decision_id),
        spec_digest: "c".repeat(64),
        expires_at: 2000000000n,
      });
      const sendCommand = vi.fn(
        async (command: ReturnType<typeof prepareLocalOwnerCommand>) => {
          original = command;
          return path === "replay"
            ? { kind: "unknown" as const }
            : receipt(command);
        },
      );
      const replayCommand = vi.fn(
        async (command: ReturnType<typeof prepareLocalOwnerCommand>) =>
          receipt(command),
      );
      const { app, dir } = await fixture(() => Date.now(), {
        scope: "program",
        readProposal: async () => ({
          digest: "a".repeat(64),
          text: "proposal",
        }),
        readApprovalScope: async () => ({
          digest: "b".repeat(64),
          proposalDigest: "a".repeat(64),
          text: "scope",
        }),
        readRevision: async () => ({ revision: "-1", status: "absent" }),
        canSend: () => true,
        sendCommand,
        canReplay: (command) => command === original,
        replayCommand,
        close: () => {},
      });
      try {
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token, password },
        });
        const login = await app.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        });
        const auth = {
          ...headers,
          cookie: String(login.headers["set-cookie"]).split(";")[0]!,
        };
        const review = await app.inject({
          method: "POST",
          url: "/api/kernel/owner-review",
          headers: auth,
          payload: { expires_at: "2000000000" },
        });
        const state = openState(dir);
        const unrelated = prepareLocalOwnerCommand(
          "other",
          {
            action: "stop",
            expected_revision: 1,
            reason: "synthetic",
          },
          () => "11111111-1111-4111-8111-111111111111",
        );
        state.db
          .prepare(
            "INSERT INTO owner_commands (command_id, scope, input, outcome, created) VALUES (?, ?, ?, 'unknown', ?)",
          )
          .run(unrelated.commandId, unrelated.scope, unrelated.frame(), 1);
        const failWrites = () =>
          state.db.exec(
            "CREATE TRIGGER fail_receipt BEFORE UPDATE ON owner_commands BEGIN SELECT RAISE(FAIL, 'synthetic'); END",
          );
        if (path === "submission") failWrites();
        const submit = await app.inject({
          method: "POST",
          url: "/api/kernel/owner",
          headers: auth,
          payload: { action: "approve", review: review.json().review },
        });
        if (path === "replay") {
          expect(submit.json()).toEqual({ kind: "unknown" });
          failWrites();
          const replay = await app.inject({
            method: "POST",
            url: "/api/kernel/owner-replay",
            headers: auth,
            payload: { commandId: original!.commandId },
          });
          expect(replay.statusCode).toBe(503);
        } else expect(submit.statusCode).toBe(503);
        for (let i = 0; i < 2; i++) {
          const pending = await app.inject({
            method: "GET",
            url: "/api/kernel/owner-journal",
            headers: auth,
          });
          expect(pending.statusCode).toBe(200);
          expect(pending.json().commands[0]).toMatchObject({
            outcome: "unknown",
            receiptPending: true,
            canReplay: false,
          });
          expect(pending.json().commands[1]).toMatchObject({
            commandId: unrelated.commandId,
            scope: "other",
            outcome: "unknown",
          });
        }
        expect(
          state.db
            .prepare(
              "SELECT outcome FROM owner_commands WHERE scope = 'program'",
            )
            .get()?.outcome,
        ).toBe("unknown");
        state.db.exec("DROP TRIGGER fail_receipt");
        const history = await app.inject({
          method: "GET",
          url: "/api/kernel/owner-journal",
          headers: auth,
        });
        expect(history.json().commands[0]).toMatchObject({
          outcome: "historical",
          canReplay: false,
          receipt: { decisionId: String(original!.request.decision_id) },
        });
        expect(sendCommand).toHaveBeenCalledTimes(1);
        expect(replayCommand).toHaveBeenCalledTimes(path === "replay" ? 1 : 0);
        expect(
          state.db
            .prepare(
              "SELECT outcome FROM owner_commands WHERE scope = 'program'",
            )
            .get()?.outcome,
        ).toBe("historical");
        state.db.close();
      } finally {
        await app.close();
      }
    },
  );
  it("exposes retained scopes without a channel or proposal and never restores replay on restart", async () => {
    const channel = {
      scope: "scope-a",
      readProposal: async () => {
        throw new Error("disconnected");
      },
      close: () => {},
    };
    const { app, dir, assets } = await fixture(() => Date.now(), channel);
    let restarted: Awaited<ReturnType<typeof createApp>> | undefined;
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const auth = {
        ...headers,
        cookie: String(login.headers["set-cookie"]).split(";")[0]!,
      };
      const state = openState(dir);
      const ids = [
        "11111111-1111-4111-8111-111111111111",
        "22222222-2222-4222-8222-222222222222",
      ];
      for (const [index, scope] of ["scope-a", "scope-b"].entries()) {
        const command = prepareLocalOwnerCommand(
          scope,
          {
            action: "approve",
            expected_revision: index ? 9007199254740993n : -1,
            decision_id: index ? "<img src=x>" : "d".repeat(64),
            expires_at: 9223372036854775807n,
            proposal_digest: "a".repeat(64),
            scope_digest: "b".repeat(64),
          },
          () => ids[index]!,
        );
        state.db
          .prepare(
            "INSERT INTO owner_commands (command_id, scope, input, outcome, receipt, created) VALUES (?, ?, ?, ?, ?, ?)",
          )
          .run(
            command.commandId,
            scope,
            command.frame(),
            index ? "historical" : "unknown",
            index
              ? JSON.stringify({
                  kind: "historical-receipt-shape",
                  action: "approve",
                  status: "approved",
                  settlement: null,
                  decision_id: "<img src=x>",
                  spec_digest: "c".repeat(64),
                  expires_at: "9007199254740993",
                  secret: "must-not-leak",
                })
              : null,
            index,
          );
      }
      state.db.close();
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/kernel/owner",
            headers: auth,
          })
        ).json().status,
      ).toBe("disconnected");
      const disconnected = await app.inject({
        method: "GET",
        url: "/api/kernel/owner-journal",
        headers: auth,
      });
      expect(disconnected.headers["cache-control"]).toBe("no-store");
      expect(disconnected.json().commands).toEqual([
        expect.objectContaining({
          scope: "scope-b",
          outcome: "historical",
          approval: {
            revision: "9007199254740993",
            proposalDigest: "a".repeat(64),
            scopeDigest: "b".repeat(64),
            decisionId: "<img src=x>",
            requestedExpiry: "9223372036854775807",
          },
          receipt: {
            kind: "historical-receipt-shape",
            action: "approve",
            status: "approved",
            settlement: null,
            decisionId: "<img src=x>",
            specDigest: "c".repeat(64),
            effectiveExpiry: "9007199254740993",
          },
          canReplay: false,
        }),
        expect.objectContaining({
          scope: "scope-a",
          outcome: "unknown",
          approval: {
            revision: "-1",
            proposalDigest: "a".repeat(64),
            scopeDigest: "b".repeat(64),
            decisionId: "d".repeat(64),
            requestedExpiry: "9223372036854775807",
          },
          receipt: null,
          canReplay: false,
        }),
      ]);
      expect(disconnected.body).not.toContain("must-not-leak");
      await app.close();
      restarted = await createApp({
        stateDirectory: dir,
        staticDirectory: assets,
        origin,
      });
      expect(
        (
          await restarted.inject({
            method: "GET",
            url: "/api/kernel/owner-journal",
            headers,
          })
        ).statusCode,
      ).toBe(401);
      const history = await restarted.inject({
        method: "GET",
        url: "/api/kernel/owner-journal",
        headers: auth,
      });
      expect(history.headers["cache-control"]).toBe("no-store");
      expect(history.json().commands).toEqual(disconnected.json().commands);
      expect(
        (
          await restarted.inject({
            method: "POST",
            url: "/api/kernel/owner-replay",
            headers: auth,
            payload: { commandId: ids[0] },
          })
        ).statusCode,
      ).toBe(409);
    } finally {
      if (restarted) await restarted.close();
      else await app.close();
    }
  });
  it("does not journal or dispatch when the owner channel is busy before admission", async () => {
    const sendCommand = vi.fn(async () => ({ kind: "unknown" as const }));
    const { app, dir } = await fixture(() => Date.now(), {
      scope: "program",
      readProposal: async () => ({ digest: "a".repeat(64), text: "proposal" }),
      readApprovalScope: async () => ({
        digest: "b".repeat(64),
        proposalDigest: "a".repeat(64),
        text: "scope",
      }),
      readRevision: async () => ({ revision: "-1", status: "absent" }),
      canSend: () => false,
      sendCommand,
      close: () => {},
    });
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const auth = { ...headers, cookie };
      const review = await app.inject({
        method: "POST",
        url: "/api/kernel/owner-review",
        headers: auth,
        payload: { expires_at: "2000000000" },
      });
      expect(review.statusCode).toBe(200);
      const result = await app.inject({
        method: "POST",
        url: "/api/kernel/owner",
        headers: auth,
        payload: { action: "approve", review: review.json().review },
      });
      expect(result.statusCode).toBe(503);
      expect(result.json()).toEqual({
        error: "Owner channel busy; no command sent",
      });
      expect(sendCommand).not.toHaveBeenCalled();
      const state = openState(dir);
      expect(
        state.db.prepare("SELECT count(*) AS count FROM owner_commands").get()
          ?.count,
      ).toBe(0);
      state.db.close();
    } finally {
      await app.close();
    }
  });
  it("replays only an original unknown on the same in-memory capability", async () => {
    let writable = true;
    let failOnClock = 0;
    let armFailure = 0;
    let releaseReplay!: () => void;
    let replayStarted!: () => void;
    const replayHeld = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });
    const replayReady = new Promise<void>((resolve) => {
      replayStarted = resolve;
    });
    let original:
      | ReturnType<
          typeof import("../server/kernel-owner-v1.ts").prepareLocalOwnerCommand
        >
      | undefined;
    const sendCommand = vi.fn(async (command: NonNullable<typeof original>) => {
      original = command;
      return { kind: "unknown" as const };
    });
    const replayCommand = vi.fn(
      async (command: NonNullable<typeof original>) => {
        expect(command).toBe(original);
        replayStarted();
        await replayHeld;
        return {
          kind: "historical-receipt-shape" as const,
          action: "approve" as const,
          status: "approved" as const,
          settlement: null,
          decision_id: String(command.request.decision_id),
          spec_digest: "c".repeat(64),
          expires_at: 2000000000n,
        };
      },
    );
    const channel = {
      scope: "program",
      readProposal: async () => ({ digest: "a".repeat(64), text: "proposal" }),
      readApprovalScope: async () => ({
        digest: "b".repeat(64),
        proposalDigest: "a".repeat(64),
        text: "scope",
      }),
      readRevision: async () => ({ revision: "-1", status: "absent" }),
      canSend: () => {
        if (armFailure) {
          failOnClock = armFailure;
          armFailure = 0;
        }
        return writable;
      },
      sendCommand,
      canReplay: (command: NonNullable<typeof original>) =>
        command === original,
      replayCommand,
      close: () => {},
    };
    const { app } = await fixture(() => {
      if (failOnClock && --failOnClock === 0)
        throw new Error("synthetic admission failure");
      return Date.now();
    }, channel);
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const auth = { ...headers, cookie };
      const review = await app.inject({
        method: "POST",
        url: "/api/kernel/owner-review",
        headers: auth,
        payload: { expires_at: "2000000000" },
      });
      const submit = await app.inject({
        method: "POST",
        url: "/api/kernel/owner",
        headers: auth,
        payload: { action: "approve", review: review.json().review },
      });
      expect(submit.json()).toEqual({ kind: "unknown" });
      const history = await app.inject({
        method: "GET",
        url: "/api/kernel/owner-journal",
        headers: auth,
      });
      expect(history.json().commands[0].canReplay).toBe(true);
      expect(history.json().commands[0].approval).toEqual({
        revision: "-1",
        proposalDigest: "a".repeat(64),
        scopeDigest: "b".repeat(64),
        decisionId: String(original!.request.decision_id),
        requestedExpiry: "2000000000",
      });
      const id = history.json().commands[0].commandId;
      writable = false;
      const busy = await app.inject({
        method: "POST",
        url: "/api/kernel/owner-replay",
        headers: auth,
        payload: { commandId: id },
      });
      expect(busy.statusCode).toBe(503);
      expect(replayCommand).not.toHaveBeenCalled();
      const stillAvailable = await app.inject({
        method: "GET",
        url: "/api/kernel/owner-journal",
        headers: auth,
      });
      expect(stillAvailable.json().commands[0].canReplay).toBe(true);
      writable = true;
      for (const clockCall of [1, 2]) {
        armFailure = clockCall;
        const refused = await app.inject({
          method: "POST",
          url: "/api/kernel/owner-replay",
          headers: auth,
          payload: { commandId: id },
        });
        expect(refused.statusCode).toBe(503);
        expect(replayCommand).not.toHaveBeenCalled();
        const retained = await app.inject({
          method: "GET",
          url: "/api/kernel/owner-journal",
          headers: auth,
        });
        expect(retained.json().commands[0]).toMatchObject({
          outcome: "unknown",
          canReplay: true,
        });
      }
      const pending = app.inject({
        method: "POST",
        url: "/api/kernel/owner-replay",
        headers: auth,
        payload: { commandId: id },
      });
      await replayReady;
      const concurrent = await app.inject({
        method: "POST",
        url: "/api/kernel/owner-replay",
        headers: auth,
        payload: { commandId: id },
      });
      expect(concurrent.statusCode).toBe(409);
      expect(replayCommand).toHaveBeenCalledTimes(1);
      releaseReplay();
      const result = await pending;
      expect(result.json()).toMatchObject({
        kind: "historical-receipt-shape",
        action: "approve",
      });
      expect(sendCommand).toHaveBeenCalledTimes(1);
      expect(replayCommand).toHaveBeenCalledTimes(1);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner-replay",
            headers: auth,
            payload: { commandId: id },
          })
        ).statusCode,
      ).toBe(409);
      const after = await app.inject({
        method: "GET",
        url: "/api/kernel/owner-journal",
        headers: auth,
      });
      expect(after.json().commands[0]).toMatchObject({
        outcome: "historical",
        canReplay: false,
        receipt: {
          decisionId: String(original!.request.decision_id),
          specDigest: "c".repeat(64),
          effectiveExpiry: "2000000000",
        },
      });
    } finally {
      await app.close();
    }
  });
  it("does not submit a reviewed command when the session is revoked during revalidation", async () => {
    let reads = 0;
    let release!: () => void;
    let started!: () => void;
    const ready = new Promise<void>((resolve) => {
      started = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sendCommand = vi.fn(async () => ({ kind: "unknown" as const }));
    const { app, dir } = await fixture(() => Date.now(), {
      scope: "program",
      readProposal: async () => ({ digest: "a".repeat(64), text: "proposal" }),
      readApprovalScope: async () => {
        if (++reads === 2) {
          started();
          await held;
        }
        return {
          digest: "b".repeat(64),
          proposalDigest: "a".repeat(64),
          text: "scope",
        };
      },
      readRevision: async () => ({ revision: "-1", status: "absent" }),
      canSend: () => true,
      sendCommand,
      close: () => {},
    });
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const auth = { ...headers, cookie };
      const review = await app.inject({
        method: "POST",
        url: "/api/kernel/owner-review",
        headers: auth,
        payload: { expires_at: "2000000000" },
      });
      const request = app.inject({
        method: "POST",
        url: "/api/kernel/owner",
        headers: auth,
        payload: { action: "approve", review: review.json().review },
      });
      await ready;
      await app.inject({
        method: "POST",
        url: "/api/logout",
        headers: auth,
        payload: {},
      });
      release();
      expect((await request).statusCode).toBe(401);
      expect(sendCommand).not.toHaveBeenCalled();
      const state = openState(dir);
      expect(
        state.db.prepare("SELECT count(*) AS count FROM owner_commands").get()
          ?.count,
      ).toBe(0);
      state.db.close();
    } finally {
      await app.close();
    }
  });
  it("binds synthetic approval to one reviewed session, scope, revision and expiry", async () => {
    let revision = "-1";
    let scopeDigest = "b".repeat(64);
    const sendCommand = vi.fn(
      async (
        _command: ReturnType<
          typeof import("../server/kernel-owner-v1.ts").prepareLocalOwnerCommand
        >,
      ) => ({ kind: "unknown" as const }),
    );
    const { app, dir } = await fixture(() => Date.now(), {
      scope: "program",
      readProposal: async () => ({ digest: "a".repeat(64), text: "proposal" }),
      readApprovalScope: async () => ({
        digest: scopeDigest,
        proposalDigest: "a".repeat(64),
        text: "synthetic scope",
      }),
      readRevision: async () => ({ revision, status: "absent" }),
      canSend: () => true,
      sendCommand,
      close: () => {},
    });
    try {
      const postReview = (cookie?: string, expires_at = "2000000000") =>
        app.inject({
          method: "POST",
          url: "/api/kernel/owner-review",
          headers: { ...headers, ...(cookie ? { cookie } : {}) },
          payload: { expires_at },
        });
      expect((await postReview()).statusCode).toBe(401);
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const review = await postReview(cookie);
      expect(review.statusCode).toBe(200);
      expect(review.json()).toMatchObject({
        scope: "program",
        revision: "-1",
        approvalExpiry: "2000000000",
        text: "synthetic scope",
      });
      const reviewId = review.json().review as string;
      const otherLogin = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const otherCookie = String(otherLogin.headers["set-cookie"]).split(
        ";",
      )[0]!;
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner",
            headers: { ...headers, cookie: otherCookie },
            payload: { action: "approve", review: reviewId },
          })
        ).statusCode,
      ).toBe(409);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner",
            headers: { ...headers, cookie, origin: "https://attacker.example" },
            payload: { action: "approve", review: reviewId },
          })
        ).statusCode,
      ).toBe(403);
      revision = "0";
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner",
            headers: { ...headers, cookie },
            payload: { action: "approve", review: reviewId },
          })
        ).statusCode,
      ).toBe(409);
      expect(sendCommand).not.toHaveBeenCalled();
      revision = "-1";
      const stale = await postReview(cookie);
      scopeDigest = "c".repeat(64);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner",
            headers: { ...headers, cookie },
            payload: { action: "approve", review: stale.json().review },
          })
        ).statusCode,
      ).toBe(409);
      const current = await postReview(cookie);
      const request = {
        method: "POST" as const,
        url: "/api/kernel/owner",
        headers: { ...headers, cookie },
        payload: { action: "approve", review: current.json().review },
      };
      expect((await app.inject(request)).json()).toEqual({ kind: "unknown" });
      expect(sendCommand).toHaveBeenCalledTimes(1);
      expect((await postReview(cookie)).statusCode).toBe(409);
      const command = sendCommand.mock.calls[0]![0] as ReturnType<
        typeof import("../server/kernel-owner-v1.ts").prepareLocalOwnerCommand
      >;
      expect(command.request).toMatchObject({
        action: "approve",
        expected_revision: -1n,
        expires_at: 2000000000n,
        proposal_digest: "a".repeat(64),
        scope_digest: scopeDigest,
      });
      expect((await app.inject(request)).statusCode).toBe(409);
      expect(sendCommand).toHaveBeenCalledTimes(1);
      const history = await app.inject({
        method: "GET",
        url: "/api/kernel/owner-journal",
        headers: { ...headers, cookie },
      });
      expect(history.json()).toMatchObject({
        status: "available",
        commands: [
          {
            scope: "program",
            action: "approve",
            outcome: "unknown",
            receipt: null,
          },
        ],
      });
      expect(history.body).not.toContain("synthetic scope");
      const state = openState(dir);
      expect(
        state.db.prepare("SELECT outcome FROM owner_commands").get()?.outcome,
      ).toBe("unknown");
      state.db.close();
    } finally {
      await app.close();
    }
  });
  it("returns approval scope only after authenticated read and never caches it", async () => {
    const readApprovalScope = vi
      .fn()
      .mockResolvedValueOnce({
        digest: "a".repeat(64),
        proposalDigest: "b".repeat(64),
        text: "synthetic-scope",
      })
      .mockRejectedValueOnce(new Error("sensitive producer error"));
    const { app } = await fixture(() => Date.now(), {
      scope: "program",
      readProposal: async () => ({ digest: "b".repeat(64), text: "proposal" }),
      readApprovalScope,
      close: () => {},
    });
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const auth = { ...headers, cookie };
      const first = await app.inject({
        method: "GET",
        url: "/api/kernel/approval-scope",
        headers: auth,
      });
      expect(first.json()).toEqual({
        status: "connected",
        scope: "program",
        digest: "a".repeat(64),
        proposalDigest: "b".repeat(64),
        text: "synthetic-scope",
      });
      expect(first.headers["cache-control"]).toBe("no-store");
      const second = await app.inject({
        method: "GET",
        url: "/api/kernel/approval-scope",
        headers: auth,
      });
      expect(second.json()).toEqual({ status: "disconnected" });
      expect(second.body).not.toContain("sensitive producer error");
      expect(readApprovalScope).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });
  it("protects approval scope reads across session revocation", async () => {
    let release!: (value: {
      digest: string;
      proposalDigest: string;
      text: string;
    }) => void;
    let started!: () => void;
    const pending = new Promise<{
      digest: string;
      proposalDigest: string;
      text: string;
    }>((resolve) => {
      release = resolve;
    });
    const readStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const readApprovalScope = vi.fn(() => {
      started();
      return pending;
    });
    const { app } = await fixture(() => Date.now(), {
      scope: "program",
      readProposal: async () => ({ digest: "a".repeat(64), text: "proposal" }),
      readApprovalScope,
      close: () => {},
    });
    try {
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/kernel/approval-scope",
            headers,
          })
        ).statusCode,
      ).toBe(401);
      expect(readApprovalScope).not.toHaveBeenCalled();
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const auth = { ...headers, cookie };
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/kernel/approval-scope",
            headers: { ...auth, origin: "https://attacker.example" },
          })
        ).statusCode,
      ).toBe(403);
      const read = app.inject({
        method: "GET",
        url: "/api/kernel/approval-scope",
        headers: auth,
      });
      await readStarted;
      await app.inject({
        method: "POST",
        url: "/api/logout",
        headers: auth,
        payload: {},
      });
      release({
        digest: "a".repeat(64),
        proposalDigest: "b".repeat(64),
        text: "synthetic-private-scope",
      });
      const result = await read;
      expect(result.statusCode).toBe(401);
      expect(result.body).not.toContain("synthetic-private-scope");
      expect(readApprovalScope).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
  it("uses the restored cookie expires deadline without touching the session", async () => {
    const { app, dir } = await fixture();
    try {
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const state = openState(dir);
      try {
        const row = state.db.prepare("SELECT * FROM sessions").get()!;
        const data = JSON.parse(String(row.data));
        const future = new Date(Date.now() + 3600000).toISOString();
        const past = new Date(Date.now() - 1000).toISOString();
        expect(Number(row.idle_expires)).toBeGreaterThan(Date.now());
        expect(Number(row.absolute_expires)).toBeGreaterThan(Date.now());
        for (const value of [
          { originalExpires: future, expires: past },
          { originalExpires: null, expires: "invalid" },
          { originalExpires: future, expires: null },
        ]) {
          data.cookie = { ...data.cookie, ...value };
          const encoded = JSON.stringify(data);
          state.db.prepare("UPDATE sessions SET data = ?").run(encoded);
          const result = await app.inject({
            method: "GET",
            url: "/api/kernel/session-check",
            headers: { ...headers, cookie },
          });
          expect(result.statusCode).toBe(401);
          expect(result.headers["set-cookie"]).toBeUndefined();
          expect(state.db.prepare("SELECT * FROM sessions").get()).toEqual({
            ...row,
            data: encoded,
          });
        }
        data.cookie = {
          ...data.cookie,
          originalExpires: past,
          expires: future,
        };
        const encoded = JSON.stringify(data);
        state.db.prepare("UPDATE sessions SET data = ?").run(encoded);
        const passive = await app.inject({
          method: "GET",
          url: "/api/kernel/session-check",
          headers: { ...headers, cookie },
        });
        expect(passive.statusCode).toBe(200);
        expect(passive.json()).toEqual({
          authenticated: true,
          snapshotStatus: "unavailable",
        });
        expect(passive.headers["set-cookie"]).toBeUndefined();
        expect(state.db.prepare("SELECT * FROM sessions").get()).toEqual({
          ...row,
          data: encoded,
        });
        const regular = await app.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie },
        });
        expect(regular.statusCode).toBe(200);
      } finally {
        state.db.close();
      }
    } finally {
      await app.close();
    }
  });
  it.each(["idle", "absolute", "revocation"])(
    "checks %s without touching sessions or issuing cookies",
    async (mode) => {
      let now = Date.now();
      const { app, dir } = await fixture(() => now);
      try {
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token, password },
        });
        const login = await app.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        });
        const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
        const auth = { ...headers, cookie };
        for (const supplied of [undefined, `${cookie}invalid`]) {
          const denied = await app.inject({
            method: "GET",
            url: "/api/kernel/session-check",
            headers: { ...headers, ...(supplied ? { cookie: supplied } : {}) },
          });
          expect(denied.statusCode).toBe(401);
          expect(denied.headers["set-cookie"]).toBeUndefined();
        }
        const row = () => {
          const state = openState(dir, () => now);
          try {
            return state.db.prepare("SELECT * FROM sessions").get();
          } finally {
            state.db.close();
          }
        };
        const initial = row();
        for (let i = 0; i < 3; i++) {
          now += 60_000;
          for (const url of ["/api/kernel/session-check", "/api/router"]) {
            const check = await app.inject({
              method: "GET",
              url,
              headers: auth,
            });
            expect(check.statusCode).toBe(200);
            expect(check.headers["set-cookie"]).toBeUndefined();
            expect(check.headers["cache-control"]).toBe("no-store");
            expect(row()).toEqual(initial);
          }
        }
        if (mode === "idle") now += 28 * 60_000;
        if (mode === "absolute") {
          const state = openState(dir, () => now);
          state.db
            .prepare(
              "UPDATE sessions SET idle_expires = absolute_expires + 60000",
            )
            .run();
          state.db.close();
          now = Number(initial!.absolute_expires) - 1;
          const before = await app.inject({
            method: "GET",
            url: "/api/kernel/session-check",
            headers: auth,
          });
          expect(before.statusCode).toBe(200);
          expect(before.headers["set-cookie"]).toBeUndefined();
          now = Number(initial!.absolute_expires);
        }
        if (mode === "revocation")
          await app.inject({
            method: "POST",
            url: "/api/logout",
            headers: auth,
            payload: {},
          });
        const denied = await app.inject({
          method: "GET",
          url: "/api/kernel/session-check",
          headers: auth,
        });
        expect(denied.statusCode).toBe(401);
        expect(denied.headers["set-cookie"]).toBeUndefined();
        const cached = await app.inject({
          method: "GET",
          url: "/api/router",
          headers: auth,
        });
        expect(cached.statusCode).toBe(401);
        expect(cached.headers["set-cookie"]).toBeUndefined();
        expect(
          (
            await app.inject({
              method: "GET",
              url: "/api/kernel/session-check",
              headers: { ...auth, origin: "https://attacker.example" },
            })
          ).statusCode,
        ).toBe(403);
      } finally {
        await app.close();
      }
    },
  );
  it.each(["logout", "expiry"])(
    "denies a proposal after %s during the read",
    async (mode) => {
      let now = Date.now();
      let release!: (value: { digest: string; text: string }) => void;
      let start!: () => void;
      const started = new Promise<void>((resolve) => {
        start = resolve;
      });
      const closed = vi.fn();
      const { app } = await fixture(() => now, {
        scope: "synthetic",
        close: closed,
        readProposal: () => {
          start();
          return new Promise((resolve) => {
            release = resolve;
          });
        },
      });
      try {
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token, password },
        });
        const login = await app.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        });
        const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
        const auth = { ...headers, cookie };
        const pending = app.inject({
          method: "GET",
          url: "/api/kernel/owner",
          headers: auth,
        });
        await started;
        if (mode === "logout")
          await app.inject({
            method: "POST",
            url: "/api/logout",
            headers: auth,
            payload: {},
          });
        else now += 31 * 60_000;
        release({ digest: "a".repeat(64), text: "synthetic-private-proposal" });
        const result = await pending;
        expect(result.statusCode).toBe(401);
        expect(result.body).not.toContain("synthetic-private-proposal");
      } finally {
        await app.close();
        expect(closed).toHaveBeenCalledOnce();
      }
    },
  );
  it("keeps Kernel owner operations unavailable despite a Console session", async () => {
    const { app } = await fixture();
    try {
      expect(
        (await app.inject({ method: "GET", url: "/api/kernel/owner", headers }))
          .statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner",
            headers,
            payload: { action: "approve" },
          })
        ).statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner",
            headers: { ...headers, origin: "https://attacker.example" },
            payload: { action: "approve" },
          })
        ).statusCode,
      ).toBe(403);
      await app.inject({
        method: "POST",
        url: "/api/bootstrap",
        headers,
        payload: { token, password },
      });
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const status = await app.inject({
        method: "GET",
        url: "/api/kernel/owner",
        headers: { ...headers, cookie },
      });
      expect(status.statusCode).toBe(200);
      expect(status.json()).toEqual({ status: "unavailable", actions: [] });
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner",
            headers: { host: headers.host, cookie },
            payload: { action: "approve" },
          })
        ).statusCode,
      ).toBe(403);
      for (const action of ["approve", "stop", "unsupported"]) {
        const result = await app.inject({
          method: "POST",
          url: "/api/kernel/owner",
          headers: { ...headers, cookie },
          payload: { action, principal: "synthetic-injected-principal" },
        });
        expect(result.statusCode).toBe(503);
        expect(result.body).not.toContain("synthetic-injected-principal");
      }
      expect(
        (
          await app.inject({
            method: "GET",
            url: "/api/kernel/owner",
            headers: { ...headers, cookie, host: "attacker.example" },
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/logout",
            headers: { ...headers, cookie },
            payload: {},
          })
        ).statusCode,
      ).toBe(200);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/kernel/owner",
            headers: { ...headers, cookie },
            payload: { action: "approve" },
          })
        ).statusCode,
      ).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("enforces one-time setup, host/origin, fixation, revocation and restart persistence", async () => {
    const { app, dir, assets } = await fixture();
    expect(
      (await app.inject({ method: "GET", url: "/api/application", headers }))
        .statusCode,
    ).toBe(401);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/session",
          headers: { host: "attacker.example" },
        })
      ).statusCode,
    ).toBe(403);
    const malformed = await app.inject({
      method: "POST",
      url: "/api/login",
      headers,
      payload: '{"password":"synthetic-do-not-echo"',
    });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.body).not.toContain("synthetic-do-not-echo");
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/session",
          headers: { ...headers, origin: "https://attacker.example" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/login",
          headers: { host: headers.host },
          payload: { password },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers: { ...headers, origin: "https://attacker.example" },
          payload: { token, password },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token: "wrong", password },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token, password },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token, password },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password: "incorrect" },
        })
      ).statusCode,
    ).toBe(401);
    const login = await app.inject({
      method: "POST",
      url: "/api/login",
      headers,
      payload: { password },
    });
    expect(login.statusCode).toBe(200);
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    expect(String(login.headers["set-cookie"])).toContain("HttpOnly");
    expect(String(login.headers["set-cookie"])).toContain("SameSite=Strict");
    expect(String(login.headers["set-cookie"])).not.toContain("Secure");
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie },
        })
      ).statusCode,
    ).toBe(200);
    const rotated = await app.inject({
      method: "POST",
      url: "/api/login",
      headers: { ...headers, cookie },
      payload: { password },
    });
    const nextCookie = String(rotated.headers["set-cookie"]).split(";")[0]!;
    expect(nextCookie).not.toBe(cookie);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie },
        })
      ).statusCode,
    ).toBe(401);
    await app.close();
    const restarted = await createApp({
      stateDirectory: dir,
      staticDirectory: assets,
      origin,
    });
    expect(
      (
        await restarted.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie: nextCookie },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await restarted.inject({
          method: "POST",
          url: "/api/logout",
          headers: { ...headers, cookie: nextCookie },
          payload: {},
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await restarted.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie: nextCookie },
        })
      ).statusCode,
    ).toBe(401);
    await restarted.close();
  });

  it("enforces server-side idle expiration", async () => {
    let now = Date.now();
    const { app } = await fixture(() => now);
    await app.inject({
      method: "POST",
      url: "/api/bootstrap",
      headers,
      payload: { token, password },
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/login",
      headers,
      payload: { password },
    });
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    now += 30 * 60_000;
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie },
        })
      ).statusCode,
    ).toBe(401);
    await app.close();
  });

  it("cannot revive expired or previously valid sessions after a clock rollback and restart", async () => {
    let now = Date.now();
    const { app, dir, assets } = await fixture(() => now);
    await app.inject({
      method: "POST",
      url: "/api/bootstrap",
      headers,
      payload: { token, password },
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/login",
      headers,
      payload: { password },
    });
    const expired = String(login.headers["set-cookie"]).split(";")[0]!;
    now += 30 * 60_000;
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie: expired },
        })
      ).statusCode,
    ).toBe(401);
    now -= 29 * 60_000;
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie: expired },
        })
      ).statusCode,
    ).toBe(401);
    const next = await app.inject({
      method: "POST",
      url: "/api/login",
      headers,
      payload: { password },
    });
    const active = String(next.headers["set-cookie"]).split(";")[0]!;
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie: active },
        })
      ).statusCode,
    ).toBe(200);
    await app.close();
    now -= 1;
    const restarted = await createApp({
      stateDirectory: dir,
      staticDirectory: assets,
      origin,
      now: () => now,
    });
    expect(
      (
        await restarted.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie: active },
        })
      ).statusCode,
    ).toBe(401);
    await restarted.close();
  });

  it("invalidates outstanding setup authority after clock rollback", () => {
    let now = Date.now();
    const dir = mkdtempSync(join(tmpdir(), "console-clock-"));
    directories.push(dir);
    const state = openState(dir, () => now);
    state.db
      .prepare("INSERT INTO settings (name, value) VALUES ('bootstrap', ?)")
      .run("synthetic");
    state.db.close();
    now -= 1;
    const restarted = openState(dir, () => now);
    expect(
      restarted.db
        .prepare("SELECT value FROM settings WHERE name = 'bootstrap'")
        .get(),
    ).toBeUndefined();
    restarted.db.close();
  });

  it("rejects expired setup authority and persists failed-login throttling", async () => {
    let now = Date.now();
    const { app, dir, assets } = await fixture(() => now);
    now += 60_000;
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token, password },
        })
      ).statusCode,
    ).toBe(400);
    await app.close();
    const state = openState(dir, () => now);
    state.db
      .prepare("UPDATE settings SET value = ? WHERE name = 'bootstrap'")
      .run(
        JSON.stringify({
          digest: createHash("sha256").update(token).digest("hex"),
          expires: now + 60_000,
        }),
      );
    state.db.close();
    const server = await createApp({
      stateDirectory: dir,
      staticDirectory: assets,
      origin,
      now: () => now,
    });
    await server.inject({
      method: "POST",
      url: "/api/bootstrap",
      headers,
      payload: { token, password },
    });
    for (let i = 0; i < 5; i++) {
      expect(
        (
          await server.inject({
            method: "POST",
            url: "/api/login",
            headers,
            payload: { password: "incorrect" },
          })
        ).statusCode,
      ).toBe(401);
    }
    expect(
      (
        await server.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        })
      ).statusCode,
    ).toBe(429);
    await server.close();
    const restarted = await createApp({
      stateDirectory: dir,
      staticDirectory: assets,
      origin,
      now: () => now,
    });
    expect(
      (
        await restarted.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        })
      ).statusCode,
    ).toBe(429);
    now += 60_000;
    expect(
      (
        await restarted.inject({
          method: "POST",
          url: "/api/login",
          headers,
          payload: { password },
        })
      ).statusCode,
    ).toBe(200);
    await restarted.close();
  });

  it("keeps browser sessions separate and enforces absolute expiry despite activity", async () => {
    let now = Date.now();
    const { app } = await fixture(() => now);
    await app.inject({
      method: "POST",
      url: "/api/bootstrap",
      headers,
      payload: { token, password },
    });
    const first = await app.inject({
      method: "POST",
      url: "/api/login",
      headers,
      payload: { password },
    });
    const second = await app.inject({
      method: "POST",
      url: "/api/login",
      headers,
      payload: { password },
    });
    const one = String(first.headers["set-cookie"]).split(";")[0]!;
    let two = String(second.headers["set-cookie"]).split(";")[0]!;
    expect(one).not.toBe(two);
    await app.inject({
      method: "POST",
      url: "/api/logout",
      headers: { ...headers, cookie: one },
      payload: {},
    });
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie: one },
        })
      ).statusCode,
    ).toBe(401);
    for (let i = 0; i < 48; i++) {
      now += 29 * 60_000;
      const response = await app.inject({
        method: "GET",
        url: "/api/application",
        headers: { ...headers, cookie: two },
      });
      expect(response.statusCode).toBe(200);
      two = String(response.headers["set-cookie"]).split(";")[0]!;
    }
    for (const minutes of [28, 19]) {
      now += minutes * 60_000;
      const response = await app.inject({
        method: "GET",
        url: "/api/application",
        headers: { ...headers, cookie: two },
      });
      expect(response.statusCode).toBe(200);
      two = String(response.headers["set-cookie"]).split(";")[0]!;
    }
    now += 60_000;
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie: two },
        })
      ).statusCode,
    ).toBe(401);
    await app.close();
  });

  it("fences stale saves and stale revocation after rotation", () => {
    const dir = mkdtempSync(join(tmpdir(), "console-store-"));
    directories.push(dir);
    const state = openState(dir);
    const value = (generation: string) =>
      ({
        cookie: { originalMaxAge: null },
        __fastifySessionMetadata: { generation },
      }) as Session;
    let failure: NodeJS.ErrnoException | undefined;
    state.store.set("synthetic-id", value("first"), (error) => {
      failure = error;
    });
    expect(failure).toBeUndefined();
    state.store.compareAndSet(
      "synthetic-id",
      "first",
      value("second"),
      (error) => {
        failure = error;
      },
    );
    expect(failure).toBeUndefined();
    expect(state.revoke("synthetic-id", "first")).toBe(false);
    state.store.compareAndSet(
      "synthetic-id",
      "first",
      value("first"),
      (error) => {
        failure = error;
      },
    );
    expect(failure?.code).toBe("ENOENT");
    expect(state.revoke("synthetic-id", "second")).toBe(true);
    state.store.compareAndSet(
      "synthetic-id",
      "second",
      value("second"),
      (error) => {
        failure = error;
      },
    );
    expect(failure?.code).toBe("ENOENT");
    state.db.close();
  });

  it("issues local-only setup authority and restores without the owner descriptor when the journal is stale", async () => {
    const dir = mkdtempSync(join(tmpdir(), "console-cli-"));
    directories.push(dir);
    const env = { HOME: dir, CONSOLE_STATE_DIR: dir };
    const issued = spawnSync(
      process.execPath,
      ["server/bootstrap.ts", "issue"],
      { env, encoding: "utf8" },
    );
    expect(issued.status).toBe(0);
    const authority = readFileSync(join(dir, "bootstrap-token"), "utf8").trim();
    expect(issued.stdout).not.toContain(authority);
    expect(statSync(join(dir, "bootstrap-token")).mode & 0o777).toBe(0o600);
    const assets = join(dir, "assets");
    mkdirSync(assets);
    writeFileSync(
      join(assets, "index.html"),
      "<!doctype html><title>fixture</title>",
    );
    const app = await createApp({
      stateDirectory: dir,
      staticDirectory: assets,
      origin,
    });
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/bootstrap",
          headers,
          payload: { token: authority, password },
        })
      ).statusCode,
    ).toBe(200);
    const login = await app.inject({
      method: "POST",
      url: "/api/login",
      headers,
      payload: { password },
    });
    const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
    await app.close();
    const backup = join(dir, "backup");
    mkdirSync(backup, { mode: 0o700 });
    for (const name of ["console.sqlite", "clock-guard"])
      cpSync(join(dir, name), join(backup, name));
    const newer = new DatabaseSync(join(dir, "console.sqlite"));
    try {
      newer
        .prepare(
          "INSERT INTO owner_commands (command_id, scope, input, outcome, created) VALUES (?, ?, ?, 'unknown', ?)",
        )
        .run("original", "program", Buffer.from("synthetic"), Date.now());
    } finally {
      newer.close();
    }
    expect(
      spawnSync(process.execPath, ["server/bootstrap.ts", "issue"], {
        env,
        encoding: "utf8",
      }).status,
    ).not.toBe(0);
    expect(
      spawnSync(process.execPath, ["server/bootstrap.ts", "revoke-sessions"], {
        env: { ...env, CONSOLE_STATE_DIR: backup },
        encoding: "utf8",
      }).status,
    ).toBe(0);
    const restored = await createApp({
      stateDirectory: backup,
      staticDirectory: assets,
      origin,
    });
    expect(
      (
        await restored.inject({
          method: "GET",
          url: "/api/application",
          headers: { ...headers, cookie },
        })
      ).statusCode,
    ).toBe(401);
    const newLogin = await restored.inject({
      method: "POST",
      url: "/api/login",
      headers,
      payload: { password },
    });
    expect(newLogin.statusCode).toBe(200);
    const auth = {
      ...headers,
      cookie: String(newLogin.headers["set-cookie"]).split(";")[0]!,
    };
    const journal = await restored.inject({
      method: "GET",
      url: "/api/kernel/owner-journal",
      headers: auth,
    });
    expect(journal.json().commands).toEqual([]);
    const denied = await restored.inject({
      method: "POST",
      url: "/api/kernel/owner",
      headers: auth,
      payload: { action: "approve", review: "f".repeat(64) },
    });
    expect(denied.statusCode).toBe(503);
    await restored.close();
  });

  it("passes the documented recovery password only on stdin even with allexport", () => {
    const dir = mkdtempSync(join(tmpdir(), "console-recovery-shell-"));
    directories.push(dir);
    const guide = readFileSync(
      new URL("../CONTRIBUTING.md", import.meta.url),
      "utf8",
    );
    const recipe = guide
      .split("### Recover the Console Owner Password\n")[1]
      ?.match(/```bash\n([\s\S]*?)\n```/)?.[1];
    expect(recipe).toBeDefined();
    const fixturePassword = "synthetic-recovery-shell-input";
    const child = `
      const { readFileSync } = require("node:fs");
      const exported = ["new_owner_password", "confirmation"].some((name) => name in process.env);
      if (exported) process.exit(2);
      if (process.argv.slice(1).join(" ") !== "server/bootstrap.ts recover-owner" ||
          readFileSync(0, "utf8") !== ${JSON.stringify(`${fixturePassword}\n`)}) process.exit(3);
    `;
    for (const exportAll of [false, true]) {
      const run = spawnSync(
        "/bin/bash",
        [
          "--noprofile",
          "--norc",
          ...(exportAll ? ["-a"] : []),
          "-c",
          `node() { "$FIXTURE_NODE" -e '${child}' "$@"; }\n${recipe}`,
        ],
        {
          env: {
            HOME: dir,
            TMPDIR: dir,
            APP: dir,
            CONSOLE_STATE_DIR: dir,
            FIXTURE_NODE: process.execPath,
          },
          input: `${fixturePassword}\n${fixturePassword}\n`,
          encoding: "utf8",
          timeout: 5000,
        },
      );
      expect(run.status, `allexport=${exportAll}`).toBe(0);
      expect(`${run.stdout}${run.stderr}`).not.toContain(fixturePassword);
    }
  });

  it("recovers only an existing local owner, preserving state and fencing old sessions", async () => {
    const { app, dir, assets } = await fixture();
    let active = app;
    const replacement = "synthetic-replacement-passphrase";
    const env = { HOME: dir, CONSOLE_STATE_DIR: dir };
    const recover = (
      input: string,
      environment: Record<string, string> = env,
    ) =>
      spawnSync(process.execPath, ["server/bootstrap.ts", "recover-owner"], {
        env: environment,
        input,
        encoding: "utf8",
        timeout: 5000,
      });
    const login = (value: string) =>
      active.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password: value },
      });
    const cookie = (response: Awaited<ReturnType<typeof login>>) =>
      String(response.headers["set-cookie"]).split(";")[0]!;
    const authorize = (cookie: string) =>
      active.inject({
        method: "GET",
        url: "/api/application",
        headers: { ...headers, cookie },
      });
    try {
      const missing = join(dir, "missing");
      for (const environment of [
        { HOME: dir },
        { ...env, CONSOLE_STATE_DIR: "relative" },
        { ...env, CONSOLE_STATE_DIR: missing },
        env, // An initialized schema with no owner must not be bootstrapped by recovery.
      ])
        expect(recover(replacement, environment).status).not.toBe(0);
      expect(existsSync(missing)).toBe(false);
      expect(
        (
          await active.inject({
            method: "POST",
            url: "/api/bootstrap",
            headers,
            payload: { token, password },
          })
        ).statusCode,
      ).toBe(200);
      const old = cookie(await login(password));
      const another = cookie(await login(password));
      expect(another).not.toBe(old);
      const routerFile = join(dir, "router.json");
      const configured = JSON.stringify({
        origin: "http://127.0.0.1:8000",
        credential: "synthetic-recovery-observer-key",
      });
      writeFileSync(routerFile, configured, { mode: 0o600 });
      const seed = new DatabaseSync(join(dir, "console.sqlite"));
      seed
        .prepare(
          "INSERT INTO settings (name, value) VALUES ('project_profile_v1', ?)",
        )
        .run(
          '{"repository":"synthetic/project","model":"test","revision":"pending"}',
        );
      seed
        .prepare(
          "INSERT INTO owner_commands (command_id, scope, input, outcome, created) VALUES (?, ?, ?, 'unknown', ?)",
        )
        .run("id", "scope", Buffer.from("synthetic"), Date.now());
      seed.close();
      expect(recover("short").status).not.toBe(0);
      expect((await authorize(old)).statusCode).toBe(200);
      expect(
        (
          await active.inject({
            method: "POST",
            url: "/api/recover-owner",
            headers,
            payload: { password: replacement },
          })
        ).statusCode,
      ).toBe(404);
      // Intentionally keep this synthetic process open to check its stale signer fence.
      const result = recover(`${replacement}\n`);
      expect(result.status).toBe(0);
      expect(`${result.stdout}${result.stderr}`).not.toContain(replacement);
      for (const session of [old, another])
        expect((await authorize(session)).statusCode).toBe(401);
      expect((await login(replacement)).statusCode).not.toBe(200);
      await active.close();
      active = await createApp({
        stateDirectory: dir,
        staticDirectory: assets,
        origin,
      });
      for (const session of [old, another])
        expect((await authorize(session)).statusCode).toBe(401);
      expect((await login(password)).statusCode).toBe(401);
      const fresh = await login(replacement);
      expect(fresh.statusCode).toBe(200);
      expect((await authorize(cookie(fresh))).statusCode).toBe(200);
      expect(readFileSync(routerFile, "utf8")).toBe(configured);
      const stored = new DatabaseSync(join(dir, "console.sqlite"), {
        readOnly: true,
      });
      try {
        expect(stored.prepare("SELECT id FROM owner").all()).toEqual([
          { id: 1 },
        ]);
        expect(
          stored
            .prepare("SELECT command_id, outcome FROM owner_commands")
            .all(),
        ).toEqual([{ command_id: "id", outcome: "unknown" }]);
        expect(
          stored
            .prepare(
              "SELECT value FROM settings WHERE name = 'project_profile_v1'",
            )
            .get()?.value,
        ).toContain("synthetic/project");
      } finally {
        stored.close();
      }
    } finally {
      await active.close();
    }
  });

  it("rejects unsafe state paths and HTTPS without TLS", async () => {
    const dir = mkdtempSync(join(tmpdir(), "console-path-"));
    directories.push(dir);
    const outside = join(dir, "outside");
    writeFileSync(outside, "unchanged");
    const stateDir = join(dir, "state");
    mkdirSync(stateDir, { mode: 0o700 });
    symlinkSync(outside, join(stateDir, "console.sqlite"));
    expect(() => openState(stateDir)).toThrow();
    expect(readFileSync(outside, "utf8")).toBe("unchanged");
    await expect(
      createApp({ stateDirectory: dir, origin: "https://console.example" }),
    ).rejects.toThrow("TLS");
    await expect(
      createApp({ stateDirectory: dir, origin: "http://console.example" }),
    ).rejects.toThrow("loopback");
    const incompatible = join(dir, "newer");
    const state = openState(incompatible);
    state.db.exec("PRAGMA user_version = 99");
    state.db.close();
    expect(() => openState(incompatible)).toThrow("Unsupported state version");
  });
});
