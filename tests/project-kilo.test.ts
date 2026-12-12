import { createServer } from "node:http";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import {
  completionExtractor,
  projectKiloPlugin,
  providerId,
} from "../server/project-kilo-plugin.ts";
import {
  privateFileRevision,
  projectReadExclusions,
  replacePrivateJson,
} from "../server/project-kilo-files.ts";
import {
  credentialsPath,
  inspectProjectExecution,
  readProjectCredentials,
  readProjectLaunch,
  runDirectory,
  settleProjectLaunch,
  stageProjectLaunch,
} from "../server/project-execution.ts";
import {
  clearRouterConfig,
  readRouterConfig,
  writeRouterConfig,
} from "../server/router-config.ts";
import { openState } from "../server/state.ts";

const id = (character: string) => `chatcmpl-${character.repeat(32)}`;
const entry = (
  requestId: string,
  kind: "interactive" | "tool_continuation" = "interactive",
) => ({ id: requestId, kind });
const discovery = (
  shadowed = false,
  efforts: unknown = [],
  model = "exact-model",
) =>
  Response.json({
    object: "list",
    data: [
      {
        id: model,
        object: "model",
        x_scarcity_router: shadowed
          ? { kind: "routing_alias", logical_model_shadowed: true }
          : {
              kind: "logical_model",
              schema_version: 2,
              reasoning_efforts: efforts,
            },
      },
    ],
  });
