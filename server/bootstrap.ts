import { createHash, randomBytes } from "node:crypto";
import { writeFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { openState } from "./state.ts";
import { hashOwnerPassword, validOwnerPassword } from "./owner-password.ts";

const operation = process.argv[2];
if (
  !["issue", "revoke-sessions", "recover-owner"].includes(operation ?? "") ||
  process.argv.length !== 3
) {
  throw new Error(
    "Usage: node server/bootstrap.ts issue|revoke-sessions|recover-owner",
  );
}

async function readRecoveryPassword() {
  if (process.stdin.isTTY)
    throw new Error("Provide the new password on private standard input");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    const bytes = Buffer.from(chunk);
    length += bytes.length;
    if (length > 4098) throw new Error("Invalid new owner password");
    chunks.push(bytes);
  }
  let password: string;
  try {
    password = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      .decode(Buffer.concat(chunks))
      .replace(/\r?\n$/, "");
  } catch {
    throw new Error("Invalid new owner password");
  }
  if (
    !validOwnerPassword(password) ||
    /[\r\n\0]/.test(password) ||
    Buffer.byteLength(JSON.stringify({ password })) > 4096
  )
    throw new Error(
      "New owner password must be a single line of 12 to 1024 characters",
    );
  return password;
}

const configuredDirectory = process.env.CONSOLE_STATE_DIR;
const recovering = operation === "recover-owner";
if (recovering && (!configuredDirectory || !isAbsolute(configuredDirectory)))
  throw new Error(
    "Set CONSOLE_STATE_DIR to the absolute active state directory",
  );
const directory =
  configuredDirectory ?? join(homedir(), ".local", "share", "creatidy-console");
const passwordHash = recovering
  ? await hashOwnerPassword(await readRecoveryPassword())
  : null;
const path = join(directory, "bootstrap-token");
const { db } = openState(directory, Date.now, recovering);
if (operation === "revoke-sessions" || recovering) {
  try {
    db.exec("BEGIN IMMEDIATE");
    if (passwordHash !== null) {
      const updated = db
        .prepare("UPDATE owner SET password_hash = ? WHERE id = 1")
        .run(passwordHash);
      if (updated.changes !== 1) throw new Error("No Console owner to recover");
      db.prepare(
        "DELETE FROM settings WHERE name IN ('bootstrap', 'login_attempts')",
      ).run();
    }
    db.prepare("DELETE FROM sessions").run();
    db.prepare(
      "INSERT OR REPLACE INTO settings (name, value) VALUES ('signing_key', ?)",
    ).run(randomBytes(32).toString("base64url"));
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
  console.log(
    `${recovering ? "Console owner password replaced. " : ""}All sessions revoked. Restart the application server before using it.`,
  );
  process.exit(0);
}
try {
  db.exec("BEGIN IMMEDIATE");
  if (db.prepare("SELECT id FROM owner WHERE id = 1").get()) {
    throw new Error("Owner already exists");
  }
  const token = randomBytes(32).toString("base64url");
  writeFileSync(path, `${token}\n`, { mode: 0o600, flag: "wx" });
  try {
    const digest = createHash("sha256").update(token).digest("hex");
    db.prepare(
      "INSERT OR REPLACE INTO settings (name, value) VALUES ('bootstrap', ?)",
    ).run(JSON.stringify({ digest, expires: Date.now() + 15 * 60_000 }));
    db.exec("COMMIT");
  } catch (error) {
    unlinkSync(path);
    throw error;
  }
  console.log(`Bootstrap authority written to ${path}; expires in 15 minutes.`);
} catch (error) {
  db.exec("ROLLBACK");
  throw error;
} finally {
  db.close();
}
