import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";

export const completionId = /^chatcmpl-[0-9a-f]{32}$/;
export const receiptLimit = 8;

export const fileRevision = (info: {
  dev: bigint;
  ino: bigint;
  ctimeNs: bigint;
}) =>
  createHash("sha256")
    .update(`${info.dev}:${info.ino}:${info.ctimeNs}`)
    .digest("hex");

export function privateFileRevision(path: string) {
  try {
    const info = lstatSync(path, { bigint: true });
    if (
      !info.isFile() ||
      info.nlink !== 1n ||
      (info.mode & 0o077n) !== 0n ||
      !process.getuid ||
      info.uid !== BigInt(process.getuid())
    )
      return null;
    return fileRevision(info);
  } catch {
    return null;
  }
}

export function readPrivateJson(path: string): unknown {
  let fd: number;
  try {
    fd = openSync(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      (info.mode & 0o077) !== 0 ||
      info.uid !== process.getuid?.()
    )
      throw new Error("Unsafe local Kilo state");
    const bytes = Buffer.alloc(12289);
    let end = 0;
    while (end < bytes.length) {
      const read = readSync(fd, bytes, end, bytes.length - end, null);
      if (!read) break;
      end += read;
    }
    if (end === bytes.length) throw new Error("Local Kilo state is too large");
    return JSON.parse(bytes.toString("utf8", 0, end));
  } finally {
    closeSync(fd);
  }
}

export function replacePrivateJson(
  path: string,
  value: unknown,
  write = writeFileSync,
) {
  const next = `${path}.${randomUUID()}.tmp`;
  const contents = JSON.stringify(value);
  const fd = openSync(next, "wx", 0o600);
  try {
    try {
      write(fd, contents);
    } finally {
      closeSync(fd);
    }
    renameSync(next, path);
  } finally {
    rmSync(next, { force: true });
  }
}

export type RequestKind = "interactive" | "tool_continuation";
export type CompletionReceipt = { id: string; kind: RequestKind };

export function readCompletionIds(path: string): CompletionReceipt[] {
  const ids = readPrivateJson(path);
  if (ids === null) return [];
  if (
    !Array.isArray(ids) ||
    ids.length > receiptLimit ||
    !ids.every(
      (entry) =>
        entry &&
        typeof entry.id === "string" &&
        completionId.test(entry.id) &&
        (entry.kind === "interactive" || entry.kind === "tool_continuation"),
    ) ||
    new Set(ids.map((entry) => entry.id)).size !== ids.length
  )
    throw new Error("Invalid local Kilo receipts");
  return ids;
}
