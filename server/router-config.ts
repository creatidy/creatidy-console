import { createHash, randomUUID } from "node:crypto";
import {
  constants,
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export interface RouterConfig {
  origin: string;
  credential: string;
  fileRevision: string;
  adminConfirmed: boolean;
}

export const ROUTER_ADMIN_PROFILE = "local-admin-v1";

const fileRevision = (info: { dev: bigint; ino: bigint; ctimeNs: bigint }) =>
  createHash("sha256")
    .update(`${info.dev}:${info.ino}:${info.ctimeNs}`)
    .digest("hex");

export function clearedRouterRevision(directory: string) {
  try {
    const info = lstatSync(join(directory, "router-clear"), { bigint: true });
    if (
      !info.isFile() ||
      info.nlink !== 1n ||
      (info.mode & 0o077n) !== 0n ||
      (process.getuid && info.uid !== BigInt(process.getuid()))
    )
      throw new Error("Unsafe Router clear marker");
    return fileRevision(info);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export const validObserverCredential = (value: string) =>
  /^[\x21-\x7e]{16,4096}$/.test(value);

export function validateRouterOrigin(value: string) {
  const url = new URL(value);
  if (
    url.origin !== value ||
    !["http:", "https:"].includes(url.protocol) ||
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    url.username ||
    url.password
  ) {
    throw new Error("Router origin must be an exact loopback IP origin");
  }
  return url.origin;
}

export function readRouterConfig(directory: string): RouterConfig | null {
  const maxBytes = 16384;
  let fd: number;
  try {
    fd = openSync(
      join(directory, "router.json"),
      // A FIFO must not block the event loop before fstat can reject it.
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const info = fstatSync(fd, { bigint: true });
    if (
      !info.isFile() ||
      info.nlink !== 1n ||
      info.size > BigInt(maxBytes) ||
      (info.mode & 0o077n) !== 0n ||
      (process.getuid && info.uid !== BigInt(process.getuid()))
    )
      throw new Error("Unsafe Router configuration");
    // Enforce the byte limit at read time too, in case the file grew after fstat.
    const bytes = Buffer.alloc(maxBytes + 1);
    let end = 0;
    while (end < bytes.length) {
      const count = readSync(fd, bytes, end, bytes.length - end, null);
      if (count === 0) break;
      end += count;
    }
    if (end > maxBytes) throw new Error("Unsafe Router configuration");
    const config = JSON.parse(
      bytes.toString("utf8", 0, end),
    ) as Partial<RouterConfig> & { adminProfile?: unknown };
    if (
      typeof config.origin !== "string" ||
      typeof config.credential !== "string" ||
      !validObserverCredential(config.credential)
    )
      throw new Error("Invalid Router configuration");
    const origin = validateRouterOrigin(config.origin);
    if (origin.includes(config.credential))
      throw new Error("Invalid Router configuration");
    return {
      origin,
      credential: config.credential,
      adminConfirmed: config.adminProfile === ROUTER_ADMIN_PROFILE,
      // Bind the observation to the opened file, not just its contents.
      fileRevision: fileRevision(info),
    };
  } finally {
    closeSync(fd);
  }
}

export function writeRouterConfig(
  directory: string,
  origin: string,
  credential: string,
  adminConfirmed = false,
) {
  if (!validObserverCredential(credential) || origin.includes(credential))
    throw new Error("Invalid observer credential");
  origin = validateRouterOrigin(origin);
  replaceRouterFile(
    directory,
    "router.json",
    JSON.stringify({
      origin,
      credential,
      ...(adminConfirmed ? { adminProfile: ROUTER_ADMIN_PROFILE } : {}),
    }),
  );
}

export function clearRouterConfig(directory: string) {
  // Persist the unconfigured revision before removing the credential file, so
  // interruption cannot reopen the original (never configured) revision.
  replaceRouterFile(directory, "router-clear", "");
  try {
    unlinkSync(join(directory, "router.json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  syncDirectory(directory);
}

function syncDirectory(directory: string) {
  const parent = openSync(
    directory,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    fsyncSync(parent);
  } finally {
    closeSync(parent);
  }
}

function replaceRouterFile(directory: string, name: string, contents: string) {
  const temporary = join(directory, `.router-${randomUUID()}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, contents, { flush: true });
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, join(directory, name));
  } catch (error) {
    unlinkSync(temporary);
    throw error;
  }
  syncDirectory(directory);
}
