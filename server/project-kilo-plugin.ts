import { isAbsolute } from "node:path";
import { closeSync, readSync } from "node:fs";
import { validateRouterOrigin } from "./router-config.ts";
import {
  completionId,
  privateFileRevision,
  readCompletionIds,
  readPrivateJson,
  receiptLimit,
  replacePrivateJson,
  type RequestKind,
} from "./project-launch-files.ts";

export const providerId = "console-sr";
export const validReasoningEffort = (value: unknown): value is string =>
  typeof value === "string" && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
const localPurpose = "x-console-kilo-purpose";

async function requireLogicalModel(
  baseURL: string,
  model: string,
  inference: string,
  effort: string | undefined,
  signal?: AbortSignal | null,
) {
  const limit = 1024 * 1024;
  let matches: {
    x_scarcity_router?: {
      kind?: unknown;
      logical_model_shadowed?: unknown;
      reasoning_efforts?: unknown;
    };
  }[];
  try {
    const deadline = AbortSignal.timeout(3500);
    const response = await fetch(`${baseURL}/models`, {
      method: "GET",
      headers: { authorization: `Bearer ${inference}` },
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!response.ok || !response.body) {
      if (response.body) void response.body.cancel().catch(() => undefined);
      throw new Error();
    }
    const reader = response.body.getReader();
    const bytes = Buffer.alloc(limit);
    let length = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (length + value.length > limit) throw new Error();
        bytes.set(value, length);
        length += value.length;
      }
    } finally {
      void reader.cancel().catch(() => undefined);
    }
    const listing = JSON.parse(bytes.toString("utf8", 0, length));
    if (listing?.object !== "list" || !Array.isArray(listing.data))
      throw new Error();
    matches = listing.data.filter(
      (entry: { id?: unknown; object?: unknown } | null) => entry?.id === model,
    );
  } catch {
    throw new Error(
      "Unable to verify the selected model with Router. Check the inference key and Router connection.",
    );
  }
  if (
    matches.length !== 1 ||
    matches[0]?.x_scarcity_router?.kind !== "logical_model" ||
    matches[0].x_scarcity_router.logical_model_shadowed === true
  )
    throw new Error(
      "Router did not list the selected ID as a logical model. Select a non-alias model in Console and relaunch Kilo.",
    );
  const efforts = matches[0].x_scarcity_router.reasoning_efforts;
  if (
    !Array.isArray(efforts) ||
    efforts.length > 16 ||
    !efforts.every(validReasoningEffort)
  )
    throw new Error(
      "Router did not report valid reasoning effort options for the selected model.",
    );
  // Discovery omits null efforts, so even one advertised value is not proof
  // that omission is unambiguous. Never select one on the operator's behalf.
  if (
    (effort === undefined && efforts.length) ||
    (effort !== undefined && !efforts.includes(effort))
  ) {
    throw new Error(
      efforts.length
        ? `Relaunch Kilo with --reasoning-effort and one of the values advertised by Router: ${efforts.join(", ")}.`
        : "Router advertises no reasoning effort for this model. Relaunch Kilo without --reasoning-effort.",
    );
  }
}

type Invocation = {
  agent: string;
  sessionID: string;
  message: { sessionID: string };
  model: { providerID: string; limit: { output: number } };
};

type NativeMessage = {
  info: {
    id: string;
    sessionID: string;
    role: "assistant" | "user";
    parentID?: string;
    summary?: boolean | object;
  };
  parts: {
    type: string;
    metadata?: { providerExecuted?: boolean };
    state?: { status: string; metadata?: { interrupted?: boolean } };
  }[];
};

type NativeConfig = {
  agent?: {
    plan?: { permission?: Record<string, unknown> };
    ask?: { permission?: Record<string, unknown> };
  };
  permission?: Record<string, unknown>;
};

type NativeContext = {
  directory: string;
  client: {
    config: {
      get(options: { signal: AbortSignal }): Promise<{ data?: NativeConfig }>;
    };
  };
};

export const scopedPermissions = {
  "*": "deny",
  question: "allow",
  read: "deny",
  glob: "deny",
  grep: "deny",
  bash: "deny",
  edit: "deny",
  external_directory: "deny",
} as const;

