import { unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { openState } from "./state.ts";
import { validateRouterOrigin, writeRouterConfig } from "./router-config.ts";

const operation = process.argv[2];
const confirmAdmin = process.argv[4] === "--confirm-local-admin";
if (!(
  (operation === "set" &&
    (process.argv.length === 4 ||
      (process.argv.length === 5 && confirmAdmin))) ||
  (operation === "clear" && process.argv.length === 3)
)) {
  throw new Error(
    "Usage: node server/router-cli.ts set <loopback-origin> [--confirm-local-admin] < credential-file; or clear",
  );
}
const directory =
  process.env.CONSOLE_STATE_DIR ??
  join(homedir(), ".local", "share", "creatidy-console");
async function readCredential() {
  if (process.stdin.isTTY)
    throw new Error(
      "Provide the observer credential through standard input, not the terminal or command line",
    );
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    const part = Buffer.from(chunk);
    length += part.length;
    if (length > 4098) throw new Error("Invalid observer credential");
    chunks.push(part);
  }
  return Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "");
}
const origin =
  operation === "set" ? validateRouterOrigin(process.argv[3]!) : null;
const credential = origin === null ? null : await readCredential();
const { db } = openState(directory);
try {
  // Serialize against a browser save in the same instance state.
  db.exec("BEGIN IMMEDIATE");
  if (!db.prepare("SELECT id FROM owner WHERE id = 1").get())
    throw new Error("Set up the Console owner first");
  if (origin !== null && credential !== null) {
    writeRouterConfig(directory, origin, credential, confirmAdmin);
  } else {
    try {
      unlinkSync(join(directory, "router.json"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  db.exec("COMMIT");
} finally {
  db.close();
}
console.log(
  origin === null
    ? "Router connection removed."
    : "Router connection configured. Refresh it from Console.",
);
