import { createServer } from "node:http";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { completionExtractor } from "../server/project-kilo-plugin.ts";
import { replacePrivateJson } from "../server/project-kilo-files.ts";
import {
  credentialsPath,
  inspectProjectExecution,
  runDirectory,
} from "../server/project-execution.ts";
import { writeRouterConfig } from "../server/router-config.ts";

const id = (character: string) => `chatcmpl-${character.repeat(32)}`;
const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

it("keeps independent stream IDs for a tool call and its continuation, not failed or partial streams", () => {
  const record = vi.fn();
  const factory = completionExtractor(record);
  const tool = factory.createStreamExtractor();
  const next = factory.createStreamExtractor();
  const partial = factory.createStreamExtractor();
  const failed = factory.createStreamExtractor();
  const mixed = factory.createStreamExtractor();
  const frame = (requestId: string, reason: string | null) => ({
    id: requestId,
    choices: [{ finish_reason: reason }],
  });
  tool.processChunk(frame(id("a"), null));
  partial.processChunk(frame(id("c"), null));
  failed.processChunk(frame(id("d"), "stop"));
  failed.processChunk({ error: { message: "synthetic failure" } });
  mixed.processChunk(frame(id("e"), null));
  mixed.processChunk(frame(id("f"), "stop"));
  next.processChunk(frame(id("b"), "stop"));
  tool.processChunk(frame(id("a"), "tool_calls"));
  expect(record).not.toHaveBeenCalled();
  expect(tool.buildMetadata()).toEqual({});
  next.buildMetadata();
  partial.buildMetadata();
  failed.buildMetadata();
  mixed.buildMetadata();
  expect(record.mock.calls).toEqual([[id("a")], [id("b")]]);
});

it("looks up only captured launch IDs with a separate key, and never substitutes recent or mismatched executions", async () => {
  const root = mkdtempSync(join(tmpdir(), "console-project-test-"));
  directories.push(root);
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const set = (name: string, value: unknown) =>
    db
      .prepare("INSERT OR REPLACE INTO settings VALUES (?, ?)")
      .run(name, JSON.stringify(value));
  const revision = "a".repeat(32);
  const grant = "b".repeat(32);
  const launch = "c".repeat(32);
  const observer = "synthetic-execution-observer";
  const inference = "synthetic-inference-client";
  const target = {
    resource_id: "resource",
    provider: "strata",
    model: "actual-backend",
    variant: "unconfigured",
  };
  const seen: unknown[] = [];
  const profile = {
    repository: "example/project",
    model: "selected-logical",
    revision,
  };
  let onRequest: (() => void) | undefined;
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const part of req) text += part;
    const body = JSON.parse(text);
    seen.push([req.method, req.url, req.headers.authorization, body]);
    onRequest?.();
    if (body.request_id === id("c")) return res.writeHead(404).end();
    if (body.request_id === id("d")) return res.writeHead(401).end();
    if (body.request_id === id("e"))
      return res.writeHead(307, { location: "/unexpected" }).end();
    return res.writeHead(200).end(
      JSON.stringify({
        schema_version: 1,
        request_id: body.request_id === id("b") ? id("a") : body.request_id,
        executed_target: { ...target, debug: "not public" },
        prompt: "not public",
      }),
    );
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    const addr = server.address();
    if (!addr || typeof addr === "string")
      throw new Error("Missing fixture address");
    const origin = `http://127.0.0.1:${addr.port}`;
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "no_profile",
    });
    set("project_profile_v1", profile);
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "no_credentials",
    });
    writeRouterConfig(root, origin, "synthetic-inventory-observer");
    replacePrivateJson(credentialsPath(root), {
      revision: grant,
      inference,
      observer,
      origin,
    });
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "no_launch",
    });
    set("project_launch_v1", {
      id: launch,
      profile: revision,
      credentials: grant,
    });
    const dir = runDirectory(root, launch);
    mkdirSync(dir, { mode: 0o700 });
    expect(await inspectProjectExecution(root, db)).toMatchObject({
      status: "checked",
      requests: [],
    });
    const receipt = join(dir, "ids.json");
    const ids = ["a", "b", "c", "d", "e"].map(id);
    replacePrivateJson(receipt, ids);
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "checked",
      selected: { repository: profile.repository, model: profile.model },
      requests: [
        { status: "confirmed", target },
        { status: "unavailable" },
        { status: "unverified" },
        { status: "denied" },
        { status: "unavailable" },
      ],
    });
    expect(seen).toHaveLength(ids.length);
    for (const requestId of ids)
      expect(seen).toContainEqual([
        "POST",
        "/observer/v1/execution",
        `Bearer ${observer}`,
        { request_id: requestId },
      ]);
    onRequest = () =>
      set("project_profile_v1", { ...profile, revision: "d".repeat(32) });
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "changed",
    });
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "no_launch",
    });
    set("project_profile_v1", profile);
    rmSync(receipt);
    symlinkSync(credentialsPath(root), receipt);
    const count = seen.length;
    await expect(inspectProjectExecution(root, db)).rejects.toThrow();
    expect(seen).toHaveLength(count);
  } finally {
    db.close();
    await new Promise<void>((done) => server.close(() => done()));
  }
});