const directories: string[] = [];
const nativeContext = (directory: string, active: () => object) => ({
  directory,
  client: { config: { get: async () => ({ data: active() }) } },
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const dir of directories.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

it.each([
  [
    true,
    7,
    "(Output capped at 50 KB. Showing lines 5-6. Use offset=7 to continue.)",
  ],
  [true, 8, "(Showing lines 5-6 of 8. Use offset=7 to continue.)"],
  [false, 6, "(End of file - total 6 lines)"],
])(
  "keeps the exact native read when truncated=%s and scanned count=%i",
  async (truncated, totalLines, footer) => {
    const hook = await projectKiloPlugin().server();
    const output = `<path>/synthetic/sample.txt</path>\n<type>file</type>\n<content>\n5: approved text\n6: literal </content> is still part of the read\n\n${footer}\n</content>`;
    const read = {
      title: "sample.txt",
      output: `${output}\n\n<system-reminder>\nSynthetic contextual instructions.\n</system-reminder>`,
      metadata: {
        loaded: ["/synthetic/other-file"],
        display: {
          type: "file",
          path: "/synthetic/sample.txt",
          text: "approved text\nliteral </content> is still part of the read",
          lineStart: 5,
          lineEnd: 6,
          totalLines,
          truncated,
        },
      },
    };
    const unknown = { ...read, output: "Unknown native file output" };
    await hook["tool.execute.after"]({ tool: "read" }, unknown);
    expect(unknown.output).toBe("Could not isolate the approved read result.");
    await hook["tool.execute.after"]({ tool: "read" }, read);
    expect(read.output).toBe(output);
    expect(read.metadata.loaded).toEqual([]);
    await hook["tool.execute.after"]({ tool: "read" }, read);
    expect(read.output).toBe(output);
  },
);

it("keeps approved binary reads and withholds unknown native results", async () => {
  const hook = await projectKiloPlugin().server();
  const binary = {
    title: "sample.pdf",
    output: "PDF read successfully",
    metadata: { loaded: ["/synthetic/other-file"] },
    attachments: [
      {
        type: "file",
        mime: "application/pdf",
        url: "data:application/pdf;base64,ABC",
      },
    ],
  };
  await hook["tool.execute.after"]({ tool: "read" }, binary);
  expect(binary.metadata.loaded).toEqual([]);
  expect(binary.attachments).toHaveLength(1);
  const unknown = { ...binary, output: "unknown native shape", metadata: {} };
  await hook["tool.execute.after"]({ tool: "read" }, unknown);
  expect(unknown).toEqual({
    title: "Read result withheld",
    output: "Could not isolate the approved read result.",
    metadata: {},
  });
});

it("keeps the Router provider disabled when imported Kilo instructions cannot be cleared", async () => {
  const config = {
    instructions: ["/synthetic/checkout/.kilocoderules"],
    instruction_origins: { "/synthetic/checkout/.kilocoderules": {} },
    provider: { [providerId]: {} },
  };
  Object.defineProperty(config, "instruction_origins", { configurable: false });
  const readKey = vi.fn(async () => "synthetic-inference-client");
  const hook = await projectKiloPlugin(readKey).server();
  await expect(hook.config(config)).rejects.toThrow(TypeError);
  expect(config.provider[providerId]).toBeUndefined();
  expect(readKey).not.toHaveBeenCalled();
});

it("keeps the complete native read policy ordered in each offered mode", async () => {
  const root = mkdtempSync(join(tmpdir(), "console-project-read-policy-"));
  directories.push(root);
  const file = join(root, ".kilocodeignore");
  writeFileSync(file, "*\nfixture/*\n!fixture/sample.txt\n");
  const origin = "http://127.0.0.1:9321";
  const connection = join(root, "router.json");
  const pair = credentialsPath(root);
  const input = join(root, "launch.json");
  writeRouterConfig(root, origin, "synthetic-inventory-observer");
  replacePrivateJson(pair, {});
  replacePrivateJson(input, {
    workspace: root,
    exclusions: projectReadExclusions(root),
    origin,
    model: "exact-model",
    receipt: join(root, "ids.json"),
    connection: { path: connection, revision: privateFileRevision(connection) },
    pair: { path: pair, revision: privateFileRevision(pair) },
  });
  vi.stubEnv("CONSOLE_KILO_INPUT", input);
  const unavailable = { provider: { [providerId]: {} } };
  const readKey = vi.fn(async () => "synthetic-inference-client");
  const plugin = projectKiloPlugin(readKey);
  await expect(
    (await plugin.server(nativeContext(root, () => unavailable))).config(
      unavailable,
    ),
  ).rejects.toThrow("Unavailable native Kilo read exclusion policy");
  expect(unavailable.provider[providerId]).toBeUndefined();
  expect(readKey).not.toHaveBeenCalled();

  const config = {
    permission: {
      read: { "*": "deny", "fixture/*": "deny", "fixture/sample.txt": "allow" },
      "*": "deny",
      edit: "deny",
    } as Record<string, unknown>,
  };
  const hook = await plugin.server(nativeContext(root, () => config));
  await hook.config(config);
  const expected = [
    ["*", "deny"],
    ["fixture/*", "deny"],
    ["fixture/sample.txt", "ask"],
  ];
  expect(Object.keys(config.permission)[0]).toBe("*");
  expect(Object.entries(config.permission.read as object)).toEqual(expected);
  expect(config.permission.edit).toBe("deny");
  expect(config.permission.external_directory).toBe("deny");
  expect(config.permission.grep).toBe("deny");
  expect(config.permission.glob).toBe("ask");
  expect(config).toHaveProperty(
    "agent.plan.permission.read",
    Object.fromEntries(expected),
  );
  expect(config).toHaveProperty(
    "agent.ask.permission.read",
    Object.fromEntries(expected),
  );
  writeFileSync(file, "# Changed during startup\n");
  await expect(hook.config(config)).rejects.toThrow(
    "Kilo read exclusions changed",
  );
  expect(config).not.toHaveProperty(`provider.${providerId}`);
});

it.each(["connection", "pair", "clear"])(
  "stops new requests from an open Kilo provider after %s changes",
  async (change) => {
    const root = mkdtempSync(join(tmpdir(), "console-project-provider-"));
    directories.push(root);
    const origin = "http://127.0.0.1:9321";
    const connection = join(root, "router.json");
    const pair = credentialsPath(root);
    const input = join(root, "launch.json");
    writeRouterConfig(root, origin, "synthetic-inventory-observer");
    replacePrivateJson(pair, { fixture: true });
    replacePrivateJson(input, {
      workspace: root,
      exclusions: projectReadExclusions(root),
      origin,
      model: "exact-model",
      receipt: join(root, "ids.json"),
      connection: {
        path: connection,
        revision: privateFileRevision(connection),
      },
      pair: { path: pair, revision: privateFileRevision(pair) },
    });
    vi.stubEnv("CONSOLE_KILO_INPUT", input);
    const transport = vi.fn(async (url: string) =>
      url.endsWith("/models")
        ? discovery()
        : new Response(null, { status: 200 }),
    );
    vi.stubGlobal("fetch", transport);
    const readKey = vi.fn(async () => "synthetic-inference-client");
    const plugin = projectKiloPlugin(readKey);
    const rule = "/synthetic/checkout/.kilo/rules/example.md";
    const config = {
      instructions: [rule],
      instruction_origins: { [rule]: { trusted: false, source: rule } },
      provider: {} as Record<string, unknown>,
    };
    const failed = projectKiloPlugin(async () => {
      throw new Error("Synthetic missing inference input");
    });
    const context = nativeContext(root, () => config);
    await expect((await failed.server(context)).config(config)).rejects.toThrow(
      "Synthetic missing inference input",
    );
    expect(config.provider?.[providerId]).toBeUndefined();
    expect(transport).not.toHaveBeenCalled();
    // Test successful initialization with the post-migration config too.
    config.instructions = [rule];
    config.instruction_origins = { [rule]: { trusted: false, source: rule } };
    await (await plugin.server(context)).config(config);
    expect(config.instructions).toEqual([]);
    expect(config).not.toHaveProperty("instruction_origins");
    expect(config).toHaveProperty("agent", {
      plan: { permission: { read: { "*": "ask" }, glob: "ask", grep: "deny" } },
      ask: { permission: { read: { "*": "ask" }, glob: "ask", grep: "deny" } },
      title: { disable: true },
    });
    await (await plugin.server(context)).config(config);
    expect(readKey).toHaveBeenCalledOnce();
    const { options } = config.provider![providerId] as {
      options: { fetch: typeof fetch };
    };
    const send = () =>
      options.fetch(`${origin}/v1/chat/completions`, {
        method: "POST",
        body: JSON.stringify({ model: "exact-model", stream: true }),
      });
    expect((await send()).ok).toBe(true);
    expect(transport.mock.calls.map(([url]) => url)).toEqual([
      `${origin}/v1/models`,
      `${origin}/v1/chat/completions`,
    ]);
    if (change === "connection")
      writeRouterConfig(root, origin, "synthetic-inventory-observer");
    if (change === "pair") replacePrivateJson(pair, { fixture: true });
    if (change === "clear")
      replacePrivateJson(pair, { revision: "a".repeat(32), cleared: true });
    await expect(send()).rejects.toThrow(
      "Project Router connection or keys changed",
    );
    expect(transport).toHaveBeenCalledTimes(2);
  },
);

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

it("keeps interactive wire receipts separate from titles and checks explicit Router effort on every completion", async () => {
  const root = mkdtempSync(join(tmpdir(), "console-project-attribution-"));
  directories.push(root);
  const origin = "http://127.0.0.1:9321";
  const connection = join(root, "router.json");
  const pair = credentialsPath(root);
  const input = join(root, "launch.json");
  const receipt = join(root, "ids.json");
  writeRouterConfig(root, origin, "synthetic-inventory-observer");
  replacePrivateJson(pair, {});
  const manifest = {
    workspace: root,
    exclusions: projectReadExclusions(root),
    origin,
    model: "gpt-5-synthetic",
    receipt,
    connection: { path: connection, revision: privateFileRevision(connection) },
    pair: { path: pair, revision: privateFileRevision(pair) },
  };
  replacePrivateJson(input, manifest);
  vi.stubEnv("CONSOLE_KILO_INPUT", input);
  const invocation = {
    agent: "build",
    sessionID: "synthetic-session",
    message: {
      role: "user" as const,
      id: "current",
      sessionID: "synthetic-session",
    },
    model: { providerID: providerId, limit: { output: 0 } },
  };
  const config: {
    provider?: Record<string, unknown>;
    permission?: Record<string, unknown>;
  } = {};
  let live: object = config;
  const hook = await projectKiloPlugin(
    async () => "synthetic-inference-client",
  ).server(nativeContext(root, () => live));
  const explicit = {
    maxOutputTokens: 32000,
    options: { reasoningEffort: "medium" },
  };
  await hook["chat.params"](
    { ...invocation, model: { ...invocation.model, limit: { output: 32000 } } },
    explicit,
  );
  expect(explicit.maxOutputTokens).toBe(32000);
  expect(explicit.options).not.toHaveProperty("reasoningEffort");
  const unrelated = {
    maxOutputTokens: 32000,
    options: { reasoningEffort: "medium" },
  };
  await hook["chat.params"](
    { ...invocation, model: { ...invocation.model, providerID: "unrelated" } },
    unrelated,
  );
  expect(unrelated).toEqual({
    maxOutputTokens: 32000,
    options: { reasoningEffort: "medium" },
  });
  await hook.config(config);
  const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
  const requests: Record<string, unknown>[] = [];
  let shadowed = true;
  let efforts: unknown = ["high"];
  let holdDiscovery: (() => Promise<void>) | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      expect(new Headers(init.headers).has("x-console-kilo-purpose")).toBe(
        false,
      );
      if (url === `${origin}/v1/models`) {
        expect(init.method).toBe("GET");
        expect(init.redirect).toBe("error");
        expect(new Headers(init.headers).get("authorization")).toBe(
          "Bearer synthetic-inference-client",
        );
        await holdDiscovery?.();
        return discovery(shadowed, efforts, manifest.model);
      }
      requests.push(JSON.parse(String(init.body)));
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streams.push(controller);
          },
        }),
        {
          headers: { "content-type": "text/event-stream" },
        },
      );
    }),
  );
  const user = { headers: {} };
  const title = { headers: {} };
  const toolTurn = { ...invocation.message };
  const continuedHeaders = { headers: {} };
  const transform = hook["experimental.chat.messages.transform"];
  const toolHistory = {
    info: {
      id: "tool-response",
      role: "assistant" as const,
      sessionID: invocation.sessionID,
      parentID: toolTurn.id,
    },
    parts: [
      {
        type: "tool",
        state: { status: "completed", attachments: [{ mime: "image/png" }] },
      },
    ],
  };
  await transform(
    {},
    { messages: [{ info: toolTurn, parts: [] }, toolHistory] },
  );
  const oldUser = { ...invocation.message, id: "previous" };
  await transform(
    {},
    {
      messages: [
        { info: oldUser, parts: [] },
        { ...toolHistory, info: { ...toolHistory.info, parentID: oldUser.id } },
        { info: invocation.message, parts: [] },
      ],
    },
  );
  await hook["chat.headers"](
    { ...invocation, message: toolTurn },
    continuedHeaders,
  );
  await hook["chat.headers"](invocation, user);
  await hook["chat.headers"]({ ...invocation, agent: "title" }, title);
  const unknown = { headers: {} };
  await hook["chat.headers"](
    { ...invocation, message: { ...toolTurn } },
    unknown,
  );
  expect(unknown.headers).toEqual({});
  const send = async (
    headers: HeadersInit,
    role: string,
    wireEffort?: string,
  ) => {
    // Model the pinned Kilo transform's default and SDK's option mapping.
    const params = {
      maxOutputTokens: 32000,
      options: { reasoningEffort: "medium", store: false },
    };
    await hook["chat.params"](invocation, params);
    expect(params.maxOutputTokens).toBeUndefined();
    expect(params.options).toEqual({ store: false });
    const { options } = config.provider![providerId] as {
      options: { fetch: typeof fetch };
    };
    return options.fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: manifest.model,
        stream: true,
        reasoning_effort: wireEffort ?? params.options.reasoningEffort,
        messages: [
          {
            role: "system",
            content: "system",
            cache_control: { type: "ephemeral" },
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "cache_control",
                cache_control: { type: "ephemeral" },
              },
            ],
          },
          {
            role: "assistant",
            reasoning_content: "synthetic reasoning",
            tool_calls: [
              {
                type: "function",
                id: "call_synthetic",
                function: {
                  name: "read",
                  arguments: '{"cache_control":"literal"}',
                },
                cache_control: { type: "ephemeral" },
              },
            ],
          },
          {
            role: "tool",
            content: "latest",
            cache_control: { type: "ephemeral" },
          },
          ...(role === "user"
            ? [{ role, content: "Attached image(s) from tool result:" }]
            : []),
        ],
      }),
    });
  };
  await expect(send(user.headers, "user")).rejects.toThrow(
    "Select a non-alias model",
  );
  expect(streams).toHaveLength(0);
  shadowed = false;
  await expect(send(user.headers, "user")).rejects.toThrow(
    "values advertised by Router: high",
  );
  replacePrivateJson(input, { ...manifest, reasoningEffort: "low" });
  await hook.config(config);
  await expect(send(user.headers, "user")).rejects.toThrow(
    "values advertised by Router: high",
  );
  expect(streams).toHaveLength(0);
  replacePrivateJson(input, { ...manifest, reasoningEffort: "high" });
  await hook.config(config);
  efforts = "high";
  await expect(send(user.headers, "user")).rejects.toThrow(
    "valid reasoning effort options",
  );
  efforts = ["high"];
  live = { ...config, permission: { read: "deny" } };
  await expect(send(user.headers, "user")).rejects.toThrow(
    "Kilo read policy changed",
  );
  expect(streams).toHaveLength(0);
  live = config;
  await expect(send(user.headers, "tool", "medium")).rejects.toThrow(
    "does not match the explicitly selected reasoning effort",
  );
  const interactive = (await send(user.headers, "user")).text();
  const ancillary = (await send(title.headers, "user")).text();
  const continued = (await send(continuedHeaders.headers, "user")).text();
  expect(requests.map((request) => request.reasoning_effort)).toEqual([
    "high",
    "high",
    "high",
  ]);
  expect(requests[2]).toEqual({
    model: manifest.model,
    stream: true,
    reasoning_effort: "high",
    messages: [
      { role: "system", content: "system" },
      { role: "user", content: [{ type: "text", text: "cache_control" }] },
      {
        role: "assistant",
        reasoning_content: "synthetic reasoning",
        tool_calls: [
          {
            type: "function",
            id: "call_synthetic",
            function: {
              name: "read",
              arguments: '{"cache_control":"literal"}',
            },
          },
        ],
      },
      { role: "tool", content: "latest" },
      { role: "user", content: "Attached image(s) from tool result:" },
    ],
  });
  efforts = ["medium"];
  await expect(send(user.headers, "tool")).rejects.toThrow(
    "values advertised by Router: medium",
  );
  shadowed = true;
  await expect(send(user.headers, "tool")).rejects.toThrow(
    "Select a non-alias model",
  );
  expect(streams).toHaveLength(3);
  const wire = (requestId: string) =>
    `data: ${JSON.stringify({ id: requestId, choices: [{ finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`;
  const finish = (index: number, requestId: string) => {
    const text = wire(requestId);
    streams[index]!.enqueue(new TextEncoder().encode(text.slice(0, 17)));
    streams[index]!.enqueue(new TextEncoder().encode(text.slice(17)));
    streams[index]!.close();
  };
  finish(1, id("b"));
  expect(await ancillary).toBe(wire(id("b")));
  expect(existsSync(receipt)).toBe(false);
  finish(2, id("c"));
  expect(await continued).toBe(wire(id("c")));
  finish(0, id("a"));
  expect(await interactive).toBe(wire(id("a")));
  expect(JSON.parse(readFileSync(receipt, "utf8"))).toEqual([
    entry(id("c"), "tool_continuation"),
    entry(id("a")),
  ]);

  shadowed = false;
  efforts = ["high"];
  const gate = () => {
    let open!: () => void;
    const ready = new Promise<void>((resolve) => {
      open = resolve;
    });
    return { open, ready };
  };
  for (const [change, error] of [
    [
      () => {
        live = { ...config, permission: { read: "deny" } };
      },
      "Kilo read policy changed",
    ],
    [
      () => writeFileSync(join(root, ".kilocodeignore"), "fixture.txt\n"),
      "Kilo read exclusions changed",
    ],
  ] as const) {
    live = config;
    const entered = gate();
    const release = gate();
    holdDiscovery = () => {
      entered.open();
      return release.ready;
    };
    const request = send(continuedHeaders.headers, "tool");
    const rejected = expect(request).rejects.toThrow(error);
    await Promise.race([entered.ready, request]);
    try {
      change();
    } finally {
      release.open();
    }
    await rejected;
    expect(requests).toHaveLength(3);
  }
});

