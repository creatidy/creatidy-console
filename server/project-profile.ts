export type ProjectProfile = {
  revision: string;
  repository: string;
  model: string;
};

export function parseProjectProfile(value: unknown): ProjectProfile | null {
  if (
    typeof value !== "object" ||
    value === null ||
    Object.keys(value).length !== 3 ||
    !Object.hasOwn(value, "revision") ||
    !Object.hasOwn(value, "repository") ||
    !Object.hasOwn(value, "model")
  )
    return null;
  const { revision, repository, model } = value as Record<string, unknown>;
  const segment = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
  if (
    typeof revision !== "string" ||
    (revision !== "" && !/^[0-9a-f]{32}$/.test(revision)) ||
    typeof repository !== "string" ||
    repository.length > 200 ||
    repository.split("/").length !== 2 ||
    !repository.split("/").every((part) => segment.test(part)) ||
    typeof model !== "string" ||
    model.length > 512 ||
    !/^[A-Za-z0-9_][A-Za-z0-9_./:+-]*$/.test(model) ||
    model.includes("://")
  )
    return null;
  return { revision, repository, model };
}

export function readProjectProfile(db: DatabaseSync) {
  const row = db
    .prepare("SELECT value FROM settings WHERE name = 'project_profile_v1'")
    .get();
  if (!row) return null;
  const profile = parseProjectProfile(JSON.parse(String(row.value)));
  if (!profile?.revision) throw new Error("Invalid saved project profile");
  return profile;
}
import type { DatabaseSync } from "node:sqlite";
