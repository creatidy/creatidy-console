import { hash } from "@node-rs/argon2";
import { execFile, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  renameSync,
  symlinkSync,
  writeFileSync,
  chmodSync,
  existsSync,
  statSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../server/app.ts";
import {
  ROUTER_ADMIN_PROFILE,
  validateRouterOrigin,
} from "../server/router-config.ts";
import { createRouterObserver } from "../server/router.ts";
import { openState } from "../server/state.ts";

const credential = "synthetic-observer-key-123456";
const password = "synthetic-owner-password";
const origin = "http://127.0.0.1:4173";
const headers = {
  host: "127.0.0.1:4173",
  origin,
  "content-type": "application/json",
};
const run = promisify(execFile);
const directories: string[] = [];
const servers: Server[] = [];
const cursor = (sequence: number) => ({
  epoch: "a".repeat(32),
  sequence,
  provenance: "b".repeat(64),
  schema_version: 1,
});
const snapshot = (model = "model-a") => ({
  schema_version: 1,
  mode: "execution_gateway",
  resources: [
    {
      identity: {
        resource_id: "resource-a",
        channel: "api",
        provider: "provider-a",
        model,
        variant: null,
        entitlement: "allowed",
      },
      origin: "source",
      enabled: true,
      worker_connected: null,
      observed_at: "2026-11-08T12:00:00.000Z",
      freshness: "stale",
      health: "unknown",
      availability: "unknown",
      quota_facts: [
        {
          observation_class: "provider_telemetry",
          window: {
            resource: "tokens",
            kind: "rolling",
            duration_seconds: null,
            used_percent: null,
            remaining_percent: 50,
            resets_at: null,
          },
        },
      ],
    },
  ],
  sources: [
    {
      source_id: "source-a",
      worker_connected: false,
      inventory_observed_at: null,
      inventory_freshness: "unknown",
    },
  ],
  discoveries: [
    {
      source_id: "source-a",
      model: "model-a",
      state: "discovered",
      reason: "effort_not_reported",
      observed_at: null,
      lifecycle: null,
    },
  ],
});

async function upstream() {
  let mode = "normal";
  let currentModel = "model-a";
  let currentSequence = 1;
  let held: (() => void) | undefined;
  let signalHeld!: () => void;
  const waiting = new Promise<void>((resolve) => {
    signalHeld = resolve;
  });
  const calls: {
    method: string | undefined;
    url: string | undefined;
    auth: string | undefined;
    body: string;
  }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      calls.push({
        method: request.method,
        url: request.url,
        auth: request.headers.authorization,
        body: Buffer.concat(chunks).toString(),
      });
      response.setHeader("content-type", "application/json");
      if (mode === "denied") {
        response.writeHead(401).end("{}");
        return;
      }
      if (
        (mode === "retry-replay" && request.method === "POST") ||
        (mode === "retry-snapshot" && request.method === "GET")
      ) {
        response.writeHead(mode === "retry-replay" ? 429 : 408).end("{}");
        return;
      }
      if (mode === "provenance-denied" && request.method === "GET") {
        response.writeHead(401).end("{}");
        return;
      }
      if (mode === "gap-fail" && request.method === "GET") {
        response.writeHead(503).end("{}");
        return;
      }
      if (mode === "redirect") {
        response.writeHead(302, { location: "http://example.invalid/" }).end();
        return;
      }
      if (mode === "invalid" && request.method === "POST") {
        response.writeHead(400).end("{}");
        return;
      }
      if (
        (mode === "held" || mode === "held-denied") &&
        request.method === "POST"
      ) {
        const deny = mode === "held-denied";
        held = () => {
          if (deny) response.writeHead(401).end();
          else
            response.end(
              JSON.stringify({
                schema_version: 1,
                cursor: cursor(2),
                events: [],
                resync: null,
                resync_reason: null,
                provenance_current: true,
              }),
            );
        };
        signalHeld();
        return;
      }
      if (request.method === "GET") {
        const data = snapshot(
          mode === "echo"
            ? credential
            : mode === "provenance"
              ? "model-a"
              : currentModel,
        );
        if (mode === "large")
          data.resources = Array.from(
            { length: 201 },
            () => data.resources[0]!,
          );
        const payload = JSON.stringify({
          schema_version: mode === "version" ? 2 : 1,
          cursor: {
            ...cursor(currentSequence),
            epoch:
              mode === "provenance-epoch" ? "c".repeat(32) : "a".repeat(32),
          },
          snapshot: data,
        });
        response.end(
          mode === "large-cursor"
            ? payload.replace(
                `"sequence":${currentSequence}`,
                '"sequence":9223372036854775807',
              )
            : mode === "huge-duration" || mode === "extreme-duration"
              ? payload.replace(
                  '"duration_seconds":null',
                  `"duration_seconds":${mode === "huge-duration" ? "9223372036854775807" : "9".repeat(129)}`,
                )
              : payload,
        );
        return;
      }
      if (mode === "provenance-event" || mode === "provenance-epoch") {
        currentModel = "model-after";
        currentSequence = 2;
        response.end(
          JSON.stringify({
            schema_version: 1,
            cursor: cursor(1),
            events: [],
            resync: null,
            resync_reason: null,
            provenance_current: false,
          }),
        );
        return;
      }
      if (mode === "gap" || mode === "gap-fail") {
        currentModel = "model-gap";
        currentSequence = 3;
        response.end(
          JSON.stringify({
            schema_version: 1,
            cursor: cursor(3),
            events: [],
            resync: { cursor: cursor(3), snapshot: snapshot("model-gap") },
            resync_reason: "history_gap",
            provenance_current: mode !== "gap-fail",
          }),
        );
        return;
      }
      if (mode === "reordered") {
        currentModel = "authoritative";
        currentSequence = 4;
        response.end(
          JSON.stringify({
            schema_version: 1,
            cursor: cursor(4),
            events: [
              { cursor: cursor(3), snapshot: snapshot("later") },
              { cursor: cursor(2), snapshot: snapshot("earlier") },
              { cursor: cursor(2), snapshot: snapshot("duplicate") },
            ],
            resync: null,
            resync_reason: null,
            provenance_current: true,
          }),
        );
        return;
      }
      currentModel = "model-b";
      currentSequence = 2;
      response.end(
        JSON.stringify({
          schema_version: 1,
          cursor: cursor(2),
          events: [{ cursor: cursor(2), snapshot: snapshot("model-b") }],
          resync: null,
          resync_reason: null,
          provenance_current:
            mode !== "provenance" &&
            mode !== "provenance-denied" &&
            mode !== "retry-snapshot",
        }),
      );
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture address");
  return {
    server,
    origin: `http://127.0.0.1:${address.port}`,
    calls,
    waiting,
    release: () => {
      if (held) {
        const send = held;
        held = undefined;
        send();
      }
    },
    setMode: (value: string) => {
      mode = value;
    },
    setModel: (value: string) => {
      currentModel = value;
    },
  };
}

function directory() {
  const dir = mkdtempSync(join(tmpdir(), "console-router-"));
  directories.push(dir);
  return dir;
}

function writeConfig(dir: string, routerOrigin: string, adminProfile?: string) {
  writeFileSync(
    join(dir, "router.json"),
    JSON.stringify({ origin: routerOrigin, credential, adminProfile }),
    { mode: 0o600 },
  );
}

afterEach(async () => {
  for (const server of servers.splice(0))
    if (server.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const dir of directories.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

describe("Router observer", () => {
  it("publishes only the confirmed local admin destination without probing it", async () => {
    const fixture = await upstream();
    const dir = directory();
    let local: string | null = "http://localhost:4173";
    const observer = createRouterObserver(dir, () => local);
    writeConfig(dir, fixture.origin);
    expect((await observer.refresh()).adminDestination).toBeUndefined();
    writeConfig(dir, fixture.origin, "future-admin-profile");
    const unsupported = await observer.refresh();
    expect(unsupported.status).toBe("connected");
    expect(unsupported.adminDestination).toBeUndefined();
    writeConfig(dir, fixture.origin, ROUTER_ADMIN_PROFILE);
    expect(observer.view().adminDestination).toBeUndefined();
    expect(fixture.calls).toHaveLength(2);
    expect((await observer.refresh()).adminDestination).toBe(
      `${fixture.origin}/admin`,
    );
    local = origin; // Same cookie host despite a different port.
    expect(observer.view().adminDestination).toBeUndefined();
    local = null; // Non-local Console listener or browser origin.
    expect(observer.view().adminDestination).toBeUndefined();
    local = "http://localhost:4173";
    fixture.setMode("denied");
    expect((await observer.refresh()).adminDestination).toBeUndefined();
    expect(fixture.calls.map(({ method, url }) => [method, url])).toEqual([
      ["GET", "/observer/v1/snapshot"],
      ["GET", "/observer/v1/snapshot"],
      ["GET", "/observer/v1/snapshot"],
      ["POST", "/observer/v1/replay"],
    ]);
  });

  it("rejects destinations that could escape the local trust boundary", () => {
    const withCredentials = new URL("http://127.0.0.1:9000");
    withCredentials.username = "synthetic-user";
    withCredentials.password = "synthetic-password";
    for (const value of [
      "http://localhost:9000",
      "http://127.1:9000",
      "http://192.168.1.4:9000",
      "https://example.com",
      "http://127.0.0.1:9000/path",
      withCredentials.href.replace(/\/$/, ""),
      "http://127.0.0.1:9000?x=1",
    ]) {
      expect(() => validateRouterOrigin(value)).toThrow();
    }
    expect(validateRouterOrigin("http://127.0.0.1:9000")).toBe(
      "http://127.0.0.1:9000",
    );
    expect(validateRouterOrigin("https://[::1]:9000")).toBe(
      "https://[::1]:9000",
    );
    const dir = directory();
    const unsafe = spawnSync(process.execPath, ["server/main.ts"], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        CONSOLE_STATE_DIR: dir,
        NODE_TLS_REJECT_UNAUTHORIZED: "0",
      },
      encoding: "utf8",
    });
    expect(unsafe.status).not.toBe(0);
    expect(unsafe.stderr).toContain("TLS verification must not be disabled");
  });

  it("keeps opaque replay, explicit gaps, revocation and last-known disconnection honest", async () => {
    const fixture = await upstream();
    const dir = directory();
    writeConfig(dir, fixture.origin);
    const observer = createRouterObserver(dir);
    expect(observer.view().status).toBe("configured");
    expect(observer.view().refreshed_at).toBeNull();
    const initial = await observer.refresh();
    expect(new Date(initial.refreshed_at!).toISOString()).toBe(
      initial.refreshed_at,
    );
    expect(initial.facts?.resources[0]?.identity.model).toBe("model-a");
    expect(initial.facts?.resources[0]?.quotas[0]?.remaining_percent).toBe(50);
    const replayed = await observer.refresh();
    expect(replayed.facts?.resources[0]?.identity.model).toBe("model-b");
    expect(JSON.parse(fixture.calls[1]!.body)).toEqual({ cursor: cursor(1) });
    fixture.setMode("gap-fail");
    const incomplete = await observer.refresh();
    expect(incomplete.status).toBe("disconnected");
    expect(incomplete.refreshed_at).toBe(replayed.refreshed_at);
    expect(incomplete.gap).toContain("Resynchronization is required");
    expect(incomplete.facts?.resources[0]?.identity.model).toBe("model-b");
    fixture.setMode("gap");
    const gap = await observer.refresh();
    expect(gap.gap).toContain("history_gap");
    expect(gap.facts?.resources[0]?.identity.model).toBe("model-gap");
    fixture.setMode("invalid");
    expect((await observer.refresh()).gap).toContain("Replay was rejected");
    fixture.setMode("provenance");
    const provenance = await observer.refresh();
    expect(provenance.facts?.resources[0]?.identity.model).toBe("model-a");
    expect(provenance.gap).toContain("Replay was rejected");
    expect(provenance.gap).toContain(
      "intermediate history may have been omitted",
    );
    expect(fixture.calls.at(-1)?.url).toBe("/observer/v1/snapshot");
    fixture.setMode("reordered");
    expect((await observer.refresh()).gap).toContain("Replay was rejected");
    const freshObserver = createRouterObserver(dir);
    await freshObserver.refresh();
    const reordered = await freshObserver.refresh();
    expect(reordered.facts?.resources[0]?.identity.model).toBe("authoritative");
    expect(reordered.gap).toContain(
      "intermediate history may have been omitted",
    );
    fixture.setMode("denied");
    const denied = await observer.refresh();
    expect(denied.status).toBe("denied");
    expect(denied.facts).toBeNull();
    expect(denied.refreshed_at).toBeNull();
    fixture.setMode("normal");
    expect((await observer.refresh()).status).toBe("connected");
    await new Promise<void>((resolve) => fixture.server.close(() => resolve()));
    const disconnected = await observer.refresh();
    expect(disconnected.status).toBe("disconnected");
    expect(disconnected.last_known).toBe(true);
    expect(disconnected.facts?.resources[0]?.freshness).toBe("stale");
    expect(
      fixture.calls.every((call) => call.auth === `Bearer ${credential}`),
    ).toBe(true);
    expect(
      fixture.calls.every((call) =>
        ["/observer/v1/snapshot", "/observer/v1/replay"].includes(
          call.url ?? "",
        ),
      ),
    ).toBe(true);
    expect(JSON.stringify(disconnected)).not.toContain(credential);
    expect(JSON.stringify(disconnected)).not.toContain("a".repeat(32));
  });

  it("marks earlier history unavailable when rebuilding a disposable observer", async () => {
    const fixture = await upstream();
    const dir = directory();
    writeConfig(dir, fixture.origin);
    const observer = createRouterObserver(dir);
    expect((await observer.refresh()).gap).toContain(
      "Earlier Router progress is unavailable",
    );
    fixture.setMode("gap");
    expect((await observer.refresh()).gap).toContain("history_gap");
    const restored = createRouterObserver(dir);
    const rebuilt = await restored.refresh();
    expect(rebuilt.status).toBe("connected");
    expect(rebuilt.facts?.resources[0]?.identity.model).toBe("model-gap");
    expect(rebuilt.gap).toContain("does not reconstruct history");
    expect(fixture.calls.map((call) => [call.method, call.url])).toEqual([
      ["GET", "/observer/v1/snapshot"],
      ["POST", "/observer/v1/replay"],
      ["GET", "/observer/v1/snapshot"],
    ]);
  });

  it("exercises synthetic semantic replay before bounded retention loss", async () => {
    let sequence = 0;
    let enabled = false;
    const retained: {
      cursor: ReturnType<typeof cursor>;
      snapshot: ReturnType<typeof snapshot>;
    }[] = [];
    const calls: string[] = [];
    const current = () => {
      const value = snapshot();
      value.resources[0]!.enabled = enabled;
      value.resources[0]!.availability = enabled ? "unknown" : "disabled";
      return value;
    };
    const change = (next: boolean) => {
      if (next === enabled) return;
      enabled = next;
      retained.push({ cursor: cursor(++sequence), snapshot: current() });
      if (retained.length > 256) retained.shift();
    };
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        calls.push(`${request.method} ${request.url}`);
        response.setHeader("content-type", "application/json");
        if (request.headers.authorization !== `Bearer ${credential}`) {
          response.writeHead(401).end("{}");
          return;
        }
        if (request.method === "GET") {
          response.end(
            JSON.stringify({
              schema_version: 1,
              cursor: cursor(sequence),
              snapshot: current(),
            }),
          );
          return;
        }
        const previous = JSON.parse(Buffer.concat(chunks).toString()).cursor
          .sequence as number;
        const expired =
          retained.length > 0 && previous < retained[0]!.cursor.sequence - 1;
        response.end(
          JSON.stringify({
            schema_version: 1,
            cursor: cursor(sequence),
            events: expired
              ? []
              : retained.filter((event) => event.cursor.sequence > previous),
            resync: expired
              ? { cursor: cursor(sequence), snapshot: current() }
              : null,
            resync_reason: expired ? "cursor_expired" : null,
            provenance_current: true,
          }),
        );
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing fixture address");
    const routerOrigin = `http://127.0.0.1:${address.port}`;
    const dir = directory();
    writeConfig(dir, routerOrigin);
    const observer = createRouterObserver(dir);
    await observer.refresh();
    change(false);
    expect(sequence).toBe(0);
    change(true);
    change(false);
    expect(sequence).toBe(2);
    const replay = await fetch(`${routerOrigin}/observer/v1/replay`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${credential}`,
      },
      body: JSON.stringify({ cursor: cursor(0) }),
    }).then((response) => response.json());
    expect(
      replay.events.map(
        (event: { cursor: { sequence: number } }) => event.cursor.sequence,
      ),
    ).toEqual([1, 2]);
    expect(replay.resync).toBeNull();
    expect((await observer.refresh()).gap).toContain(
      "intermediate history may have been omitted",
    );
    for (let index = 0; index < 257; index++) change(index % 2 === 0);
    expect(sequence).toBe(259);
    const recovered = await observer.refresh();
    expect(recovered.gap).toContain("cursor_expired");
    expect(recovered.facts?.resources[0]?.enabled).toBe(true);
    expect(calls).toEqual([
      "GET /observer/v1/snapshot",
      "POST /observer/v1/replay",
      "POST /observer/v1/replay",
      "GET /observer/v1/snapshot",
      "POST /observer/v1/replay",
    ]);
  });

  it("fails closed for unsupported versions, redirects, secret echoes and unsafe config files", async () => {
    const fixture = await upstream();
    const dir = directory();
    writeConfig(dir, fixture.origin);
    for (const mode of ["version", "redirect", "echo"]) {
      fixture.setMode(mode);
      const observer = createRouterObserver(dir);
      const result = await observer.refresh();
      expect(result.status).toBe("unsupported");
      expect(result.facts).toBeNull();
      expect(JSON.stringify(result)).not.toContain(credential);
    }
    chmodSync(join(dir, "router.json"), 0o644);
    const observer = createRouterObserver(dir);
    expect(observer.view().status).toBe("configuration_error");
    rmSync(join(dir, "router.json"));
    symlinkSync("/dev/null", join(dir, "router.json"));
    expect(observer.view().status).toBe("configuration_error");
    rmSync(join(dir, "router.json"));
    expect(observer.view().status).toBe("unconfigured");
  });

  it("bounds projected lists and reports omitted entries explicitly", async () => {
    const fixture = await upstream();
    fixture.setMode("large");
    const dir = directory();
    writeConfig(dir, fixture.origin);
    const result = await createRouterObserver(dir).refresh();
    expect(result.status).toBe("connected");
    expect(result.facts?.resource_count).toBe(201);
    expect(result.facts?.resources).toHaveLength(200);
  });

  it("replays a producer cursor without losing its 64-bit sequence", async () => {
    const fixture = await upstream();
    fixture.setMode("large-cursor");
    const dir = directory();
    writeConfig(dir, fixture.origin);
    const observer = createRouterObserver(dir);
    expect((await observer.refresh()).status).toBe("connected");
    expect((await observer.refresh()).status).toBe("connected");
    const replay = fixture.calls.find((call) => call.method === "POST");
    expect(replay?.body).toContain('"sequence":9223372036854775807');
    expect(replay?.body).not.toContain('"sequence":"9223372036854775807"');
  });

  it("marks possible omitted history when an empty stale replay is followed by a changed snapshot", async () => {
    for (const mode of ["provenance-event", "provenance-epoch"]) {
      const fixture = await upstream();
      const dir = directory();
      writeConfig(dir, fixture.origin);
      const observer = createRouterObserver(dir);
      expect((await observer.refresh()).status).toBe("connected");
      fixture.setMode(mode);
      const result = await observer.refresh();
      expect(result.status).toBe("connected");
      expect(result.facts?.resources[0]?.identity.model).toBe("model-after");
      expect(result.gap).toContain(
        "intermediate history may have been omitted",
      );
      expect(fixture.calls.at(-1)?.url).toBe("/observer/v1/snapshot");
    }
  });

  it("keeps large producer quota durations without discarding other facts", async () => {
    for (const [mode, expected] of [
      ["huge-duration", "9223372036854775807"],
      ["extreme-duration", "out_of_display_range"],
    ]) {
      const fixture = await upstream();
      fixture.setMode(mode!);
      const dir = directory();
      writeConfig(dir, fixture.origin);
      const result = await createRouterObserver(dir).refresh();
      expect(result.status).toBe("connected");
      expect(result.facts?.resources[0]?.identity.model).toBe("model-a");
      expect(result.facts?.resources[0]?.quotas[0]?.duration_seconds).toBe(
        expected,
      );
      expect(result.facts?.sources[0]?.source_id).toBe("source-a");
    }
  });

  it("coalesces concurrent refreshes until denial clears old facts", async () => {
    const fixture = await upstream();
    const dir = directory();
    writeConfig(dir, fixture.origin);
    const observer = createRouterObserver(dir);
    expect((await observer.refresh()).status).toBe("connected");
    fixture.setMode("held-denied");
    const first = observer.refresh();
    try {
      await Promise.race([
        fixture.waiting,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Fixture timed out")), 3000),
        ),
      ]);
      const second = observer.refresh();
      let settled = false;
      void second.then(() => {
        settled = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      fixture.release();
      const [one, two] = await Promise.all([first, second]);
      expect(one.status).toBe("denied");
      expect(two.status).toBe("denied");
      expect(one.facts).toBeNull();
      expect(two.facts).toBeNull();
      expect(fixture.calls).toHaveLength(2);
    } finally {
      fixture.release();
    }
  });

  it("retains last-known facts for transient replay and snapshot failures", async () => {
    for (const mode of ["retry-replay", "retry-snapshot"]) {
      const fixture = await upstream();
      const dir = directory();
      writeConfig(dir, fixture.origin);
      const observer = createRouterObserver(dir);
      expect((await observer.refresh()).status).toBe("connected");
      fixture.setMode(mode);
      const unavailable = await observer.refresh();
      expect(unavailable.status).toBe("disconnected");
      expect(unavailable.last_known).toBe(true);
      expect(unavailable.facts?.resources[0]?.identity.model).toBe("model-a");
      fixture.setMode("normal");
      expect((await observer.refresh()).status).toBe("connected");
    }
  });

  it("requires an explicit retry for a changed configuration behind an older request", async () => {
    const oldSource = await upstream();
    const newSource = await upstream();
    newSource.setModel("new-model");
    const dir = directory();
    writeConfig(dir, oldSource.origin);
    const observer = createRouterObserver(dir);
    expect((await observer.refresh()).status).toBe("connected");
    oldSource.setMode("held");
    const oldRefresh = observer.refresh();
    try {
      await Promise.race([
        oldSource.waiting,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Fixture timed out")), 3000),
        ),
      ]);
      writeConfig(dir, newSource.origin);
      await expect(observer.refresh()).rejects.toThrow();
      expect(newSource.calls).toHaveLength(0);
      oldSource.release();
      await oldRefresh;
      expect(newSource.calls).toHaveLength(0);
      const result = await observer.refresh();
      expect(result.status).toBe("connected");
      expect(result.origin).toBe(newSource.origin);
      expect(result.facts?.resources[0]?.identity.model).toBe("new-model");
      expect(newSource.calls.map((call) => [call.method, call.url])).toEqual([
        ["GET", "/observer/v1/snapshot"],
      ]);
    } finally {
      oldSource.release();
    }
  });

  it.each(["removed", "restored", "replaced"])(
    "clears facts on denial and fences old in-flight work when configuration is %s",
    async (change) => {
      const fixture = await upstream();
      const dir = directory();
      writeConfig(dir, fixture.origin);
      const observer = createRouterObserver(dir);
      expect((await observer.refresh()).status).toBe("connected");
      fixture.setMode("provenance-denied");
      const denied = await observer.refresh();
      expect(denied.status).toBe("denied");
      expect(denied.facts).toBeNull();
      fixture.setMode("normal");
      expect((await observer.refresh()).status).toBe("connected");
      fixture.setMode("held");
      const pending = observer.refresh();
      try {
        await Promise.race([
          fixture.waiting,
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("Fixture timed out")), 3000),
          ),
        ]);
        const path = join(dir, "router.json");
        if (change === "replaced") {
          const replacement = join(dir, "replacement.json");
          writeFileSync(replacement, readFileSync(path), { mode: 0o600 });
          renameSync(replacement, path);
        } else {
          rmSync(path);
          expect(observer.view().status).toBe("unconfigured");
          if (change === "restored") writeConfig(dir, fixture.origin);
        }
        const configured = change !== "removed";
        const expected = configured ? "configured" : "unconfigured";
        expect
          .soft(observer.view())
          .toMatchObject({ status: expected, facts: null });
        const callsBeforeReplacementRefresh = fixture.calls.length;
        if (configured) await expect(observer.refresh()).rejects.toThrow();
        fixture.release();
        const result = await pending;
        expect.soft(result.status).toBe(expected);
        expect.soft(result.facts).toBeNull();
        if (configured) {
          expect(fixture.calls).toHaveLength(callsBeforeReplacementRefresh);
          expect((await observer.refresh()).status).toBe("connected");
          expect(
            fixture.calls
              .slice(callsBeforeReplacementRefresh)
              .map(({ method, url }) => [method, url]),
          ).toEqual([["GET", "/observer/v1/snapshot"]]);
        }
      } finally {
        fixture.release();
      }
    },
  );

  it("requires verified TLS for a loopback HTTPS observer", async () => {
    const dir = directory();
    const keyPath = join(dir, "fixture-key.pem");
    const certPath = join(dir, "fixture-cert.pem");
    const generated = spawnSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        keyPath,
        "-out",
        certPath,
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
      ],
      {
        env: { PATH: process.env.PATH ?? "", HOME: dir },
        stdio: "ignore",
      },
    );
    expect(generated.status).toBe(0);
    const server = createHttpsServer(
      { key: readFileSync(keyPath), cert: readFileSync(certPath) },
      (_request, response) => {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            schema_version: 1,
            cursor: cursor(1),
            snapshot: snapshot(),
          }),
        );
      },
    );
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Missing TLS fixture address");
      writeConfig(dir, `https://127.0.0.1:${address.port}`);
      const script =
        'import { createRouterObserver } from "./server/router.ts"; console.log((await createRouterObserver(process.env.TEST_STATE).refresh()).status);';
      const base = { PATH: process.env.PATH ?? "", HOME: dir, TEST_STATE: dir };
      const untrusted = await run(
        process.execPath,
        ["--input-type=module", "-e", script],
        { env: { ...base, NODE_TLS_REJECT_UNAUTHORIZED: "0" }, timeout: 10000 },
      );
      expect(untrusted.stdout.trim()).toBe("disconnected");
      const trusted = await run(
        process.execPath,
        ["--input-type=module", "-e", script],
        { env: { ...base, NODE_EXTRA_CA_CERTS: certPath }, timeout: 10000 },
      );
      expect(trusted.stdout.trim()).toBe("connected");
      expect(trusted.stdout).not.toContain(credential);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("keeps configuration local and requires Console authentication for observer endpoints", async () => {
    const fixture = await upstream();
    const dir = directory();
    const state = openState(dir);
    state.db
      .prepare("INSERT INTO owner (id, password_hash) VALUES (1, ?)")
      .run(await hash(password));
    state.db.close();
    const configured = spawnSync(
      process.execPath,
      ["server/router-cli.ts", "set", fixture.origin],
      {
        env: {
          PATH: process.env.PATH ?? "",
          HOME: dir,
          CONSOLE_STATE_DIR: dir,
        },
        input: credential,
        encoding: "utf8",
      },
    );
    expect(configured.status).toBe(0);
    expect(configured.stdout).not.toContain(credential);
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
    try {
      expect(
        (await app.inject({ method: "GET", url: "/api/router", headers }))
          .statusCode,
      ).toBe(401);
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/router/refresh",
            headers,
            payload: {},
          })
        ).statusCode,
      ).toBe(401);
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/router/refresh",
            headers: { ...headers, cookie, origin: "https://attacker.example" },
            payload: {},
          })
        ).statusCode,
      ).toBe(403);
      const response = await app.inject({
        method: "POST",
        url: "/api/router/refresh",
        headers: { ...headers, cookie },
        payload: {},
      });
      expect(response.statusCode).toBe(200);
      expect(response.json().status).toBe("connected");
      expect(response.body).not.toContain(credential);
      expect(response.body).not.toContain("a".repeat(32));
    } finally {
      await app.close();
    }
    const cleared = spawnSync(
      process.execPath,
      ["server/router-cli.ts", "clear"],
      {
        env: {
          PATH: process.env.PATH ?? "",
          HOME: dir,
          CONSOLE_STATE_DIR: dir,
        },
        encoding: "utf8",
      },
    );
    expect(cleared.status).toBe(0);
    expect(cleared.stdout).not.toContain(credential);
    expect(createRouterObserver(dir).view().status).toBe("unconfigured");
  });

  it("saves only current, authorized local observer settings and verifies only on refresh", async () => {
    const router = await upstream();
    const dir = directory();
    const state = openState(dir);
    state.db
      .prepare("INSERT INTO owner (id, password_hash) VALUES (1, ?)")
      .run(await hash(password));
    state.db.close();
    const app = await createApp({ stateDirectory: dir, origin });
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      expect(login.statusCode).toBe(200);
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const auth = { ...headers, cookie };
      const payload = { origin: router.origin, credential, revision: "" };
      const save = (
        input = payload,
        requestHeaders: Record<string, string> = auth,
      ) =>
        app.inject({
          method: "POST",
          url: "/api/router/settings",
          headers: requestHeaders,
          payload: input,
        });
      const read = () =>
        app.inject({ method: "GET", url: "/api/router", headers: auth });
      expect((await save()).statusCode).toBe(403); // No local listener yet.
      await app.listen({ host: "127.0.0.1", port: 0 });
      expect((await save(payload, headers)).statusCode).toBe(401);
      expect(
        (
          await save(payload, {
            host: headers.host,
            cookie,
            "content-type": "application/json",
          })
        ).statusCode,
      ).toBe(403);
      expect(
        (await save(payload, { ...auth, origin: "https://different.example" }))
          .statusCode,
      ).toBe(403);
      expect(
        (await save(payload, { ...auth, host: "other.example" })).statusCode,
      ).toBe(403);
      expect(
        (await save(payload, { ...auth, "sec-fetch-site": "same-site" }))
          .statusCode,
      ).toBe(403);
      for (const invalid of [
        { ...payload, origin: "http://localhost:1234" },
        { ...payload, origin: `${router.origin}/admin` },
        { ...payload, credential: "invalid credential" },
        { ...payload, credential: "x".repeat(4097) },
        { ...payload, adminProfile: ROUTER_ADMIN_PROFILE },
      ]) {
        const rejected = await save(invalid);
        expect(rejected.statusCode).toBe(400);
        expect(rejected.body).not.toContain(credential);
      }
      const initialRevision = (await read()).json().settingsRevision;
      expect(initialRevision).toBe("");
      const saved = await save();
      expect(saved.statusCode).toBe(204);
      expect(saved.body).toBe("");
      expect(router.calls).toHaveLength(0);
      const file = join(dir, "router.json");
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
        origin: router.origin,
        credential,
      });
      const current = await read();
      expect(current.json()).toMatchObject({
        status: "configured",
        facts: null,
        origin: router.origin,
      });
      expect(current.body).not.toContain(credential);
      expect((await save()).statusCode).toBe(409);
      router.setMode("denied");
      const refresh = () =>
        app.inject({
          method: "POST",
          url: "/api/router/refresh",
          headers: auth,
          payload: {},
        });
      expect((await refresh()).json().status).toBe("denied");
      router.setMode("normal");
      expect((await refresh()).json().status).toBe("connected");
      expect((await read()).json().adminDestination).toBeUndefined();
      expect(
        router.calls.map(({ method, url, auth }) => [method, url, auth]),
      ).toEqual([
        ["GET", "/observer/v1/snapshot", `Bearer ${credential}`],
        ["GET", "/observer/v1/snapshot", `Bearer ${credential}`],
      ]);
      writeConfig(dir, router.origin, ROUTER_ADMIN_PROFILE);
      expect(
        (await save({ ...payload, revision: current.json().settingsRevision }))
          .statusCode,
      ).toBe(409);
      expect(
        (
          await save({
            ...payload,
            revision: (await read()).json().settingsRevision,
          })
        ).statusCode,
      ).toBe(204);
      expect((await read()).json()).toMatchObject({
        status: "configured",
        facts: null,
      });
      expect(JSON.parse(readFileSync(file, "utf8"))).not.toHaveProperty(
        "adminProfile",
      );
      const cleared = spawnSync(
        process.execPath,
        ["server/router-cli.ts", "clear"],
        {
          env: { HOME: dir, CONSOLE_STATE_DIR: dir },
          encoding: "utf8",
          timeout: 5000,
        },
      );
      expect(cleared.status).toBe(0);
      expect(existsSync(file)).toBe(false);
      const unconfigured = (await read()).json();
      expect(unconfigured.status).toBe("unconfigured");
      expect(unconfigured.settingsRevision).toMatch(/^[a-f0-9]{64}$/);
      expect(
        (await save({ ...payload, revision: initialRevision })).statusCode,
      ).toBe(409);
      expect(existsSync(file)).toBe(false);
      await app.inject({
        method: "POST",
        url: "/api/logout",
        headers: auth,
        payload: {},
      });
      expect((await save()).statusCode).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("keeps Router usable when a connected Kernel read fails", async () => {
    const fixture = await upstream();
    const dir = directory();
    const state = openState(dir);
    state.db
      .prepare("INSERT INTO owner (id, password_hash) VALUES (1, ?)")
      .run(await hash(password));
    state.db.close();
    writeConfig(dir, fixture.origin);
    const app = await createApp({
      stateDirectory: dir,
      origin,
      kernelOwner: {
        scope: "synthetic",
        readProposal: async () => {
          throw new Error("synthetic Kernel failure");
        },
        close: () => {},
      },
    });
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      const kernel = await app.inject({
        method: "GET",
        url: "/api/kernel/owner",
        headers: { ...headers, cookie },
      });
      expect(kernel.json()).toEqual({ status: "disconnected", actions: [] });
      const router = await app.inject({
        method: "POST",
        url: "/api/router/refresh",
        headers: { ...headers, cookie },
        payload: {},
      });
      expect(router.json().status).toBe("connected");
      expect(router.json().facts.resources[0].identity.model).toBe("model-a");
      expect(router.body).not.toContain(credential);
    } finally {
      await app.close();
    }
  });

  it("rejects a non-regular config on passive reconciliation without blocking Console", async () => {
    const fixture = await upstream();
    const dir = directory();
    writeConfig(dir, fixture.origin);
    const state = openState(dir);
    state.db
      .prepare("INSERT INTO owner (id, password_hash) VALUES (1, ?)")
      .run(await hash(password));
    state.db.close();
    // Isolate the synchronous file open so the regression fails by a bounded
    // child timeout, not by locking up the test runner or the fixture server.
    const script = `
      import { execFileSync } from "node:child_process";
      import { renameSync } from "node:fs";
      import { join } from "node:path";
      import { createApp } from "./server/app.ts";
      import assert from "node:assert/strict";
      const [dir, origin, password] = process.argv.slice(1);
      const app = await createApp({ stateDirectory: dir, origin });
      try {
        const headers = { host: new URL(origin).host, origin };
        const post = (url, payload) => app.inject({ method: "POST", url, headers, payload });
        const login = await post("/api/login", { password });
        assert.equal(login.statusCode, 200);
        headers.cookie = String(login.headers["set-cookie"]).split(";")[0];
        assert.equal((await post("/api/router/refresh", {})).json().status, "connected");
        const fifo = join(dir, "replacement");
        execFileSync("mkfifo", ["-m", "600", fifo]);
        renameSync(fifo, join(dir, "router.json"));
        const response = await app.inject({ method: "GET", url: "/api/router", headers });
        assert.equal(response.json().status, "configuration_error");
        assert.equal(response.json().facts, null);
        assert.equal(response.headers["set-cookie"], undefined);
        const session = await app.inject({ method: "GET", url: "/api/kernel/session-check", headers });
        assert.equal(session.json().authenticated, true);
        assert.equal((await post("/api/logout", {})).statusCode, 200);
      } finally { await app.close(); }
    `;
    await run(
      process.execPath,
      ["--input-type=module", "-e", script, dir, origin, password],
      {
        env: { PATH: process.env.PATH ?? "", HOME: dir, TMPDIR: dir },
        timeout: 4000,
        killSignal: "SIGKILL",
      },
    );
    expect(fixture.calls.map(({ method, url }) => [method, url])).toEqual([
      ["GET", "/observer/v1/snapshot"],
    ]);
  });

  it("does not return an in-flight observation or queue replacement work across logout", async () => {
    const fixture = await upstream();
    const replacement = await upstream();
    const dir = directory();
    const state = openState(dir);
    state.db
      .prepare("INSERT INTO owner (id, password_hash) VALUES (1, ?)")
      .run(await hash(password));
    state.db.close();
    writeConfig(dir, fixture.origin);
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
    let admit!: () => void;
    const arrived = new Promise<void>((resolve) => {
      admit = resolve;
    });
    let refreshes = 0;
    app.addHook("preHandler", async (request) => {
      if (request.url === "/api/router/refresh" && ++refreshes === 3)
        setImmediate(admit);
    });
    try {
      const login = await app.inject({
        method: "POST",
        url: "/api/login",
        headers,
        payload: { password },
      });
      const cookie = String(login.headers["set-cookie"]).split(";")[0]!;
      expect(
        (
          await app.inject({
            method: "POST",
            url: "/api/router/refresh",
            headers: { ...headers, cookie },
            payload: {},
          })
        ).statusCode,
      ).toBe(200);
      fixture.setMode("held");
      const pending = app.inject({
        method: "POST",
        url: "/api/router/refresh",
        headers: { ...headers, cookie },
        payload: {},
      });
      await Promise.race([
        fixture.waiting,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("Fixture timed out")), 3000),
        ),
      ]);
      writeConfig(dir, replacement.origin);
      const contended = app.inject({
        method: "POST",
        url: "/api/router/refresh",
        headers: { ...headers, cookie },
        payload: {},
      });
      await arrived;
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
      fixture.release();
      const result = await pending;
      expect.soft((await contended).statusCode).toBe(503);
      expect(replacement.calls).toHaveLength(0);
      expect(result.statusCode).toBe(401);
      expect(result.body).not.toContain("model-a");
    } finally {
      fixture.release();
      await app.close();
    }
  });
});