it("leaves the canonical file intact and removes an exclusively created partial staging write", () => {
  const root = mkdtempSync(join(tmpdir(), "console-project-staging-"));
  directories.push(root);
  const pair = credentialsPath(root);
  replacePrivateJson(pair, { fixture: "original" });
  expect(() =>
    replacePrivateJson(pair, { fixture: "new" }, (fd) => {
      writeFileSync(fd as number, "synthetic partial key material");
      throw new Error("synthetic partial write failure");
    }),
  ).toThrow("synthetic partial write failure");
  expect(JSON.parse(readFileSync(pair, "utf8"))).toEqual({
    fixture: "original",
  });
  expect(readdirSync(root)).toEqual(["project-router.json"]);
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
    const pair = {
      revision: grant,
      inference,
      observer,
      origin,
    };
    replacePrivateJson(credentialsPath(root), pair);
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "no_credentials",
    });
    const savePair = (revision: string) =>
      replacePrivateJson(credentialsPath(root), {
        ...pair,
        revision,
        connection: readRouterConfig(root)?.fileRevision,
      });
    savePair(grant);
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
    replacePrivateJson(
      receipt,
      ids.map((requestId) =>
        entry(
          requestId,
          requestId === id("c") ? "tool_continuation" : "interactive",
        ),
      ),
    );
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "checked",
      selected: { repository: profile.repository, model: profile.model },
      requests: [
        { status: "confirmed", kind: "interactive", target },
        { status: "unavailable", kind: "interactive" },
        { status: "unverified", kind: "tool_continuation" },
        { status: "denied", kind: "interactive" },
        { status: "unavailable", kind: "interactive" },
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
    onRequest = undefined;
    const beforeReplacement = seen.length;
    clearRouterConfig(root);
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "no_credentials",
    });
    writeRouterConfig(root, origin, "synthetic-inventory-observer");
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "no_credentials",
    });
    expect(seen).toHaveLength(beforeReplacement);
    savePair("e".repeat(32));
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "no_launch",
    });
    set("project_launch_v1", {
      id: launch,
      profile: revision,
      credentials: "e".repeat(32),
    });
    expect(await inspectProjectExecution(root, db)).toMatchObject({
      status: "checked",
      requests: [
        { status: "confirmed" },
        ...Array.from({ length: 4 }, () => expect.anything()),
      ],
    });
    rmSync(receipt);
    symlinkSync(credentialsPath(root), receipt);
    const count = seen.length;
    await expect(inspectProjectExecution(root, db)).rejects.toThrow();
    expect(seen).toHaveLength(count);
    writeRouterConfig(root, origin, "synthetic-inventory-observer");
    expect(await inspectProjectExecution(root, db)).toEqual({
      status: "no_credentials",
    });
    expect(seen).toHaveLength(count);
  } finally {
    db.close();
    await new Promise<void>((done) => server.close(() => done()));
  }
});

