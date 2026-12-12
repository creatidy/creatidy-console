import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  type RequestKind,
  readCompletionIds,
  readPrivateJson,
} from "./project-launch-files.ts";
import { type ProjectProfile, readProjectProfile } from "./project-profile.ts";
import {
  readRouterConfig,
  validateRouterOrigin,
  validObserverCredential,
} from "./router-config.ts";

const revision = /^[0-9a-f]{32}$/;
export const credentialsPath = (directory: string) =>
  join(directory, "project-router.json");
export const runDirectory = (directory: string, id: string) => {
  if (!revision.test(id)) throw new Error("Invalid project launch identity");
  return join(directory, `project-run-${id}`);
};

function readCredentialSlot(directory: string) {
  return readPrivateJson(credentialsPath(directory)) as {
    revision?: unknown;
    cleared?: unknown;
    origin?: unknown;
    connection?: unknown;
    inference?: unknown;
    observer?: unknown;
  } | null;
}

export function readProjectCredentialGeneration(directory: string) {
  const slot = readCredentialSlot(directory);
  if (slot === null) return null;
  if (typeof slot.revision !== "string" || !revision.test(slot.revision))
    throw new Error("Invalid project Router credential revision");
  return slot.revision;
}

export function readProjectCredentials(directory: string) {
  const pair = readCredentialSlot(directory);
  if (pair === null || pair.cleared === true) return null;
  const {
    revision: keyRevision,
    origin,
    connection,
    inference,
    observer,
  } = pair;
  if (typeof connection !== "string" || !/^[0-9a-f]{64}$/.test(connection))
    return null;
  if (
    typeof keyRevision !== "string" ||
    !revision.test(keyRevision) ||
    typeof origin !== "string" ||
    typeof inference !== "string" ||
    typeof observer !== "string" ||
    !validObserverCredential(inference) ||
    !validObserverCredential(observer) ||
    inference === observer
  )
    throw new Error("Invalid project Router credentials");
  const router = readRouterConfig(directory);
  if (
    router?.fileRevision !== connection ||
    router.origin !== validateRouterOrigin(origin)
  )
    return null;
  return {
    revision: keyRevision,
    connection,
    origin: validateRouterOrigin(origin),
    inference,
    observer,
  };
}

export type ProjectLaunch = {
  id: string;
  profile: string;
  credentials: string;
};

export function readProjectLaunch(
  db: DatabaseSync,
  pending = false,
): ProjectLaunch | null {
  const row = db
    .prepare("SELECT value FROM settings WHERE name = ?")
    .get(pending ? "project_launch_pending_v1" : "project_launch_v1");
  if (!row) return null;
  const record = JSON.parse(String(row.value)) as ProjectLaunch | null;
  if (
    !record ||
    ![record.id, record.profile, record.credentials].every(
      (field) => typeof field === "string" && revision.test(field),
    )
  )
    throw new Error("Invalid project launch");
  return record;
}

export function stageProjectLaunch(db: DatabaseSync, record: ProjectLaunch) {
  db.prepare(
    "INSERT INTO settings (name, value) VALUES ('project_launch_pending_v1', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
  ).run(JSON.stringify(record));
}

