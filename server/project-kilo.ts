import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import {
  delimiter,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import { promisify } from "node:util";
import { openState } from "./state.ts";
import { readProjectProfile } from "./project-profile.ts";
import { readRouterConfig, validObserverCredential } from "./router-config.ts";
import {
  PrivateJsonPersistenceUncertain,
  privateFileRevision,
  projectReadExclusions,
  replaceDurablePrivateJson,
  replacePrivateJson,
} from "./project-kilo-files.ts";
import {
  providerId,
  scopedPermissions,
  validReasoningEffort,
} from "./project-kilo-plugin.ts";
import {
  credentialsPath,
  readProjectCredentialGeneration,
  readProjectCredentials,
  readProjectLaunch,
  runDirectory,
  settleProjectLaunch,
  stageProjectLaunch,
} from "./project-execution.ts";

const newId = () => randomBytes(16).toString("hex");
const approvedKilo = "7.8.40";
const installedKilo = ["/usr/local/bin/kilo", "/usr/bin/kilo"] as const;
const safePath = "/usr/local/bin:/usr/bin:/bin";
const localEnv = { PATH: safePath, LANG: "C.UTF-8" };
class LaunchRefused extends Error {}

// Only under the SQLite state-writer lock. Never follow staging symlinks.
function recoverCredentialStaging(directory: string) {
  for (const name of readdirSync(directory)) {
    if (
      /^project-router\.json\.[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.tmp$/.test(
        name,
      )
    )
      rmSync(join(directory, name), { force: true });
  }
}

function nativeKiloExecutable(path: string, managed: boolean) {
  if (!isAbsolute(path)) throw new Error();
  if (managed) {
    // lstat on every component rejects symlinks, including parent directories.
    for (let directory = dirname(path); ; directory = dirname(directory)) {
      const info = lstatSync(directory);
      if (!info.isDirectory() || info.uid !== 0 || info.mode & 0o022)
        throw new Error();
      if (directory === "/") break;
    }
  }
  const executable = managed ? path : realpathSync(path);
  const fd = openSync(
    executable,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = fstatSync(fd);
    const magic = Buffer.alloc(4);
    if (
      !info.isFile() ||
      (info.mode & 0o111) === 0 ||
      (managed && (info.uid !== 0 || (info.mode & 0o022) !== 0)) ||
      readSync(fd, magic, 0, magic.length, 0) !== 4 ||
      !magic.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
    )
      throw new Error();
    return executable;
  } finally {
    closeSync(fd);
  }
}

function* nativeKiloCandidates(
  override: string | undefined,
  workspace: string,
) {
  if (override !== undefined) {
    try {
      yield nativeKiloExecutable(override, false);
    } catch {
      throw new LaunchRefused(
        `Set CONSOLE_KILO_BINARY to the absolute path of the trusted native Kilo ${approvedKilo} Linux executable, not an npm shim or script.`,
      );
    }
    return;
  }
  for (const candidate of installedKilo) {
    try {
      const executable = nativeKiloExecutable(candidate, true);
      if (!insideCheckout(workspace, executable)) yield executable;
    } catch {
      // Missing or untrusted default candidates are not executed.
    }
  }
}

function acquireLaunchLock(directory: string) {
  const fd = openSync(
    join(directory, "project-launch.lock"),
    constants.O_RDONLY |
      constants.O_CREAT |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
    0o600,
  );
  try {
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      (info.mode & 0o077) !== 0 ||
      info.uid !== process.getuid?.()
    )
      throw new LaunchRefused(
        "The Kilo launch lock must be an owner-only regular file.",
      );
    // Both the launcher and Kilo hold this open file description, so an
    // interrupted launcher cannot unlock a child still writing receipts.
    const result = spawnSync("/usr/bin/flock", ["-n", "-E", "73", "3"], {
      env: localEnv,
      stdio: ["ignore", "ignore", "ignore", fd],
      timeout: 5000,
    });
    if (result.status === 73)
      throw new LaunchRefused(
        "A Kilo launch is already active for this Console state directory.",
      );
    if (result.status !== 0)
      throw new LaunchRefused(
        "Kilo launch requires util-linux flock and a lock-capable local state directory.",
      );
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function insideCheckout(workspace: string, directory: string) {
  const path = relative(realpathSync(workspace), realpathSync(directory));
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function exists(path: string) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

const execFileAsync = promisify(execFile);
const gitConfigEnv = {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

export async function readCheckoutGit(workspace: string, args: string[]) {
  const { stdout } = await execFileAsync("git", args, {
    cwd: workspace,
    env: {
      ...localEnv,
      ...gitConfigEnv,
    },
    encoding: "utf8",
    timeout: 2500,
    maxBuffer: 4096,
  });
  return stdout.replace(/\n$/, "");
}

function pathIdentity(path: string) {
  try {
    const info = lstatSync(path, { bigint: true });
    const target = info.isSymbolicLink()
      ? statSync(path, { bigint: true })
      : info;
    const key = `${info.dev}:${info.ino}:${target.dev}:${target.ino}${info.isSymbolicLink() ? `:${info.ctimeNs}` : ""}`;
    return target.isDirectory() ? key : `${key}:${target.ctimeNs}`;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function checkoutIdentity(
  workspace: string,
  repository: string,
  readGit: typeof readCheckoutGit,
) {
  try {
    if (realpathSync(workspace) !== workspace) return null;
    const gitEntry = join(workspace, ".git");
    const root = pathIdentity(workspace);
    const dotGit = pathIdentity(gitEntry);
    if (!root || !dotGit) return null;
    const resolvePaths = [
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--absolute-git-dir",
      "--git-path",
      "config",
    ];
    const resolved = await readGit(workspace, resolvePaths);
    const paths = resolved.split("\n");
    const [top, gitDir, config] = paths;
    if (
      paths.length !== 3 ||
      top !== workspace ||
      !gitDir ||
      !isAbsolute(gitDir) ||
      !config ||
      !isAbsolute(config)
    )
      return null;
    // Track Git's local configuration and linked worktree indirection, not
    // working-tree contents. The same stat-only check also runs under SQLite.
    const inputs = [
      workspace,
      gitEntry,
      gitDir,
      join(gitDir, "commondir"),
      config,
    ];
    const stamp = inputs.map(pathIdentity);
    if (stamp[0] !== root || stamp[1] !== dotGit || !stamp[2] || !stamp[4])
      return null;
    const current = () =>
      realpathSync(workspace) === workspace &&
      inputs.every((path, i) => pathIdentity(path) === stamp[i]);
    const keys = await readGit(workspace, [
      "config",
      "--file",
      config,
      "--no-includes",
      "--null",
      "--name-only",
      "--list",
    ]);
    if (
      keys
        .split("\0")
        .some((key) =>
          /^(?:include(?:if)?\.|url\..*\.(?:insteadOf|pushInsteadOf)$|extensions\.worktreeconfig$)/i.test(
            key,
          ),
        )
    )
      throw new LaunchRefused(
        "Use a direct Git origin without Git config includes, URL rewrites, or per-worktree config for this checkout.",
      );
    const origin = await readGit(workspace, [
      "remote",
      "get-url",
      "--all",
      "origin",
    ]);
    if (
      ![
        `https://forgejo.creatidy.com/${repository}`,
        `https://forgejo.creatidy.com/${repository}.git`,
        `ssh://git@forgejo.creatidy.com:2222/${repository}.git`,
      ].includes(origin)
    )
      return null;
    if ((await readGit(workspace, resolvePaths)) !== resolved || !current())
      return null;
    return { identity: `${root}:${origin}`, current };
  } catch (error) {
    if (error instanceof LaunchRefused) throw error;
    return null;
  }
}

async function readCredentialPair() {
  if (process.stdin.isTTY)
    throw new LaunchRefused(
      "Provide the two dedicated Router keys on standard input, not as command arguments.",
    );
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    const part = Buffer.from(chunk);
    length += part.length;
    if (length > 8196) throw new LaunchRefused("Invalid Router key input.");
    chunks.push(part);
  }
  const keys = Buffer.concat(chunks)
    .toString("utf8")
    .replace(/\r?\n$/, "")
    .split(/\r?\n/);
  const [inference, observer] = keys;
  if (
    keys.length !== 2 ||
    !inference ||
    !observer ||
    inference === observer ||
    !keys.every(validObserverCredential)
  )
    throw new LaunchRefused(
      "Provide one dedicated inference key followed by a distinct execution observer key.",
    );
  return { inference, observer };
}

export async function projectKiloCommand(
  resolveExecutables: (
    override: string | undefined,
    workspace: string,
  ) => Iterable<string> = nativeKiloCandidates,
  readGit = readCheckoutGit,
) {
  const args = process.argv.slice(2);
  const operation = args[0];
  const reasoningEffort = args.length === 4 ? args[3] : undefined;
  if (
    process.platform !== "linux" ||
    !(
      (args.length === 1 && operation === "clear") ||
      (args.length === 2 &&
        (operation === "configure" || operation === "launch")) ||
      (args.length === 4 &&
        operation === "launch" &&
        args[2] === "--reasoning-effort" &&
        validReasoningEffort(reasoningEffort))
    )
  )
    throw new LaunchRefused(
      "Use npm run kilo:project -- configure /path/to/checkout, launch /path/to/checkout [--reasoning-effort VALUE], or clear, on Linux or WSL2.",
    );
  const statePath = resolve(
    process.env.CONSOLE_STATE_DIR ??
      join(homedir(), ".local", "share", "creatidy-console"),
  );
  const workspace =
    operation === "clear" ? null : realpathSync(resolve(args[1]!));
  if (lstatSync(statePath).isSymbolicLink())
    throw new LaunchRefused(
      "The Console state directory must not be a symlink.",
    );
  const directory = realpathSync(statePath);
  if (workspace && insideCheckout(workspace, directory))
    throw new LaunchRefused(
      "Console state must be outside the project checkout.",
    );
  const { db } = openState(directory, Date.now, true);
  let temporary: string | undefined;
  let launchLock: number | undefined;
  try {
    if (operation === "clear") {
      db.exec("BEGIN IMMEDIATE");
      recoverCredentialStaging(directory);
      // An empty slot needs a new generation too, so it fences pending input.
      replaceDurablePrivateJson(credentialsPath(directory), {
        revision: newId(),
        cleared: true,
      });
      db.exec("COMMIT");
      console.log(
        "Stored project Router keys removed. Revoke them at the Router to stop existing Kilo launches.",
      );
      return;
    }
    const profile = readProjectProfile(db);
    if (!profile)
      throw new LaunchRefused(
        "Save a development project in Console before configuring or launching Kilo.",
      );
    const connection =
      operation === "configure" ? readRouterConfig(directory) : null;
    const credentialGeneration =
      operation === "configure"
        ? readProjectCredentialGeneration(directory)
        : null;
    const checkout =
      workspace &&
      (await checkoutIdentity(workspace, profile.repository, readGit));
    if (!workspace || !checkout)
      throw new LaunchRefused(
        "Use the root of a local checkout whose origin matches the saved Forgejo repository.",
      );

    if (operation === "configure") {
      if (!connection)
        throw new LaunchRefused(
          "Configure the Router connection in Console first.",
        );
      const keys = await readCredentialPair();
      const verified = await checkoutIdentity(
        workspace,
        profile.repository,
        readGit,
      );
      db.exec("BEGIN IMMEDIATE");
      if (
        readProjectProfile(db)?.revision !== profile.revision ||
        verified?.identity !== checkout.identity ||
        !verified.current() ||
        insideCheckout(workspace, directory)
      )
        throw new LaunchRefused(
          "Project configuration changed. Run the launcher again.",
        );
      const router = readRouterConfig(directory);
      if (
        router?.origin !== connection.origin ||
        router.fileRevision !== connection.fileRevision
      )
        throw new LaunchRefused(
          "Router connection changed. Verify the Router and configure its project keys again.",
        );
      if (readProjectCredentialGeneration(directory) !== credentialGeneration)
        throw new LaunchRefused(
          "Project Router keys changed while configuration was pending. Run configure again.",
        );
      if ([keys.inference, keys.observer].includes(router.credential))
        throw new LaunchRefused(
          "Do not reuse the Router inventory observer key.",
        );
      recoverCredentialStaging(directory);
      replaceDurablePrivateJson(credentialsPath(directory), {
        revision: newId(),
        origin: router.origin,
        connection: router.fileRevision,
        ...keys,
      });
      db.exec("COMMIT");
      console.log("Project Router keys configured for the connected Router.");
      return;
    }

    const keys = readProjectCredentials(directory);
    if (!keys)
      throw new LaunchRefused(
        "Configure dedicated project keys for the current Router first.",
      );
    if (
      !/^[A-Za-z0-9_][A-Za-z0-9_./:+-]{0,255}$/.test(profile.model) ||
      profile.model.startsWith("sr-pin:")
    )
      throw new LaunchRefused(
        "Select an exact logical Router model in Console.",
      );
    if (
      exists("/etc/kilo") ||
      [".kilo", ".kilocode"].some((name) =>
        exists(join(workspace, name, "mcp.json")),
      )
    )
      throw new LaunchRefused(
        "This scoped profile does not launch with managed Kilo settings or legacy workspace MCP configuration.",
      );

    launchLock = acquireLaunchLock(directory);
    temporary = mkdtempSync(join(tmpdir(), "console-kilo-"));
    if (insideCheckout(workspace, temporary))
      throw new LaunchRefused(
        "Console state and the temporary Kilo home must be outside the project checkout.",
      );
    const model = `${providerId}/${profile.model}`;
    const input = join(temporary, "launch.json");
    const config = {
      plugin: [new URL("./project-kilo-plugin.ts", import.meta.url).href],
      enabled_providers: [providerId],
      model,
      small_model: model,
      autoupdate: false,
      share: "disabled",
      snapshot: false,
      permission: scopedPermissions,
    };
    const env = {
      ...localEnv,
      ...gitConfigEnv,
      PATH:
        (process.env.PATH ?? safePath)
          .split(delimiter)
          .filter(isAbsolute)
          .join(delimiter) || safePath,
      HOME: temporary,
      XDG_CONFIG_HOME: join(temporary, "config"),
      XDG_DATA_HOME: join(temporary, "data"),
      XDG_STATE_HOME: join(temporary, "state"),
      XDG_CACHE_HOME: join(temporary, "cache"),
      TERM: process.env.TERM || "xterm-256color",
      KILO_NO_DAEMON: "1",
      KILO_DISABLE_MODELS_FETCH: "1",
      KILO_DISABLE_PROJECT_CONFIG: "1",
      KILO_DISABLE_AUTOUPDATE: "1",
      KILO_TELEMETRY_LEVEL: "off",
      CONSOLE_KILO_INPUT: input,
      KILO_CONFIG_CONTENT: JSON.stringify(config),
    };
    const override = process.env.CONSOLE_KILO_BINARY;
    let executable: string | undefined;
    for (const candidate of resolveExecutables(override, workspace)) {
      try {
        const version = execFileSync(candidate, ["--version"], {
          env: { ...env, PATH: safePath },
          cwd: temporary,
          timeout: 5000,
          maxBuffer: 4096,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
        if (version === approvedKilo) {
          executable = candidate;
          break;
        }
      } catch {
        // Skip a failed version probe without reporting subprocess output.
      }
    }
    if (!executable)
      throw new LaunchRefused(
        override === undefined
          ? `Install native Kilo CLI ${approvedKilo} as a direct, root-owned executable at ${installedKilo.join(" or ")}, or set CONSOLE_KILO_BINARY to a trusted absolute path.`
          : `CONSOLE_KILO_BINARY must point to a trusted native Kilo CLI ${approvedKilo} executable.`,
      );
    let exclusions;
    try {
      exclusions = projectReadExclusions(workspace);
    } catch {
      throw new LaunchRefused(
        "Cannot verify the checkout's Kilo read exclusions.",
      );
    }
    const id = newId();
    const run = runDirectory(directory, id);
    settleProjectLaunch(directory, db);
    const verified = await checkoutIdentity(
      workspace,
      profile.repository,
      readGit,
    );
    db.exec("BEGIN IMMEDIATE");
    try {
      if (
        readProjectProfile(db)?.revision !== profile.revision ||
        readProjectCredentials(directory)?.revision !== keys.revision
      )
        throw new LaunchRefused(
          "Project configuration changed. Run the launcher again.",
        );
      if (
        verified?.identity !== checkout.identity ||
        !verified.current() ||
        insideCheckout(workspace, directory) ||
        insideCheckout(workspace, temporary)
      )
        throw new LaunchRefused(
          "The project checkout changed during Kilo startup. Verify its Git origin and launch again.",
        );
      const previous = readProjectLaunch(db, true);
      const pairPath = credentialsPath(directory);
      const pairRevision = privateFileRevision(pairPath);
      if (!pairRevision)
        throw new LaunchRefused("Project credential state is unavailable.");
      mkdirSync(run, { mode: 0o700 });
      replacePrivateJson(input, {
        workspace,
        exclusions,
        origin: keys.origin,
        model: profile.model,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort }),
        receipt: join(run, "ids.json"),
        connection: {
          path: join(directory, "router.json"),
          revision: keys.connection,
        },
        pair: { path: pairPath, revision: pairRevision },
      });
      stageProjectLaunch(db, {
        id,
        profile: profile.revision,
        credentials: keys.revision,
      });
      db.exec("COMMIT");
      if (previous)
        rmSync(runDirectory(directory, previous.id), {
          recursive: true,
          force: true,
        });
    } catch (error) {
      if (db.isTransaction) {
        db.exec("ROLLBACK");
        rmSync(run, { recursive: true, force: true });
      }
      throw error;
    }
    const child = spawn(executable, [workspace, "--model", model], {
      env,
      cwd: temporary,
      stdio: ["inherit", "inherit", "inherit", launchLock, "pipe"],
    });
    const secret = child.stdio[4] as NodeJS.WritableStream;
    secret.on("error", () => {
      /* An exiting child may close the pipe early. */
    });
    secret.end(`${keys.inference}\n`);
    const stop = (signal: NodeJS.Signals) => child.kill(signal);
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    for (const signal of signals) process.on(signal, stop);
    try {
      process.exitCode = await new Promise<number>((resolveChild) => {
        child.once("error", () => resolveChild(1));
        child.once("close", (code, signal) =>
          resolveChild(code ?? (signal === "SIGINT" ? 130 : 1)),
        );
      });
      if (process.exitCode !== 0 && process.exitCode !== 130)
        console.error("The local Kilo process exited unsuccessfully.");
    } finally {
      for (const signal of signals) process.off(signal, stop);
      settleProjectLaunch(directory, db, id);
    }
  } catch (error) {
    if (error instanceof PrivateJsonPersistenceUncertain)
      throw new LaunchRefused(
        "The local project Router key change may have taken effect, but its persistence could not be confirmed.",
      );
    throw error;
  } finally {
    try {
      db.close();
      if (temporary) rmSync(temporary, { recursive: true, force: true });
    } finally {
      if (launchLock !== undefined) closeSync(launchLock);
    }
  }
}

if (import.meta.main) {
  try {
    await projectKiloCommand();
  } catch (error) {
    // Filesystem, SQLite and child process errors can contain private paths.
    console.error(
      error instanceof LaunchRefused
        ? error.message
        : "Local Kilo operation failed. Check the Console state and local checkout.",
    );
    process.exitCode = 1;
  }
}