// Kilo's HTTP schema encodes top-level tool keys in schema order. The
// nested pattern record is ordered and must still match entry for entry.
function policySnapshot(config?: NativeConfig) {
  return JSON.stringify(
    [
      config?.permission,
      config?.agent?.plan?.permission,
      config?.agent?.ask?.permission,
    ].map((policy) =>
      policy
        ? Object.keys(policy)
            .sort()
            .map((key) => [key, policy[key]])
        : null,
    ),
  );
}

// Router's pinned SSE writer emits one complete JSON object per data line.
// Observe it on the response's own stream, without changing bytes sent to Kilo.
function captureResponse(response: Response, record: (id: string) => void) {
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get("content-type")?.startsWith("text/event-stream")
  )
    return response;
  const decoder = new TextDecoder();
  const extractor = completionExtractor(record).createStreamExtractor();
  let pending = "";
  let ignored = false;
  let done = false;
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        if (ignored) return;
        pending += decoder.decode(chunk, { stream: true });
        let end: number;
        while ((end = pending.indexOf("\n")) !== -1) {
          const line = pending.slice(0, end).replace(/\r$/, "");
          pending = pending.slice(end + 1);
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trimStart();
          if (data === "[DONE]" && !done) {
            done = true;
            continue;
          }
          if (done || data.length > 1024 * 1024) {
            ignored = true;
            break;
          }
          try {
            extractor.processChunk(JSON.parse(data));
          } catch {
            ignored = true;
            break;
          }
        }
        if (pending.length > 1024 * 1024) ignored = true;
        if (ignored) pending = "";
      },
      flush() {
        if (done && !ignored && !pending.trim()) extractor.buildMetadata();
      },
    }),
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

async function receiveInferenceKey() {
  const bytes = Buffer.alloc(4097);
  let end = 0;
  const expires = performance.now() + 2000;
  try {
    while (end < bytes.length) {
      try {
        const n = readSync(4, bytes, end, bytes.length - end, null);
        if (!n) break;
        end += n;
        if (bytes[end - 1] === 10) break;
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code !== "EAGAIN" ||
          performance.now() >= expires
        )
          throw new Error("Invalid project inference input");
        await new Promise((resume) => setTimeout(resume, 10));
      }
    }
    const value = bytes.toString("latin1", 0, end);
    if (
      !/^[\x21-\x7e]{16,4096}$/.test(value.slice(0, -1)) ||
      !value.endsWith("\n")
    )
      throw new Error("Invalid project inference input");
    return value.slice(0, -1);
  } finally {
    bytes.fill(0);
    try {
      closeSync(4);
    } catch {
      /* Missing input is already rejected. */
    }
  }
}

export function completionExtractor(record: (id: string) => void) {
  return {
    createStreamExtractor() {
      let id: string | undefined;
      let finished = false;
      let invalid = false;
      return {
        processChunk(chunk: unknown) {
          const value = chunk as {
            id?: unknown;
            error?: unknown;
            choices?: { finish_reason?: unknown }[];
          } | null;
          if (
            !value ||
            value.error ||
            typeof value.id !== "string" ||
            !completionId.test(value.id) ||
            (id !== undefined && id !== value.id)
          ) {
            invalid = true;
            return;
          }
          id = value.id;
          finished ||= (value.choices ?? []).some(
            (choice) => typeof choice.finish_reason === "string",
          );
        },
        buildMetadata() {
          if (id && finished && !invalid) record(id);
          return {};
        },
      };
    },
  };
}