// Reconcile only the newest staged attempt. Process startup is not evidence
// that the Kilo profile produced a Router response.
export function settleProjectLaunch(
  directory: string,
  db: DatabaseSync,
  ended?: string,
) {
  if (!readProjectLaunch(db, true)) return;
  let remove: string | undefined;
  db.exec("BEGIN IMMEDIATE");
  try {
    const pending = readProjectLaunch(db, true);
    if (pending && (!ended || pending.id === ended)) {
      const current =
        readProjectProfile(db)?.revision === pending.profile &&
        readProjectCredentials(directory)?.revision === pending.credentials;
      const captured =
        current &&
        readCompletionIds(join(runDirectory(directory, pending.id), "ids.json"))
          .length > 0;
      if (captured) {
        remove = readProjectLaunch(db)?.id;
        db.prepare(
          "INSERT INTO settings (name, value) VALUES ('project_launch_v1', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
        ).run(JSON.stringify(pending));
      } else if (ended) {
        remove = pending.id;
      }
      if (captured || ended)
        db.exec(
          "DELETE FROM settings WHERE name = 'project_launch_pending_v1'",
        );
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
  if (remove)
    rmSync(runDirectory(directory, remove), { recursive: true, force: true });
}

type Target = {
  resource_id: string;
  provider: string;
  model: string;
  variant: string;
};
type Check =
  | { status: "confirmed"; target: Target }
  | { status: "unverified" | "denied" | "unavailable" };

export type ProjectExecution =
  | { status: "no_profile" | "no_credentials" | "no_launch" | "changed" }
  | {
      status: "checked";
      selected: Pick<ProjectProfile, "repository" | "model">;
      requests: (Check & { kind: RequestKind })[];
    };

async function observe(
  keys: NonNullable<ReturnType<typeof readProjectCredentials>>,
  id: string,
): Promise<Check> {
  const endpoint = new URL("/observer/v1/execution", keys.origin);
  const send = endpoint.protocol === "https:" ? httpsRequest : httpRequest;
  const body = JSON.stringify({ request_id: id });
  try {
    return await new Promise<Check>((resolve, reject) => {
      const request = send(
        endpoint,
        {
          agent: false,
          method: "POST",
          signal: AbortSignal.timeout(3500),
          headers: {
            authorization: `Bearer ${keys.observer}`,
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
          },
        },
        (response) => {
          response.on("error", reject);
          if (response.statusCode !== 200) {
            response.destroy();
            return resolve({
              status:
                response.statusCode === 404
                  ? "unverified"
                  : response.statusCode === 401
                    ? "denied"
                    : "unavailable",
            });
          }
          let size = 0;
          const chunks: Buffer[] = [];
          response.on("data", (part: Buffer) => {
            size += part.length;
            if (size > 8192)
              request.destroy(new Error("Execution observation too large"));
            else chunks.push(part);
          });
          response.on("end", () => {
            try {
              const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              const target = result.executed_target;
              if (
                result.schema_version !== 1 ||
                result.request_id !== id ||
                !target
              )
                throw new Error();
              const { resource_id, provider, model, variant } =
                target as Target;
              if (
                ![resource_id, provider, model, variant].every(
                  (field) =>
                    typeof field === "string" &&
                    /^[A-Za-z0-9_][A-Za-z0-9_./:+-]{0,511}$/.test(field) &&
                    !field.includes("://") &&
                    !field.includes(keys.observer) &&
                    !field.includes(keys.inference),
                )
              )
                throw new Error();
              resolve({
                status: "confirmed",
                target: { resource_id, provider, model, variant },
              });
            } catch {
              resolve({ status: "unavailable" });
            }
          });
        },
      );
      request.on("error", reject);
      request.end(body);
    });
  } catch {
    return { status: "unavailable" };
  }
}

export async function inspectProjectExecution(
  directory: string,
  db: DatabaseSync,
): Promise<ProjectExecution> {
  const profile = readProjectProfile(db);
  if (!profile) return { status: "no_profile" };
  const keys = readProjectCredentials(directory);
  if (!keys) return { status: "no_credentials" };
  settleProjectLaunch(directory, db);
  const launch = readProjectLaunch(db);
  if (
    launch?.profile !== profile.revision ||
    launch.credentials !== keys.revision
  )
    return { status: "no_launch" };
  const ids = readCompletionIds(
    join(runDirectory(directory, launch.id), "ids.json"),
  );
  const requests = await Promise.all(
    ids.map(async ({ id, kind }) => ({ ...(await observe(keys, id)), kind })),
  );
  settleProjectLaunch(directory, db);
  if (
    readProjectProfile(db)?.revision !== profile.revision ||
    readProjectLaunch(db)?.id !== launch.id ||
    readProjectCredentials(directory)?.revision !== keys.revision
  )
    return { status: "changed" };
  return {
    status: "checked",
    selected: { repository: profile.repository, model: profile.model },
    requests,
  };
}