it.each(["clear populated", "clear empty", "replace", "sync failure"])(
  "rejects pending credential input after %s",
  async (change) => {
    const root = mkdtempSync(join(tmpdir(), "console-project-credentials-"));
    directories.push(root);
    const workspace = join(root, "checkout");
    const directory = join(root, "state");
    mkdirSync(workspace, { mode: 0o700 });
    mkdirSync(directory, { mode: 0o700 });
    const env = {
      PATH: "/usr/bin:/bin",
      HOME: root,
      TMPDIR: root,
      CONSOLE_STATE_DIR: directory,
    };
    execFileSync("git", ["init", "-q"], { cwd: workspace, env });
    execFileSync(
      "git",
      [
        "remote",
        "add",
        "origin",
        "https://forgejo.creatidy.com/example/project.git",
      ],
      { cwd: workspace, env },
    );
    const { db } = openState(directory);
    try {
      db.prepare(
        "INSERT INTO owner (id,password_hash) VALUES (1,'synthetic')",
      ).run();
      db.prepare(
        "INSERT INTO settings (name,value) VALUES ('project_profile_v1',?)",
      ).run(
        JSON.stringify({
          revision: "a".repeat(32),
          repository: "example/project",
          model: "exact-model",
        }),
      );
    } finally {
      db.close();
    }
    writeRouterConfig(
      directory,
      "http://127.0.0.1:9321",
      "synthetic-inventory-observer",
    );
    const source = new URL("../server/project-kilo.ts", import.meta.url);
    const launcher = fileURLToPath(source);
    const fixture = join(root, "pending-configure.mjs");
    writeFileSync(
      fixture,
      `import { projectKiloCommand } from ${JSON.stringify(source.href)};
const iterate = process.stdin[Symbol.asyncIterator];
process.stdin[Symbol.asyncIterator] = function () {
  process.send('waiting for credential input');
  return iterate.call(this);
};
try { await projectKiloCommand(); } catch (error) { console.error(error.message); process.exitCode = 1; }
finally { process.disconnect(); }
`,
    );
    const run = (args: string[], input?: string) => {
      const { status, stderr } = spawnSync(
        process.execPath,
        [launcher, ...args],
        {
          env,
          input,
          encoding: "utf8",
          timeout: 5000,
        },
      );
      expect(status, stderr).toBe(0);
    };
    const clear = () => run(["clear"]);
    const configure = (label: string) =>
      run(
        ["configure", workspace],
        `synthetic-${label}-inference\nsynthetic-${label}-observer\n`,
      );
    if (change === "clear empty") clear();
    else configure("initial");
    const path = credentialsPath(directory);
    const before = JSON.parse(readFileSync(path, "utf8"));
    if (change === "sync failure") {
      const faults = join(root, "credential-sync.mjs");
      writeFileSync(
        faults,
        `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const sync = fs.fsyncSync;
fs.fsyncSync = (fd) => {
  const path = fs.readlinkSync('/proc/self/fd/' + fd);
  const state = process.env.CONSOLE_STATE_DIR;
  const phase = path === state ? 'directory'
    : path.startsWith(state + '/project-router.json.') && path.endsWith('.tmp') ? 'file' : null;
  if (!phase) return sync(fd);
  fs.writeSync(2, 'sync:' + phase + '\\n');
  if (process.env.SYNTHETIC_FAILED_SYNC === phase) throw new Error('simulated sync failure');
  return sync(fd);
};
syncBuiltinESMExports();
`,
      );
      for (const [phase, args, expected] of [
        ["file", ["clear"], before],
        ["file", ["configure", workspace], before],
        [
          "directory",
          ["clear"],
          { revision: expect.stringMatching(/^[0-9a-f]{32}$/), cleared: true },
        ],
        [
          "directory",
          ["configure", workspace],
          expect.objectContaining({
            inference: "synthetic-replacement-inference",
          }),
        ],
      ] as const) {
        const out = spawnSync(
          process.execPath,
          ["--import", faults, launcher, ...args],
          {
            env: { ...env, SYNTHETIC_FAILED_SYNC: phase },
            input:
              "synthetic-replacement-inference\nsynthetic-replacement-observer\n",
            encoding: "utf8",
            timeout: 5000,
          },
        );
        expect(out.status, out.stderr).toBe(1);
        expect(out.stdout).toBe("");
        expect(out.stderr.match(/^sync:.*$/gm)).toEqual(
          phase === "file" ? ["sync:file"] : ["sync:file", "sync:directory"],
        );
        if (phase === "directory")
          expect(out.stderr).toContain("persistence could not be confirmed");
        expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(expected);
        expect(
          readdirSync(directory).filter((name) => name.endsWith(".tmp")),
        ).toEqual([]);
      }
      clear();
      expect(readProjectCredentials(directory)).toBeNull();
      return;
    }
    const pending = spawn(process.execPath, [fixture, "configure", workspace], {
      env,
      stdio: ["pipe", "ignore", "pipe", "ipc"],
      timeout: 5000,
    });
    const closed = new Promise((done) => pending.once("close", done));
    let failure = "";
    pending.stderr!.on("data", (part) => {
      failure += part.toString();
    });
    pending.stdin!.on("error", () => undefined);
    try {
      const waiting = new Promise((done) => {
        pending.once("message", done);
        pending.once("close", () => done(null));
      });
      expect(await waiting, failure).toBe("waiting for credential input");
      if (change === "replace") configure("newer");
      else clear();
      const after = readFileSync(path, "utf8");
      expect(JSON.parse(after).revision).not.toBe(before.revision);
      pending.stdin!.end(
        "synthetic-stale-inference\nsynthetic-stale-observer\n",
      );
      expect(await closed, failure).toBe(1);
      expect(failure).toContain(
        "Project Router keys changed while configuration was pending",
      );
      expect(readFileSync(path, "utf8")).toBe(after);
      if (change === "replace") {
        expect(readProjectCredentials(directory)?.inference).toBe(
          "synthetic-newer-inference",
        );
      } else {
        expect(JSON.parse(after)).toEqual({
          revision: expect.stringMatching(/^[0-9a-f]{32}$/),
          cleared: true,
        });
        expect(readProjectCredentials(directory)).toBeNull();
      }
      configure("fresh");
      expect(readProjectCredentials(directory)?.inference).toBe(
        "synthetic-fresh-inference",
      );
    } finally {
      pending.kill();
      await closed;
    }
  },
);

