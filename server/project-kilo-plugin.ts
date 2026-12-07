import { isAbsolute } from "node:path";
import {
  completionId,
  privateFileRevision,
  readCompletionIds,
  readPrivateJson,
  receiptLimit,
  replacePrivateJson,
} from "./project-kilo-files.ts";

export const providerId = "console-sr";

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

// Kilo 7.8.40 config hook and its bundled OpenAI-compatible provider options.
export default {
  id: "console-project-receipts",
  server: async () => ({
    config(config: {
      mcp?: unknown;
      agent?: unknown;
      command?: unknown;
      provider: Record<
        string,
        { options: Record<string, unknown>; models: Record<string, unknown> }
      >;
    }) {
      // The pinned CLI also imports legacy workspace settings before its
      // project-config guard. Do not expose migrated agents or commands here.
      config.mcp = {};
      config.agent = {};
      config.command = {};
      const input = process.env.CONSOLE_KILO_INPUT;
      if (!input || !isAbsolute(input)) throw new Error("Missing local launch");
      const settings = readPrivateJson(input) as {
        inference: string;
        origin: string;
        model: string;
        receipt: string;
        connection: { path: string; revision: string };
        pair: { path: string; revision: string };
      } | null;
      if (!settings) throw new Error("Missing local launch");
      const endpoint = `${settings.origin}/v1/chat/completions`;
      const { options, models } = config.provider[providerId]!;
      if (
        options.baseURL !== `${settings.origin}/v1` ||
        Object.keys(models).join() !== settings.model
      )
        throw new Error("Kilo provider does not match the saved launch");
      options.fetch = (url: string, init?: RequestInit) => {
        if (
          url !== endpoint ||
          init?.method !== "POST" ||
          typeof init.body !== "string"
        )
          throw new Error("Request outside the Console Kilo profile");
        const request = JSON.parse(init.body);
        if (request.model !== settings.model || request.stream !== true)
          throw new Error("Request outside the selected Router model");
        const headers = new Headers(init.headers);
        if (
          [settings.connection, settings.pair].some(
            (binding) =>
              !binding ||
              !/^[0-9a-f]{64}$/.test(binding.revision) ||
              privateFileRevision(binding.path) !== binding.revision,
          )
        )
          throw new Error(
            "Project Router connection or keys changed. Relaunch Kilo.",
          );
        headers.set("Authorization", `Bearer ${settings.inference}`);
        return fetch(endpoint, { ...init, headers, redirect: "error" });
      };
      options.metadataExtractor = completionExtractor((id) => {
        try {
          const ids = readCompletionIds(settings.receipt);
          if (!ids.includes(id))
            replacePrivateJson(
              settings.receipt,
              [...ids, id].slice(-receiptLimit),
            );
        } catch {
          // A superseded or unwritable receipt must not change the model reply.
        }
      });
    },
  }),
};