// Kilo 7.8.40 hooks and its bundled OpenAI-compatible provider options.
export function projectKiloPlugin(readKey = receiveInferenceKey) {
  let inferenceKey: Promise<string> | undefined;
  const purposes = new WeakMap<object, RequestKind>();
  return {
    id: "console-project-receipts",
    server: async (context?: NativeContext) => ({
      "experimental.chat.messages.transform": async (
        _input: object,
        { messages }: { messages: NativeMessage[] },
      ) => {
        // Pinned Kilo passes the same user info object to chat.headers. Use
        // the native parent relationship before attachments become user text.
        const latest = new Map<string, NativeMessage>();
        for (const message of messages) {
          if (message.info.role === "assistant" && message.info.parentID)
            latest.set(message.info.parentID, message);
        }
        for (const { info } of messages) {
          if (info.role !== "user") continue;
          const assistant = latest.get(info.id);
          const continuation =
            assistant?.info.sessionID === info.sessionID &&
            !assistant.info.summary &&
            assistant.parts.some(
              (part) =>
                part.type === "tool" &&
                !part.metadata?.providerExecuted &&
                (part.state?.status === "completed" ||
                  (part.state?.status === "error" &&
                    !part.state.metadata?.interrupted)),
            );
          purposes.set(
            info,
            continuation ? "tool_continuation" : "interactive",
          );
        }
      },
      "tool.execute.before": async (input: { tool: string }) => {
        if (input.tool !== "question")
          throw new Error("Tool unavailable in the scoped Kilo profile.");
      },
      "chat.params": async (
        input: Invocation,
        output: {
          maxOutputTokens?: number | undefined;
          options: Record<string, unknown>;
        },
      ) => {
        if (input.model.providerID !== providerId) return;
        // Only the guarded transport may select a Router reasoning effort.
        delete output.options.reasoningEffort;
        // This profile supplies no real ceiling. Kilo synthesizes a fallback
        // only for its zero-limit model; leave capability policy to Router.
        if (input.model.limit.output === 0) output.maxOutputTokens = undefined;
      },
      "chat.headers": async (
        input: Invocation,
        output: { headers: Record<string, string> },
      ) => {
        const purpose = purposes.get(input.message);
        if (
          purpose &&
          input.model.providerID === providerId &&
          input.sessionID === input.message.sessionID &&
          !["title", "summary", "compaction"].includes(input.agent)
        )
          output.headers[localPurpose] = purpose;
      },
      async config(config: {
        mcp?: unknown;
        agent?: unknown;
        command?: unknown;
        instructions?: unknown;
        instruction_origins?: unknown;
        provider?: Record<string, unknown>;
        permission?: Record<string, unknown>;
        permission_origins?: unknown;
      }) {
        if (config.provider) delete config.provider[providerId];
        // Replace imported permissions and imports rather than merging.
        config.permission = { "*": "deny" };
        delete config.permission_origins;
        config.mcp = {};
        // Kilo's deferred title may reuse approved tool output as input.
        config.agent = { title: { disable: true } };
        config.command = {};
        config.instructions = [];
        delete config.instruction_origins;
        const input = process.env.CONSOLE_KILO_INPUT;
        if (!input || !isAbsolute(input))
          throw new Error("Missing local launch");
        const settings = readPrivateJson(input) as {
          workspace: string;
          origin: string;
          model: string;
          reasoningEffort?: string;
          receipt: string;
          connection: { path: string; revision: string };
          pair: { path: string; revision: string };
        } | null;
        const bindingsAreCurrent = () =>
          settings &&
          [settings.connection, settings.pair].every(
            (binding) =>
              binding &&
              typeof binding.path === "string" &&
              isAbsolute(binding.path) &&
              /^[0-9a-f]{64}$/.test(binding.revision) &&
              privateFileRevision(binding.path) === binding.revision,
          );
        if (
          !settings ||
          typeof settings.workspace !== "string" ||
          !isAbsolute(settings.workspace) ||
          settings.workspace !== context?.directory ||
          typeof settings.origin !== "string" ||
          typeof settings.model !== "string" ||
          !/^[A-Za-z0-9_][A-Za-z0-9_./:+-]{0,255}$/.test(settings.model) ||
          settings.model.startsWith("sr-pin:") ||
          (settings.reasoningEffort !== undefined &&
            !validReasoningEffort(settings.reasoningEffort)) ||
          typeof settings.receipt !== "string" ||
          !isAbsolute(settings.receipt) ||
          !bindingsAreCurrent()
        )
          throw new Error("Invalid saved Kilo launch");
        const globalPolicy = { ...scopedPermissions };
        const permission = { ...scopedPermissions };
        const agents = {
          plan: { permission },
          ask: { permission },
          title: { disable: true },
        };
        const expected = policySnapshot({
          permission: globalPolicy,
          agent: agents,
        });
        const baseURL = `${validateRouterOrigin(settings.origin)}/v1`;
        const endpoint = `${baseURL}/chat/completions`;
        const inference = await (inferenceKey ??= readKey());
        const guardedFetch = async (url: string, init?: RequestInit) => {
          if (
            url !== endpoint ||
            init?.method !== "POST" ||
            typeof init.body !== "string"
          )
            throw new Error("Request outside the Console Kilo profile");
          const request = JSON.parse(init.body);
          if (request.model !== settings.model || request.stream !== true)
            throw new Error("Request outside the selected Router model");
          if (
            request.tools !== undefined &&
            (!Array.isArray(request.tools) ||
              request.tools.some(
                (
                  tool: {
                    type?: unknown;
                    function?: { name?: unknown };
                  } | null,
                ) =>
                  tool?.type !== "function" ||
                  tool.function?.name !== "question",
              ))
          )
            throw new Error("Unsupported tools in the scoped Kilo profile.");
          if (
            request.reasoning_effort !== undefined &&
            request.reasoning_effort !== settings.reasoningEffort
          )
            throw new Error(
              "Request does not match the explicitly selected reasoning effort.",
            );
          const headers = new Headers(init.headers);
          const kind = headers.get(localPurpose);
          headers.delete(localPurpose);
          if (!bindingsAreCurrent())
            throw new Error(
              "Project Router connection or keys changed. Relaunch Kilo.",
            );
          await requireLogicalModel(
            baseURL,
            settings.model,
            inference,
            settings.reasoningEffort,
            init.signal,
          );
          headers.set("Authorization", `Bearer ${inference}`);
          // The bundled SDK hoists Kilo's cache metadata onto these wire
          // objects. Router does not accept it; leave nested payloads intact.
          let changed = false;
          function stripCache(value: unknown) {
            if (
              value &&
              typeof value === "object" &&
              Object.hasOwn(value, "cache_control")
            ) {
              delete (value as { cache_control?: unknown }).cache_control;
              changed = true;
            }
          }
          if (Array.isArray(request.messages)) {
            for (const message of request.messages) {
              stripCache(message);
              if (message?.role === "user" && Array.isArray(message.content))
                message.content.forEach(stripCache);
              if (
                message?.role === "assistant" &&
                Array.isArray(message.tool_calls)
              )
                message.tool_calls.forEach(stripCache);
            }
          }
          if (settings.reasoningEffort !== undefined) {
            request.reasoning_effort = settings.reasoningEffort;
            changed = true;
          }
          if (changed) headers.delete("content-length");
          const completion: RequestInit = {
            ...init,
            body: changed ? JSON.stringify(request) : init.body,
            headers,
            redirect: "error",
          };
          // Discovery can wait. Compare the live Kilo policy after discovery,
          // then check local revisions without yielding before dispatch.
          const deadline = AbortSignal.timeout(3500);
          const { data: active } = await context.client.config.get({
            signal: init.signal
              ? AbortSignal.any([init.signal, deadline])
              : deadline,
          });
          if (policySnapshot(active) !== expected)
            throw new Error("Kilo tool policy changed. Relaunch Kilo.");
          if (!bindingsAreCurrent())
            throw new Error(
              "Project Router connection or keys changed. Relaunch Kilo.",
            );
          const response = await fetch(endpoint, completion);
          if (kind !== "interactive" && kind !== "tool_continuation")
            return response;
          return captureResponse(response, (id) => record(id, kind));
        };
        const record = (id: string, kind: RequestKind) => {
          try {
            const ids = readCompletionIds(settings.receipt);
            if (!ids.some((entry) => entry.id === id))
              replacePrivateJson(
                settings.receipt,
                [...ids, { id, kind }].slice(-receiptLimit),
              );
          } catch {
            // A superseded or unwritable receipt must not change the model reply.
          }
        };
        // Kilo can continue after a failed config hook. Publish the only
        // allowed provider atomically, after both guards are installed.
        config.permission = globalPolicy;
        // Plan and Ask hardening also sees the same explicit policy.
        config.agent = agents;
        (config.provider ??= {})[providerId] = {
          npm: "@ai-sdk/openai-compatible",
          name: "Creatidy Console / Scarcity Router",
          models: { [settings.model]: { name: settings.model } },
          options: { baseURL, fetch: guardedFetch },
        };
      },
    }),
  };
}

export default projectKiloPlugin();