it("protects provisioning and prior launch evidence, and disables telemetry for every child", async () => {
  const root = mkdtempSync(join(tmpdir(), "console-project-launch-"));
  directories.push(root);
  const workspace = join(root, "checkout");
  const sibling = join(root, "checkout-sibling");
  const link = join(root, "alias");
  const inside = join(workspace, "private");
  const bin = join(root, "bin");
  for (const dir of [workspace, sibling, inside, bin])
    mkdirSync(dir, { mode: 0o700 });
  symlinkSync(workspace, link);
  const touched = join(bin, "kilo-called");
  const launcher = fileURLToPath(
    new URL("../server/project-kilo.ts", import.meta.url),
  );
  const stub = join(bin, "kilo");
  // Inject the deterministic single-process fixture at the executable resolver
  // seam; below, the real CLI entrypoint separately rejects this script.
  const fixture = join(root, "test-launcher.mjs");
  writeFileSync(
    fixture,
    `import { projectKiloCommand } from ${JSON.stringify(new URL("../server/project-kilo.ts", import.meta.url).href)};
try { await projectKiloCommand(() => [${JSON.stringify(stub)}]); } catch (error) { console.error(error.message); process.exitCode = 1; }
`,
  );
  const origin = "http://127.0.0.1:9321";
  const env = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: root,
    TERM: "xterm-256color",
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, { env, cwd: workspace });
  git("init", "-q");
  git(
    "remote",
    "add",
    "origin",
    "https://forgejo.creatidy.com/example/project.git",
  );
  // Deliberately report an unsupported version. Reaching this check is enough
  // to distinguish a disjoint layout from refusal before any child or secret.
  writeFileSync(
    join(bin, "kilo"),
    '#!/bin/sh\n/usr/bin/touch "' + touched + '"\nprintf "test-stub\\n"\n',
    { mode: 0o700 },
  );
  const launch = (state: string, temp: string, telemetry?: string) =>
    spawnSync(process.execPath, [fixture, "launch", workspace], {
      env: {
        ...env,
        CONSOLE_STATE_DIR: state,
        TMPDIR: temp,
        ...(telemetry ? { KILO_TELEMETRY_LEVEL: telemetry } : {}),
      },
      encoding: "utf8",
      timeout: 5000,
    });
  const configure = (state: string) =>
    spawnSync(process.execPath, [launcher, "configure", workspace], {
      env: { ...env, CONSOLE_STATE_DIR: state },
      encoding: "utf8",
      input: "synthetic-inference-client\nsynthetic-execution-observer\n",
      timeout: 5000,
    });
  for (const directory of [inside, sibling]) {
    const { db } = openState(directory);
    db.prepare(
      "INSERT INTO owner (id,password_hash) VALUES (1,'synthetic')",
    ).run();
    db.prepare(
      "INSERT INTO settings (name,value) VALUES ('project_profile_v1',?)",
    ).run(
      JSON.stringify({
        revision: "a".repeat(32),
        repository: "example/project",
        model: "synthetic-model",
      }),
    );
    db.close();
    writeRouterConfig(directory, origin, "synthetic-inventory-observer");
  }
  const before = readdirSync(inside).sort();
  for (const state of [inside, join(link, "private")]) {
    const result = configure(state);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "Console state must be outside the project checkout",
    );
    expect(existsSync(credentialsPath(inside))).toBe(false);
    expect(readdirSync(inside).sort()).toEqual(before);
  }
  const rewrite = "url.https://example.invalid/another/.insteadOf";
  git(
    "config",
    "--local",
    "--add",
    rewrite,
    "https://forgejo.creatidy.com/example/",
  );
  expect(String(git("remote", "get-url", "origin")).trim()).toBe(
    "https://example.invalid/another/project.git",
  );
  expect(configure(sibling).stderr).toContain("Use a direct Git origin");
  expect(existsSync(credentialsPath(sibling))).toBe(false);
  git("config", "--local", "--unset-all", rewrite);
  const included = join(root, "included-git-config");
  writeFileSync(
    included,
    '[remote "origin"]\nurl = https://forgejo.creatidy.com/example/project.git\n',
  );
  git("config", "--local", "--unset-all", "remote.origin.url");
  git("config", "--local", "--add", "include.path", included);
  expect(String(git("remote", "get-url", "origin")).trim()).toBe(
    "https://forgejo.creatidy.com/example/project.git",
  );
  expect(configure(sibling).stderr).toContain("Use a direct Git origin");
  expect(existsSync(credentialsPath(sibling))).toBe(false);
  git("config", "--local", "--unset-all", "include.path");
  git(
    "config",
    "--local",
    "remote.origin.url",
    "https://forgejo.creatidy.com/example/project.git",
  );
  expect(configure(sibling).status).toBe(0);
  git(
    "config",
    "--local",
    "--add",
    rewrite,
    "https://forgejo.creatidy.com/example/",
  );
  expect(launch(sibling, root).stderr).toContain("Use a direct Git origin");
  expect(existsSync(touched)).toBe(false);
  git("config", "--local", "--unset-all", rewrite);
  for (const [state, temp] of [
    [inside, root],
    [join(link, "private"), root],
    [sibling, inside],
    [sibling, link],
  ] as const) {
    expect(launch(state, temp).stderr).toContain(
      "must be outside the project checkout",
    );
    expect(existsSync(touched)).toBe(false);
    expect(
      readdirSync(temp).some((name) => name.startsWith("console-kilo-")),
    ).toBe(false);
  }
  clearRouterConfig(sibling);
  writeRouterConfig(sibling, origin, "synthetic-inventory-observer");
  expect(launch(sibling, root).stderr).toContain(
    "Configure dedicated project keys for the current Router first",
  );
  expect(existsSync(touched)).toBe(false);
  expect(configure(sibling).status).toBe(0);
  const shim = spawnSync(process.execPath, [launcher, "launch", workspace], {
    env: {
      ...env,
      CONSOLE_STATE_DIR: sibling,
      TMPDIR: root,
      CONSOLE_KILO_BINARY: stub,
    },
    encoding: "utf8",
    timeout: 5000,
  });
  expect(shim.status).toBe(1);
  expect(shim.stderr).toContain("not an npm shim or script");
  expect(existsSync(touched)).toBe(false);
  expect(launch(sibling, root).stderr).toContain(
    "Install native Kilo CLI 7.8.40",
  );
  expect(existsSync(touched)).toBe(true);

  const original = "d".repeat(32);
  const { db } = openState(sibling);
  try {
    const pair = JSON.parse(readFileSync(credentialsPath(sibling), "utf8"));
    const record = {
      id: original,
      profile: "a".repeat(32),
      credentials: pair.revision,
    };
    const old = runDirectory(sibling, original);
    mkdirSync(old, { mode: 0o700 });
    const receipt = join(old, "ids.json");
    replacePrivateJson(receipt, [entry(id("d"))]);
    stageProjectLaunch(db, record);
    settleProjectLaunch(sibling, db);
    expect(readProjectLaunch(db)).toEqual(record);
    expect(readProjectLaunch(db, true)).toBeNull();
    writeFileSync(
      stub,
      [
        "#!/bin/sh",
        'if test "$1" = --version; then',
        `/usr/bin/git -C '${workspace}' remote set-url origin https://forgejo.creatidy.com/example/different.git`,
        'printf "7.8.40\\n"; exit 0; fi',
        'printf "unexpected interactive spawn\\n" >&2; exit 9',
      ].join("\n"),
      { mode: 0o700 },
    );
    const changed = launch(sibling, root);
    expect(changed.status).toBe(1);
    expect(changed.stderr).toContain(
      "The project checkout changed during Kilo startup",
    );
    expect(changed.stderr).not.toContain("unexpected interactive spawn");
    expect(readProjectLaunch(db)).toEqual(record);
    expect(readProjectLaunch(db, true)).toBeNull();
    expect(
      readdirSync(sibling).filter((name) => name.startsWith("project-run-")),
    ).toEqual([`project-run-${original}`]);
    git(
      "remote",
      "set-url",
      "origin",
      "https://forgejo.creatidy.com/example/project.git",
    );
    writeFileSync(
      join(bin, "kilo"),
      [
        "#!/bin/sh",
        'test "$KILO_TELEMETRY_LEVEL" = off || exit 9',
        'if test "$1" = --version; then printf "7.8.40\\n"; exit 0; fi',
        'printf "synthetic interactive startup failure\\n" >&2',
        "exit 7",
      ].join("\n"),
      { mode: 0o700 },
    );
    for (const ambient of [undefined, "all"]) {
      const failed = launch(sibling, root, ambient);
      expect(failed.status).toBe(7);
      expect(failed.stderr).toContain("synthetic interactive startup failure");
      expect(failed.stderr).toContain(
        "The local Kilo process exited unsuccessfully",
      );
      expect(readProjectLaunch(db)).toEqual(record);
      expect(readProjectLaunch(db, true)).toBeNull();
      expect(JSON.parse(readFileSync(receipt, "utf8"))).toEqual([
        entry(id("d")),
      ]);
      expect(
        readdirSync(sibling).filter((name) => name.startsWith("project-run-")),
      ).toEqual([`project-run-${original}`]);
    }
    const newId = "e".repeat(32);
    stageProjectLaunch(db, { ...record, id: newId });
    settleProjectLaunch(sibling, db, "f".repeat(32));
    expect(readProjectLaunch(db, true)?.id).toBe(newId);
    expect(readProjectLaunch(db)).toEqual(record);
    const next = runDirectory(sibling, newId);
    mkdirSync(next, { mode: 0o700 });
    replacePrivateJson(join(next, "ids.json"), [entry(id("e"))]);
    settleProjectLaunch(sibling, db);
    expect(readProjectLaunch(db)?.id).toBe(newId);
    expect(readProjectLaunch(db, true)).toBeNull();
    expect(existsSync(old)).toBe(false);

    // Keep an interactive child alive before its first receipt, then attempt
    // a second launch both with and without the first Node wrapper alive.
    writeFileSync(
      join(bin, "kilo"),
      `#!${process.execPath}
const fs = require('node:fs');
if (process.argv[2] === '--version') { console.log('7.8.40'); process.exit(0); }
const manifest = process.env.CONSOLE_KILO_INPUT;
const permissions = JSON.parse(process.env.KILO_CONFIG_CONTENT).permission;
if (permissions.grep !== 'deny' || permissions.glob !== 'ask' || permissions['*'] !== 'deny') process.exit(9);
const contents = fs.readFileSync(manifest, 'utf8');
const file = JSON.parse(contents).receipt;
const expected = 'synthetic-inference-client';
const bytes = Buffer.alloc(128);
const count = fs.readSync(4, bytes, 0, bytes.length, null);
if (bytes.toString('utf8', 0, count) !== expected + '\\n' || contents.includes(expected) || process.argv.join().includes(expected) || JSON.stringify(process.env).includes(expected)) process.exit(9);
const timeout = setTimeout(() => process.exit(8), 8000);
process.once('SIGUSR2', () => {
  clearTimeout(timeout);
  fs.writeFileSync(file, JSON.stringify([${JSON.stringify(entry(id("f")))}]), { mode: 0o600 });
  process.exit(0);
});
console.log('child waiting', process.pid);
`,
      { mode: 0o700 },
    );
    const active = spawn(process.execPath, [fixture, "launch", workspace], {
      env: { ...env, CONSOLE_STATE_DIR: sibling, TMPDIR: root },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const closed = new Promise((done) => active.once("close", done));
    let childPid: number | undefined;
    try {
      childPid = await new Promise<number>((ready, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Missing child barrier")),
          4000,
        );
        active.stdout.once("data", (output: Buffer) => {
          clearTimeout(timer);
          const pid = /child waiting (\d+)/.exec(output.toString())?.[1];
          if (pid) ready(Number(pid));
          else reject(new Error("Unexpected child output"));
        });
      });
      const pending = readProjectLaunch(db, true)!;
      expect(pending.id).toMatch(/^[a-f0-9]{32}$/);
      const pendingRun = runDirectory(sibling, pending.id);
      expect(launch(sibling, root).stderr).toContain(
        "A Kilo launch is already active",
      );
      active.kill("SIGKILL");
      await new Promise((done) => active.once("exit", done));
      expect(launch(sibling, root).stderr).toContain(
        "A Kilo launch is already active",
      );
      expect(readProjectLaunch(db, true)).toEqual(pending);
      expect(existsSync(pendingRun)).toBe(true);
      const homes = readdirSync(root).filter((name) =>
        name.startsWith("console-kilo-"),
      );
      expect(homes).toHaveLength(1);
      const abandonedInput = join(root, homes[0]!, "launch.json");
      expect(readFileSync(abandonedInput, "utf8")).not.toContain(
        "synthetic-inference-client",
      );
      process.kill(childPid, "SIGUSR2");
      await closed;
      childPid = undefined;
      settleProjectLaunch(sibling, db);
      expect(readProjectLaunch(db)).toEqual(pending);
      expect(
        JSON.parse(readFileSync(join(pendingRun, "ids.json"), "utf8")),
      ).toEqual([entry(id("f"))]);
      expect(readFileSync(abandonedInput, "utf8")).not.toContain(
        "synthetic-inference-client",
      );
      writeFileSync(stub, '#!/bin/sh\nprintf "test-stub\\n"\n', {
        mode: 0o700,
      });
      expect(launch(sibling, root).stderr).toContain(
        "Install native Kilo CLI 7.8.40",
      );
      const abandonedStage = `${credentialsPath(sibling)}.01234567-abcd-4567-89ab-0123456789ab.tmp`;
      const unrelated = join(sibling, "unrelated.tmp");
      writeFileSync(abandonedStage, "synthetic interrupted pair", {
        mode: 0o600,
      });
      writeFileSync(unrelated, "unrelated state", { mode: 0o600 });
      const clear = spawnSync(process.execPath, [launcher, "clear"], {
        env: { ...env, CONSOLE_STATE_DIR: sibling },
        encoding: "utf8",
        timeout: 5000,
      });
      expect(clear.status).toBe(0);
      expect(existsSync(abandonedStage)).toBe(false);
      expect(readProjectCredentials(sibling)).toBeNull();
      expect(
        JSON.parse(readFileSync(credentialsPath(sibling), "utf8")),
      ).toEqual({
        revision: expect.stringMatching(/^[0-9a-f]{32}$/),
        cleared: true,
      });
      expect(readFileSync(unrelated, "utf8")).toBe("unrelated state");
    } finally {
      if (childPid) {
        try {
          process.kill(childPid, "SIGTERM");
        } catch {
          /* Child already exited. */
        }
      }
      if (active.exitCode === null && active.signalCode === null) active.kill();
    }
  } finally {
    db.close();
  }
}, 12000);
