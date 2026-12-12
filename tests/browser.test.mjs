import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { expect, it } from "vitest";

const run = promisify(execFile);
const chrome = "/usr/bin/google-chrome";

it.skipIf(!existsSync(chrome))(
  "exercises local browser setup, login, restart and logout",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "console-browser-"));
    const state = join(directory, "state");
    const assets = join(directory, "dist");
    const env = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: directory,
      TMPDIR: directory,
      XDG_CONFIG_HOME: join(directory, "config"),
      XDG_CACHE_HOME: join(directory, "cache"),
      CONSOLE_STATE_DIR: state,
      CONSOLE_STATIC_DIR: assets,
    };
    let browser;
    let server;
    let upstream;
    async function stopServer() {
      if (
        !server?.pid ||
        server.exitCode !== null ||
        server.signalCode !== null
      )
        return;
      const exited = new Promise((resolve) => server.once("exit", resolve));
      server.kill("SIGTERM");
      const timer = setTimeout(() => server.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(timer);
    }
    try {
      await run(
        process.execPath,
        ["node_modules/vite/bin/vite.js", "build", "--outDir", assets],
        { env, timeout: 30000 },
      );
      await run(process.execPath, ["server/bootstrap.ts", "issue"], {
        env,
        timeout: 10000,
      });
      const authority = readFileSync(
        join(state, "bootstrap-token"),
        "utf8",
      ).trim();
      const listener = createServer();
      await new Promise((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(0, "127.0.0.1", resolve);
      });
      const origin = `http://localhost:${listener.address().port}`;
      await new Promise((resolve, reject) =>
        listener.close((error) => (error ? reject(error) : resolve())),
      );
      async function startServer() {
        server = spawn(process.execPath, ["server/main.ts"], {
          env: { ...env, CONSOLE_ORIGIN: origin },
          stdio: "ignore",
        });
        server.on("error", () => {});
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          if (
            !server.pid ||
            server.exitCode !== null ||
            server.signalCode !== null
          )
            throw new Error("Application server exited");
          try {
            if (
              (
                await fetch(`${origin}/api/session`, {
                  signal: AbortSignal.timeout(1000),
                })
              ).ok
            )
              return;
          } catch {
            /* retry bounded local readiness */
          }
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error("Application server readiness timed out");
      }
      await startServer();
      browser = await chromium.launch({
        executablePath: chrome,
        headless: true,
        chromiumSandbox: true,
        env,
        args: [
          "--disable-background-networking",
          "--disable-component-update",
          "--proxy-server=127.0.0.1:9",
          "--host-resolver-rules=MAP localhost 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
        ],
      });
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.clock.install();
      const hasFocus = (locator) =>
        locator.evaluate((node) => node === document.activeElement);
      const assertReflow = async () => {
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth),
        ).toBe(page.viewportSize().width);
      };
      await page.route("**/api/session", (route) => route.abort("failed"));
      await page.goto(origin);
      await page
        .getByRole("alert")
        .getByText(/Console is disconnected/)
        .waitFor();
      expect(
        await page.getByText("Checking the local application session.").count(),
      ).toBe(0);
      await page.keyboard.press("Tab");
      const skipLink = page.getByRole("link", { name: "Skip to main content" });
      expect(await hasFocus(skipLink)).toBe(true);
      await page.keyboard.press("Enter");
      expect(await hasFocus(page.getByRole("main"))).toBe(true);
      await page.unroute("**/api/session");
      await page.keyboard.press("Tab");
      expect(
        await hasFocus(page.getByRole("button", { name: "Try again" })),
      ).toBe(true);
      await page.keyboard.press("Enter");
      await page
        .getByRole("heading", { name: "Set up your console" })
        .waitFor();
      expect(
        await hasFocus(
          page.getByRole("heading", { name: "Set up your console" }),
        ),
      ).toBe(true);
      const slowStart = await context.newPage();
      const releaseSession = Promise.withResolvers();
      await slowStart.route("**/api/session", async (route) => {
        await releaseSession.promise;
        await route.continue();
      });
      await slowStart.goto(origin);
      const startupSkip = slowStart.getByRole("link", {
        name: "Skip to main content",
      });
      try {
        await startupSkip.waitFor({ state: "attached" });
        await slowStart.keyboard.press("Tab");
        expect(await hasFocus(startupSkip)).toBe(true);
        expect(
          await slowStart
            .getByRole("button", { name: "Try again" })
            .isDisabled(),
        ).toBe(true);
      } finally {
        releaseSession.resolve();
      }
      await slowStart
        .getByRole("heading", { name: "Set up your console" })
        .waitFor();
      expect(await hasFocus(startupSkip)).toBe(true);
      await slowStart.close();
      await page.bringToFront();
      await page.setViewportSize({ width: 320, height: 640 });
      await assertReflow();
      expect(
        await page.evaluate(() =>
          fetch("/api/application").then((response) => response.status),
        ),
      ).toBe(401);
      await page.getByLabel("Setup authority").fill(authority);
      await page
        .getByLabel("Owner password", { exact: true })
        .fill("synthetic-owner-password");
      await page
        .getByLabel("Confirm owner password")
        .fill("synthetic-mismatched-password");
      await page.getByRole("button", { name: "Create owner" }).press("Enter");
      await page
        .getByRole("alert")
        .getByText("Passwords do not match.")
        .waitFor();
      const confirmation = page.getByLabel("Confirm owner password");
      expect(await hasFocus(confirmation)).toBe(true);
      expect(await confirmation.getAttribute("aria-invalid")).toBe("true");
      expect(await confirmation.getAttribute("aria-describedby")).toBe(
        "session-error",
      );
      await confirmation.fill("synthetic-owner-password");
      expect(await confirmation.getAttribute("aria-invalid")).toBeNull();
      expect(await page.getByText("Passwords do not match.").count()).toBe(0);
      await page.getByRole("button", { name: "Create owner" }).click();
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      expect(
        await hasFocus(page.getByRole("heading", { name: "Sign in" })),
      ).toBe(true);
      expect(existsSync(join(state, "bootstrap-token"))).toBe(false);
      await page
        .getByLabel("Owner password", { exact: true })
        .fill("synthetic-owner-password");
      const switchVisibility = (value) =>
        page.evaluate((value) => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value,
          });
          document.dispatchEvent(new Event("visibilitychange"));
        }, value);
      const loginStarted = Promise.withResolvers();
      const releaseLogin = Promise.withResolvers();
      const heldLogin = async (route) => {
        loginStarted.resolve();
        await releaseLogin.promise;
        await route.continue();
      };
      await page.route("**/api/login", heldLogin);
      const loginResponse = page.waitForResponse(`${origin}/api/login`);
      await page.getByRole("button", { name: "Sign in" }).press("Enter");
      try {
        await loginStarted.promise;
        await switchVisibility("hidden");
      } finally {
        releaseLogin.resolve();
      }
      expect((await loginResponse).status()).toBe(200);
      await page.unroute("**/api/login", heldLogin);
      await page.getByRole("heading", { name: "Your console" }).waitFor();
      expect(
        await hasFocus(page.getByRole("heading", { name: "Your console" })),
      ).toBe(false);
      await switchVisibility("visible");
      await page.getByRole("heading", { name: "Operator overview" }).waitFor();
      await page
        .getByText(/No supported local Kernel snapshot capability/)
        .waitFor();
      await page.getByText("No offline file inspected.").waitFor();
      expect(
        await hasFocus(page.getByRole("heading", { name: "Your console" })),
      ).toBe(true);
      await page.emulateMedia({
        forcedColors: "active",
        reducedMotion: "reduce",
      });
      for (const [linkName, headingName] of [
        ["Resources", "Router observer"],
        ["Work and decisions", "Kernel snapshot"],
        ["Offline evidence", "Model Intelligence offline file"],
        ["Proposal and command history", "Kernel owner actions"],
        ["Development project", "Development project"],
      ]) {
        await page
          .getByRole("link", { name: linkName, exact: true })
          .press("Enter");
        const heading = page.getByRole("heading", {
          name: headingName,
          exact: true,
        });
        expect(await hasFocus(heading)).toBe(true);
        expect(
          await heading.evaluate((node) => getComputedStyle(node).outlineStyle),
        ).toBe("solid");
      }
      const ax = await page.getByRole("main").ariaSnapshot();
      for (const entry of [
        'heading "Your console" [level=1]',
        'navigation "Operator views"',
        'region "Router observer"',
        'region "Kernel snapshot"',
        'region "Model Intelligence offline file"',
        'region "Kernel owner actions"',
        'heading "Command history" [level=3]',
      ])
        expect(ax).toContain(entry);
      await assertReflow();
      await page.emulateMedia({ forcedColors: null, reducedMotion: null });
      await page.setViewportSize({ width: 1280, height: 720 });
      await switchVisibility("hidden");
      await switchVisibility("visible");
      expect(
        await page
          .getByText(/No supported local Kernel snapshot capability/)
          .isVisible(),
      ).toBe(true);
      await page.evaluate(() =>
        Reflect.deleteProperty(document, "visibilityState"),
      );
      await page
        .getByRole("button", { name: "Open project profile" })
        .press("Enter");
      const project = page.getByRole("form", { name: "Project profile" });
      const repository = project.getByLabel("Forgejo repository");
      const model = project.getByLabel("Router model ID (manual choice)");
      await repository.fill("example/synthetic-project");
      await model.fill("sr-pin:synthetic/compact+v1");
      await project
        .getByRole("button", { name: "Save project profile" })
        .press("Enter");
      await page.getByText("Project profile saved.", { exact: true }).waitFor();
      await model.focus();
      await switchVisibility("hidden");
      await project.waitFor({ state: "detached" });
      await switchVisibility("visible");
      expect(await project.count()).toBe(0);
      expect(
        await hasFocus(
          page.getByRole("button", { name: "Open project profile" }),
        ),
      ).toBe(true);
      await page
        .getByRole("button", { name: "Open project profile" })
        .press("Enter");
      await page
        .getByText("Saved project profile loaded.", { exact: true })
        .waitFor();
      expect(await repository.inputValue()).toBe("example/synthetic-project");
      expect(await model.inputValue()).toBe("sr-pin:synthetic/compact+v1");
      const checkLaunch = page.getByRole("button", {
        name: "Check latest launch",
      });
      const launchStatus = page.getByRole("status", {
        name: "Kilo execution check",
      });
      await checkLaunch.press("Enter");
      await launchStatus
        .getByText(
          /Configure the dedicated inference and execution observer keys/,
        )
        .waitFor();
      await page.route(
        "**/api/project-execution",
        async (route) => {
          expect(route.request().method()).toBe("POST");
          expect(route.request().postData()).toBeNull();
          await route.fulfill({
            json: {
              status: "checked",
              selected: {
                repository: "example/synthetic-project",
                model: "selected-logical",
              },
              requests: [
                {
                  status: "confirmed",
                  kind: "interactive",
                  target: {
                    resource_id: "resource",
                    provider: "strata",
                    model: "actual-backend",
                    variant: "unconfigured",
                  },
                },
                { status: "unverified", kind: "tool_continuation" },
              ],
            },
          });
        },
        { times: 1 },
      );
      await checkLaunch.press("Enter");
      await page.getByText(/Selected for launch: selected-logical/).waitFor();
      await page.getByText(/Executed Router target: actual-backend/).waitFor();
      await page
        .getByText(/Tool continuation: Router did not confirm this request/)
        .waitFor();
      const historical = page.getByRole("group", {
        name: "Historical Kilo execution snapshot",
      });
      await historical
        .getByText(/Later launches or connection changes are not reflected/)
        .waitFor();
      const firstCheck = await historical
        .locator("time")
        .getAttribute("datetime");
      expect(firstCheck).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      // The next check sees a superseding CLI launch of the same saved profile.
      await page.route(
        "**/api/project-execution",
        async (route) => {
          await route.fulfill({
            json: {
              status: "checked",
              selected: {
                repository: "example/synthetic-project",
                model: "selected-logical",
              },
              requests: [],
            },
          });
        },
        { times: 1 },
      );
      expect(await historical.locator("time").getAttribute("datetime")).toBe(
        firstCheck,
      );
      await checkLaunch.press("Enter");
      await launchStatus
        .getByText("No completed Kilo request captured yet.")
        .waitFor();
      expect(await historical.getByText(/Executed Router target/).count()).toBe(
        0,
      );
      async function interruptProfileSave(nextModel, interrupt) {
        const receiptReady = Promise.withResolvers();
        const releaseReceipt = Promise.withResolvers();
        const holdProfileReceipt = async (route) => {
          try {
            const upstream = await route.fetch({ timeout: 4000 });
            receiptReady.resolve(upstream.status());
            await releaseReceipt.promise;
            await route.fulfill({ response: upstream });
          } catch (error) {
            receiptReady.resolve(String(error));
          }
        };
        await page.route("**/api/project-profile", holdProfileReceipt, {
          times: 1,
        });
        try {
          await model.fill(nextModel);
          await project
            .getByRole("button", { name: "Save project profile" })
            .press("Enter");
          expect(await receiptReady.promise).toBe(200);
          await interrupt();
          await project.waitFor({ state: "detached" });
          await page
            .getByText(
              "The save was not confirmed. Reopen the editor to check the saved profile before retrying.",
              { exact: true },
            )
            .waitFor();
        } finally {
          releaseReceipt.resolve();
          await page.unroute("**/api/project-profile", holdProfileReceipt);
        }
        await page
          .getByRole("button", { name: "Open project profile" })
          .press("Enter");
        await page
          .getByText("Saved project profile loaded.", { exact: true })
          .waitFor();
        expect(await model.inputValue()).toBe(nextModel);
      }
      await interruptProfileSave("sr-pin:synthetic/hidden", async () => {
        await switchVisibility("hidden");
        await project.waitFor({ state: "detached" });
        await switchVisibility("visible");
      });
      const failLogout = (route) => route.fulfill({ status: 503 });
      await page.route("**/api/logout", failLogout);
      try {
        await interruptProfileSave("sr-pin:synthetic/changed", async () => {
          await page
            .getByRole("button", { name: "Log out", exact: true })
            .press("Enter");
          await page
            .getByText(
              "Logout could not be confirmed. Check the server connection.",
              { exact: true },
            )
            .waitFor();
        });
      } finally {
        await page.unroute("**/api/logout", failLogout);
      }
      const requestHeld = Promise.withResolvers();
      const forwardSave = Promise.withResolvers();
      const lateReceipt = Promise.withResolvers();
      const holdProfileRequest = async (route) => {
        requestHeld.resolve();
        await forwardSave.promise;
        try {
          const upstream = await route.fetch({ timeout: 4000 });
          lateReceipt.resolve(upstream.status());
          await route.fulfill({ response: upstream });
        } catch (error) {
          lateReceipt.resolve(String(error));
        }
      };
      await page.route("**/api/project-profile", holdProfileRequest, {
        times: 1,
      });
      const openProfile = page.getByRole("button", {
        name: "Open project profile",
      });
      const closeProfile = page.getByRole("button", {
        name: "Close project profile",
      });
      const failProfileSessionCheck = (route) => route.fulfill({ status: 503 });
      const failedCheck = page.getByText(
        "Session check failed. Unsaved edits were discarded. Reopen the editor to try again.",
        { exact: true },
      );
      const unconfirmedProfile = page.getByText(
        "The save was not confirmed. Reopen the editor to check the saved profile before retrying.",
        { exact: true },
      );
      try {
        await model.fill("sr-pin:synthetic/late");
        await project
          .getByRole("button", { name: "Save project profile" })
          .press("Enter");
        await requestHeld.promise;
        await closeProfile.press("Enter");
        await openProfile.press("Enter");
        await page
          .getByText(
            "The earlier save is still unconfirmed. The fields below are an editable draft, not a live view of the saved profile. Reopen the editor to read the saved profile again.",
            { exact: true },
          )
          .waitFor();
        expect(await model.inputValue()).toBe("sr-pin:synthetic/changed");
        await model.fill("https://example.invalid/not-a-model");
        await project
          .getByRole("button", { name: "Save project profile" })
          .press("Enter");
        await page
          .getByText(
            "Use a repository in owner/name form and an exact Router model ID, not URLs or credentials.",
            { exact: true },
          )
          .waitFor();
        expect(
          await page
            .getByText(/editable draft, not a live view of the saved profile/)
            .isVisible(),
        ).toBe(true);
        expect(await model.inputValue()).toBe(
          "https://example.invalid/not-a-model",
        );
        await page.route(
          "**/api/kernel/session-check",
          failProfileSessionCheck,
        );
        try {
          await failedCheck.waitFor({ timeout: 8000 });
          await unconfirmedProfile.waitFor();
          expect(await project.count()).toBe(0);
        } finally {
          await page.unroute(
            "**/api/kernel/session-check",
            failProfileSessionCheck,
          );
        }
        forwardSave.resolve();
        expect(await lateReceipt.promise).toBe(200);
      } finally {
        forwardSave.resolve();
        await page.unroute("**/api/project-profile", holdProfileRequest);
      }
      await openProfile.press("Enter");
      await page
        .getByText("Saved project profile loaded.", { exact: true })
        .waitFor();
      expect(await model.inputValue()).toBe("sr-pin:synthetic/late");
      expect(
        await page.getByText(/The earlier save is still unconfirmed/).count(),
      ).toBe(0);
      await page.route(
        "**/api/project-profile",
        (route) => route.fulfill({ status: 409 }),
        { times: 1 },
      );
      await page.route("**/api/kernel/session-check", failProfileSessionCheck);
      try {
        await model.fill("unsaved-synthetic-model");
        await project
          .getByRole("button", { name: "Save project profile" })
          .press("Enter");
        await page
          .getByText(
            "The saved profile changed. Close and reopen the editor before saving again.",
            { exact: true },
          )
          .waitFor();
        await failedCheck.waitFor({ timeout: 8000 });
        expect(await project.count()).toBe(0);
        expect(await unconfirmedProfile.count()).toBe(0);
        expect(await hasFocus(openProfile)).toBe(true);
      } finally {
        await page.unroute(
          "**/api/kernel/session-check",
          failProfileSessionCheck,
        );
      }
      await page
        .getByRole("button", { name: "Open project profile" })
        .press("Enter");
      await page
        .getByText("Saved project profile loaded.", { exact: true })
        .waitFor();
      expect(await model.inputValue()).toBe("sr-pin:synthetic/late");
      await page.route(
        "**/api/project-execution",
        (route) =>
          route.fulfill({
            json: {
              status: "checked",
              selected: {
                repository: "example/project",
                model: "synthetic-before-busy",
              },
              requests: [],
            },
          }),
        { times: 1 },
      );
      await page
        .getByRole("button", { name: "Check latest launch" })
        .press("Enter");
      const historicalDuringCheck = page.getByRole("group", {
        name: "Historical Kilo execution snapshot",
      });
      await historicalDuringCheck.waitFor();
      const verifying = Promise.withResolvers();
      const verify = Promise.withResolvers();
      const holdVerification = async (route) => {
        verifying.resolve();
        await verify.promise;
        await route.continue();
      };
      const saveProject = project.getByRole("button", {
        name: "Save project profile",
      });
      await page.route("**/api/kernel/session-check", holdVerification, {
        times: 1,
      });
      // Capture attempts synchronously, including events sent to hidden controls.
      await page.evaluate(() => {
        const fetch = window.fetch;
        window.profileVerificationAttempts = 0;
        window.restoreProfileFetch = () => {
          window.fetch = fetch;
          delete window.profileVerificationAttempts;
          delete window.restoreProfileFetch;
        };
        window.fetch = (...args) => {
          if (
            args[0] === "/api/project-execution" ||
            (args[0] === "/api/project-profile" && args[1]?.method === "POST")
          )
            window.profileVerificationAttempts++;
          return fetch(...args);
        };
      });
      try {
        await verifying.promise;
        await page
          .getByText("Verifying your session.", { exact: true })
          .waitFor();
        expect(await historicalDuringCheck.count()).toBe(0);
        expect(await checkLaunch.getAttribute("aria-disabled")).toBe("true");
        expect(
          await checkLaunch.evaluate(
            (button) => button === document.activeElement,
          ),
        ).toBe(true);
        expect(await saveProject.getAttribute("aria-disabled")).toBe("true");
        await page.evaluate(() => {
          Array.from(document.querySelectorAll("button"))
            .find((button) => button.textContent === "Check latest launch")
            .dispatchEvent(new MouseEvent("click", { bubbles: true }));
          document
            .querySelector("#project-model")
            .form.dispatchEvent(
              new Event("submit", { bubbles: true, cancelable: true }),
            );
        });
        expect(
          await page.evaluate(() => window.profileVerificationAttempts),
        ).toBe(0);
      } finally {
        verify.resolve();
      }
      await historicalDuringCheck.waitFor();
      expect(
        await checkLaunch.evaluate(
          (button) => button === document.activeElement,
        ),
      ).toBe(true);
      await model.fill("synthetic-unsaved-while-busy");
      await model.focus();
      const busyNotice = page.getByText(
        /Console is busy checking your session/,
      );
      const writer = new DatabaseSync(join(state, "console.sqlite"));
      try {
        writer.exec("BEGIN IMMEDIATE");
        await busyNotice.waitFor({ timeout: 8500 });
        expect(
          await busyNotice.evaluate(
            (notice) => notice === document.activeElement,
          ),
        ).toBe(true);
        expect(await project.count()).toBe(0);
        expect(await historicalDuringCheck.count()).toBe(0);
        expect(
          await page
            .getByRole("button", { name: "Check latest launch" })
            .count(),
        ).toBe(0);
        const hiddenDraft = page.locator("#project-model");
        expect(await hiddenDraft.inputValue()).toBe(
          "synthetic-unsaved-while-busy",
        );
        // Even a submit event dispatched directly on the hidden form is fenced.
        let writesWhileBusy = 0;
        const rejectSave = (route) => {
          writesWhileBusy++;
          return route.fulfill({ status: 500 });
        };
        await page.route("**/api/project-profile", rejectSave);
        try {
          await hiddenDraft.evaluate((input) =>
            input.form.dispatchEvent(
              new Event("submit", { bubbles: true, cancelable: true }),
            ),
          );
          expect(writesWhileBusy).toBe(0);
        } finally {
          await page.unroute("**/api/project-profile", rejectSave);
        }
      } finally {
        if (writer.isTransaction) writer.exec("ROLLBACK");
        writer.close();
      }
      await busyNotice.waitFor({ state: "hidden", timeout: 8500 });
      expect(
        await model.evaluate((input) => input === document.activeElement),
      ).toBe(true);
      expect(await model.inputValue()).toBe("synthetic-unsaved-while-busy");
      expect(await historicalDuringCheck.count()).toBe(0);
      const pendingRecovery = Promise.withResolvers();
      const confirmRecovery = Promise.withResolvers();
      const holdRecovery = async (route) => {
        pendingRecovery.resolve();
        await confirmRecovery.promise;
        await route.continue();
      };
      const saveWriter = new DatabaseSync(join(state, "console.sqlite"));
      try {
        await page.route("**/api/kernel/session-check", holdRecovery, {
          times: 1,
        });
        saveWriter.exec("BEGIN IMMEDIATE");
        const rejected = page.waitForResponse(
          (response) =>
            response.url() === `${origin}/api/project-profile` &&
            response.request().method() === "POST",
        );
        await saveProject.press("Enter");
        const response = await rejected;
        expect(response.status()).toBe(503);
        expect((await response.json()).code).toBe("project_save_busy");
        // The busy UI must come from the save response, not the held poll.
        await busyNotice.waitFor({ timeout: 3000 });
        expect(
          await busyNotice.evaluate(
            (notice) => notice === document.activeElement,
          ),
        ).toBe(true);
        const close = page.getByRole("button", {
          name: "Close project profile",
        });
        await close.focus();
        expect(await project.count()).toBe(0);
        expect(await page.locator("#project-model").inputValue()).toBe(
          "synthetic-unsaved-while-busy",
        );
        const saved = saveWriter
          .prepare(
            "SELECT value FROM settings WHERE name = 'project_profile_v1'",
          )
          .get();
        expect(JSON.parse(saved.value).model).toBe("sr-pin:synthetic/late");
        saveWriter.exec("ROLLBACK");
        await pendingRecovery.promise;
        expect(await busyNotice.isVisible()).toBe(true);
        expect(await checkLaunch.count()).toBe(0);
      } finally {
        if (saveWriter.isTransaction) saveWriter.exec("ROLLBACK");
        saveWriter.close();
        confirmRecovery.resolve();
      }
      await page
        .getByText("The profile was not saved. You can retry the save.")
        .waitFor();
      expect(
        await page.evaluate(() => window.profileVerificationAttempts),
      ).toBe(1);
      expect(await model.inputValue()).toBe("synthetic-unsaved-while-busy");
      expect(
        await page
          .getByRole("button", { name: "Close project profile" })
          .evaluate((button) => button === document.activeElement),
      ).toBe(true);
      await saveProject.press("Enter");
      await page.getByText("Project profile saved.", { exact: true }).waitFor();
      await page.evaluate(() => window.restoreProfileFetch());
      await page
        .getByRole("button", { name: "Close project profile" })
        .press("Enter");
      await page.evaluate(() =>
        Reflect.deleteProperty(document, "visibilityState"),
      );
      const remote = await browser.newPage();
      const remoteOrigin = "https://console.example.invalid";
      const remoteUploads = [];
      try {
        await remote.route(`${remoteOrigin}/**`, async (route) => {
          const { pathname } = new URL(route.request().url());
          if (pathname === "/api/session") {
            await route.fulfill({
              json: {
                configured: true,
                authenticated: true,
                miInspectionOrigin: remoteOrigin,
              },
            });
          } else if (pathname.startsWith("/api/mi/inspect-")) {
            remoteUploads.push(pathname);
            await route.fulfill({ json: { status: "rejected" } });
          } else if (pathname.startsWith("/api/")) {
            await route.fulfill({ json: { status: "unavailable" } });
          } else {
            const asset = await fetch(`${origin}${pathname}`);
            await route.fulfill({
              status: asset.status,
              contentType: asset.headers.get("content-type"),
              body: Buffer.from(await asset.arrayBuffer()),
            });
          }
        });
        await remote.goto(remoteOrigin);
        await remote.getByRole("heading", { name: "Your console" }).waitFor();
        const file = {
          name: "synthetic.json",
          mimeType: "application/json",
          buffer: Buffer.from("{}"),
        };
        const empty = remote.locator("#mi-snapshot-file");
        const current = remote.locator("#mi-publication-file");
        const previous = remote.locator("#mi-previous-file");
        if ((await empty.count()) && (await empty.isEnabled())) {
          const sent = remote.waitForResponse("**/api/mi/inspect-empty");
          await empty.setInputFiles(file);
          await sent;
          await remote.getByText(/The file or reference is invalid/).waitFor();
        }
        if ((await current.count()) && (await current.isEnabled())) {
          await remote.locator("#mi-digest").fill("a".repeat(64));
          await remote.locator("#mi-previous-digest").fill("b".repeat(64));
          for (const compare of [false, true]) {
            if (compare) await previous.setInputFiles(file);
            const sent = remote.waitForResponse(
              "**/api/mi/inspect-publication",
            );
            await current.setInputFiles(file);
            await sent;
            await remote
              .getByText(/The file or reference is invalid/)
              .waitFor();
          }
        }
        expect.soft(remoteUploads).toEqual([]);
        expect
          .soft(
            await remote
              .getByText(/Offline MI inspection is unavailable/)
              .count(),
          )
          .toBe(1);
        expect
          .soft(await remote.locator('input[type="file"]:enabled').count())
          .toBe(0);
      } finally {
        await remote.close();
      }
      await page
        .getByText(/Selected files are sent to the authenticated local Console/)
        .waitFor();
      expect(
        await page
          .locator('section[aria-labelledby="mi-snapshot-heading"] p code')
          .first()
          .textContent(),
      ).toBe(origin);
      await page
        .getByRole("heading", { name: "Kernel owner actions" })
        .waitFor();
      await page
        .getByText(
          "Unavailable: no verified Kernel owner capability is connected. Console login does not grant Kernel authority.",
        )
        .waitFor();
      expect(
        await page
          .getByRole("button", { name: /approve|stop|reconcile|start/i })
          .count(),
      ).toBe(0);
      const mi = {
        schema: "mi.operator-working/1",
        product: "model-intelligence",
        instance: '<img src=x onerror="window.miInjected=1">',
        evaluated_at: "2026-11-13T00:00:00Z",
        capabilities: {
          reads: ["status", "inspect", "export"],
          commands: [],
          replay: false,
        },
        publication: {
          state: "empty",
          reference: null,
          artifact: null,
          diagnostics: [],
        },
        health: {
          state: "missing",
          sha256: null,
          data: null,
          correlation: "unavailable",
        },
        facts: {
          latest: [],
          future: [],
          stale: [],
          unknown_freshness: [],
          notices: [],
          uncertain_campaigns: [],
          conflicts: [],
          projection: { offers: [], models: [], surfaces: [], conflicts: [] },
        },
        history: {
          scope: "retained-publication-cuts-only",
          replay: false,
          checkpoint: null,
          relation: "unavailable",
          evidence_added: [],
          projection_changed: null,
        },
      };
      await page
        .getByLabel("Select an offline snapshot (maximum 256 KiB)")
        .setInputFiles({
          name: "synthetic-mi.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(mi)),
        });
      await page.getByText(/Supported empty snapshot shape/).waitFor();
      expect(await page.evaluate(() => window.miInjected)).toBeUndefined();
      for (const [state, expected] of [
        ["invalid", /reports an invalid retained publication/],
        ["unsupported", /reports an unsupported retained publication/],
      ]) {
        await page
          .getByLabel("Select an offline snapshot (maximum 256 KiB)")
          .setInputFiles({
            name: "synthetic-mi-state.json",
            mimeType: "application/json",
            buffer: Buffer.from(
              JSON.stringify({
                ...mi,
                publication: {
                  state,
                  reference: null,
                  artifact: null,
                  diagnostics: ["retained-publication-invalid-or-unreadable"],
                },
              }),
            ),
          });
        await page.getByText(expected).waitFor();
        await page
          .getByText(/previous inspected file remains last known/)
          .waitFor();
        await page.getByText(/Unverified file instance/).waitFor();
      }
      await page
        .getByLabel("Select an offline snapshot (maximum 256 KiB)")
        .setInputFiles({
          name: "invalid.json",
          mimeType: "application/json",
          buffer: Buffer.from("{invalid"),
        });
      await page
        .getByText(/previous inspected file remains last known/)
        .waitFor();
      await page.getByText(/Unverified file instance/).waitFor();
      const failMiRecheck = (route) => route.abort("failed");
      await page.route("**/api/kernel/session-check", failMiRecheck);
      await page
        .getByLabel("Select an offline snapshot (maximum 256 KiB)")
        .setInputFiles({
          name: "invalid.json",
          mimeType: "application/json",
          buffer: Buffer.from("{invalid"),
        });
      await page
        .getByRole("region", { name: "Model Intelligence offline file" })
        .getByRole("status")
        .filter({
          hasText:
            "The previous result was hidden because the session could not be confirmed.",
        })
        .waitFor();
      expect(
        await page
          .getByText(/previous inspected file remains last known/)
          .count(),
      ).toBe(0);
      expect(await page.getByText(/Unverified file instance/).count()).toBe(0);
      await page.unroute("**/api/kernel/session-check", failMiRecheck);
      await page
        .getByLabel("Select an offline snapshot (maximum 256 KiB)")
        .setInputFiles({
          name: "synthetic-mi.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(mi)),
        });
      await page.getByText(/Unverified file instance/).waitFor();
      await page.evaluate(() => {
        const original = window.fetch.bind(window);
        let hold = true;
        window.fetch = (...args) => {
          if (hold && args[0] === "/api/kernel/session-check") {
            hold = false;
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () =>
                new Promise((resolve) => {
                  window.releaseOldMiCheck = () =>
                    resolve({ authenticated: false });
                }),
            });
          }
          return original(...args);
        };
      });
      await page.clock.fastForward(10000);
      await page.waitForFunction(
        () => typeof window.releaseOldMiCheck === "function",
      );
      await page
        .getByLabel("Select an offline snapshot (maximum 256 KiB)")
        .setInputFiles({
          name: "synthetic-mi.json",
          mimeType: "application/json",
          buffer: Buffer.from(JSON.stringify(mi)),
        });
      await page.getByText(/Unverified file instance/).waitFor();
      await page.evaluate(async () => {
        window.releaseOldMiCheck();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(await page.getByText(/Unverified file instance/).count()).toBe(1);
      await page.reload();
      await page.getByRole("heading", { name: "Your console" }).waitFor();
      expect(await page.getByText(/Unverified file instance/).count()).toBe(0);
      const payload = {
        applicability: {
          scope: "synthetic",
          channel: null,
          configuration: null,
          source_ids: ["synthetic-source"],
        },
        observations: [
          {
            id: mi.instance,
            source: "synthetic-source",
            authority: "official",
            type: "documentation",
            reference: "https://example.invalid/",
            revision: null,
            rights: { distribution: "unknown", license: "unknown" },
            times: {
              acquired: "2026-01-01T00:00:00Z",
              observed: null,
              published: null,
              fresh_until: null,
            },
          },
        ],
        statements: [],
        notices: [],
        uncertain_campaigns: [],
      };
      const frame = {
        format_version: 1,
        payload_schema: "mi.public-evidence-working/2",
        produced_at: "2026-01-01T00:00:00Z",
        scope: "synthetic",
        members: [`observation:${mi.instance}`],
        sources: [
          {
            source_id: "synthetic-source",
            reference: "https://example.invalid/",
            revision: null,
          },
        ],
        payload: JSON.stringify(payload),
      };
      const artifact = JSON.stringify(frame);
      const ref = {
        format_version: 1,
        payload_schema: frame.payload_schema,
        sha256: createHash("sha256").update(artifact).digest("hex"),
      };
      const publication = {
        ...mi,
        publication: {
          state: "available",
          reference: ref,
          artifact,
          diagnostics: [],
        },
        history: { ...mi.history, relation: "initial" },
      };
      const file = {
        name: "synthetic-publication.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(publication)),
      };
      await page
        .getByLabel("Expected artifact SHA-256", { exact: true })
        .fill(ref.sha256);
      await page
        .getByLabel("Previous expected artifact SHA-256")
        .fill(ref.sha256);
      await page
        .getByLabel("Previous offline snapshot (optional, maximum 256 KiB)")
        .setInputFiles(file);
      await page
        .getByLabel("Select a current publication snapshot (maximum 256 KiB)")
        .setInputFiles(file);
      await page.getByText(/Comparison of supplied files: duplicate/).waitFor();
      expect(
        await page
          .getByText(/Neither file nor reference is authenticated/)
          .count(),
      ).toBe(1);
      const disclosure = page.getByText(
        "Untrusted evidence records and reported rights",
      );
      await disclosure.press("Enter");
      expect(await page.getByText(/synthetic-source/).count()).toBeGreaterThan(
        0,
      );
      await page.setViewportSize({ width: 320, height: 640 });
      await assertReflow();
      await page.setViewportSize({ width: 1280, height: 720 });
      expect(await page.evaluate(() => window.miInjected)).toBeUndefined();
      let disclosureCheckStarted;
      let releaseDisclosureCheck;
      const startedDisclosureCheck = new Promise((resolve) => {
        disclosureCheckStarted = resolve;
      });
      const heldDisclosureCheck = new Promise((resolve) => {
        releaseDisclosureCheck = resolve;
      });
      await page.route("**/api/kernel/session-check", async (route) => {
        disclosureCheckStarted();
        await heldDisclosureCheck;
        await route.fallback();
      });
      try {
        await disclosure.focus();
        await page.clock.fastForward(10000);
        await startedDisclosureCheck;
        await disclosure.waitFor({ state: "detached" });
        await page.evaluate(() => window.scrollTo(0, 0));
        expect(
          await page
            .getByText(
              "The previous inspection result is temporarily hidden while Console checks the session.",
            )
            .count(),
        ).toBe(1);
      } finally {
        releaseDisclosureCheck();
      }
      await disclosure.waitFor();
      await page.unroute("**/api/kernel/session-check");
      expect(
        await disclosure.evaluate((node) => ({
          open: node.parentElement.open,
          focused: document.activeElement === node,
        })),
      ).toEqual({ open: true, focused: true });
      expect(
        await disclosure.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return rect.top >= 0 && rect.bottom <= window.innerHeight;
        }),
      ).toBe(true);
      const miHeading = page.getByRole("heading", {
        name: "Model Intelligence offline file",
      });
      const moveToTransientKernelControl = () =>
        page.evaluate(() => {
          // Model a different view disposing of a control the user just focused.
          const control = document.createElement("button");
          control.textContent = "Synthetic transient Kernel control";
          document
            .getElementById("kernel-snapshot-heading")
            .parentElement.append(control);
          control.focus();
          if (document.activeElement !== control)
            throw new Error("Synthetic control did not receive focus");
          control.remove();
        });
      const assertNoMiFocusAfterMove = async (fail) => {
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        const handled = Promise.withResolvers();
        const holdAfterFocusMove = async (route) => {
          started.resolve();
          await release.promise;
          try {
            if (fail) await route.abort("failed");
            else await route.fallback();
          } finally {
            handled.resolve();
          }
        };
        await page.route("**/api/kernel/session-check", holdAfterFocusMove);
        try {
          await disclosure.focus();
          await page.clock.fastForward(10000);
          await started.promise;
          await disclosure.waitFor({ state: "detached" });
          await moveToTransientKernelControl();
        } finally {
          release.resolve();
          await handled.promise;
          await page.unroute("**/api/kernel/session-check", holdAfterFocusMove);
        }
        if (fail) {
          await page
            .getByText(
              "Offline result hidden. Select the file again to inspect it.",
            )
            .waitFor();
          expect(await hasFocus(miHeading)).toBe(false);
        } else {
          await disclosure.waitFor();
          expect(await hasFocus(disclosure)).toBe(false);
        }
      };
      await assertNoMiFocusAfterMove(false);
      await page
        .getByLabel("Previous offline snapshot (optional, maximum 256 KiB)")
        .setInputFiles(file);
      const unrelated = {
        ...file,
        buffer: Buffer.from(
          JSON.stringify({ ...publication, instance: "other-instance" }),
        ),
      };
      await page
        .getByLabel("Select a current publication snapshot (maximum 256 KiB)")
        .setInputFiles(unrelated);
      await page
        .getByText(/do not establish a continuous retained cut/)
        .waitFor();
      await page
        .getByText(/previous inspected file remains last known/)
        .waitFor();
      await page.getByText(/Comparison of supplied files: duplicate/).waitFor();
      await page
        .getByLabel("Select a current publication snapshot (maximum 256 KiB)")
        .setInputFiles(unrelated);
      await page
        .getByText(/Unverified file instance: other-instance/)
        .waitFor();
      await page.getByText(/Earlier history: unavailable/).waitFor();
      expect(await disclosure.evaluate((node) => node.parentElement.open)).toBe(
        false,
      );
      await disclosure.focus();
      await page.route("**/api/kernel/session-check", failMiRecheck);
      await page.clock.fastForward(10000);
      await page
        .getByText(
          "Offline result hidden. Select the file again to inspect it.",
        )
        .waitFor();
      expect(await disclosure.count()).toBe(0);
      expect(
        await hasFocus(
          page.getByRole("heading", {
            name: "Model Intelligence offline file",
          }),
        ),
      ).toBe(true);
      await page.unroute("**/api/kernel/session-check", failMiRecheck);
      await page
        .getByLabel("Select a current publication snapshot (maximum 256 KiB)")
        .setInputFiles(unrelated);
      await disclosure.waitFor();
      await assertNoMiFocusAfterMove(true);
      await page.reload();
      await page.getByRole("heading", { name: "Your console" }).waitFor();
      expect(await page.getByText(/Comparison of supplied files/).count()).toBe(
        0,
      );
      await page.route("**/api/kernel/owner-journal", (route) =>
        route.fulfill({
          json: {
            status: "available",
            commands: [
              {
                commandId: "retained-1",
                scope: "scope-a",
                action: "approve",
                outcome: "unknown",
                approval: {
                  revision: "-1",
                  proposalDigest: "a".repeat(64),
                  scopeDigest: "b".repeat(64),
                  decisionId: '<img src=x onerror="window.journalInjected=1">',
                  requestedExpiry: "9223372036854775807",
                },
                receipt: null,
                canReplay: false,
              },
              {
                commandId: "retained-2",
                scope: "scope-b",
                action: "approve",
                outcome: "historical",
                approval: {
                  revision: "9007199254740993",
                  proposalDigest: "a".repeat(64),
                  scopeDigest: "b".repeat(64),
                  decisionId: "decision-2",
                  requestedExpiry: "9223372036854775807",
                },
                receipt: {
                  kind: "historical-receipt-shape",
                  action: "approve",
                  status: "approved",
                  settlement: null,
                  decisionId: "decision-2",
                  specDigest: "c".repeat(64),
                  effectiveExpiry: "9007199254740993",
                },
                canReplay: false,
              },
            ],
          },
        }),
      );
      await page
        .getByRole("button", { name: "Inspect command history" })
        .click();
      await page.getByText(/Scope: scope-a/).waitFor();
      expect(await page.getByText(/Scope: scope-b/).count()).toBe(1);
      expect(
        await page.getByText("Reviewed revision: 9007199254740993").count(),
      ).toBe(1);
      expect(
        await page
          .getByText("Receipt effective expiry: 9007199254740993")
          .count(),
      ).toBe(1);
      expect(
        await page.getByText(`Receipt spec SHA-256: ${"c".repeat(64)}`).count(),
      ).toBe(1);
      const commandHistory = page.getByRole("region", {
        name: "Command history",
        exact: true,
      });
      expect(await commandHistory.count()).toBe(1);
      expect(
        await commandHistory
          .getByText(
            'Decision ID: <img src=x onerror="window.journalInjected=1">',
            { exact: true },
          )
          .count(),
      ).toBe(1);
      expect(await commandHistory.locator("img").count()).toBe(0);
      expect(await page.evaluate(() => window.journalInjected)).toBeUndefined();
      expect(
        await page
          .getByRole("button", { name: "Check original receipt" })
          .count(),
      ).toBe(0);
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(await page.getByText(/Scope: scope-a/).count()).toBe(0);
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.unroute("**/api/kernel/owner-journal");
      const hostile =
        '<img src=x onerror="window.ownerInjected=1">' + "x".repeat(2048);
      let snapshotReads = 0;
      let secondTabRead;
      let secondSnapshotReads = 0;
      const visitedPages = [];
      let busyLaterPage = true;
      let holdLaterPage = true;
      const sessionCheckUrl = "/api/kernel/session-check?view=snapshot";
      const sessionCheckPath = /\/api\/kernel\/session-check\?view=snapshot$/;
      let snapshotStatus = "ready";
      await page.route(sessionCheckPath, (route) =>
        route.fulfill({ json: { authenticated: true, snapshotStatus } }),
      );
      const laterRequest = Promise.withResolvers();
      const releaseLaterRequest = Promise.withResolvers();
      const unknownDecision = {
        source: "served-command",
        status: "owner_decision_needed",
        applicability: "unknown",
        attempt: null,
        commandId: "unmatched-owner-decision",
      };
      const pendingDecision = {
        source: "product-review",
        status: "owner_decision_needed",
        applicability: "pending",
        attempt: "Attempt A",
        decisionId: "rejection:Attempt A",
      };
      const snapshotHandler = async (route) => {
        const isSecondTab = route.request().frame().page() === secondTabRead;
        if (!isSecondTab) snapshotReads++;
        else secondSnapshotReads++;
        const pageNumber = route.request().postDataJSON()?.page ?? 0;
        if (!isSecondTab) visitedPages.push(pageNumber);
        if (snapshotStatus !== "ready")
          return route.fulfill({ json: { status: snapshotStatus } });
        if (pageNumber === 10 && busyLaterPage) {
          busyLaterPage = false;
          return route.fulfill({ json: { status: "busy" } });
        }
        if (pageNumber === 10 && holdLaterPage) {
          holdLaterPage = false;
          laterRequest.resolve(route.request().postDataJSON());
          await releaseLaterRequest.promise;
          return route.abort();
        }
        return route.fulfill({
          json: {
            status: "observed",
            snapshot: {
              scope: hostile,
              epoch: "a".repeat(32),
              sequence: "3",
              revision: "4",
              specDigest: "b".repeat(64),
              startPage: pageNumber,
              nextPage: { 0: 3, 3: 8, 8: 10 }[pageNumber] ?? null,
              status: "active",
              history: pageNumber === 3 ? "unknown" : "gap",
              authorityCutoff: pageNumber === 3 ? "expired" : "unknown",
              counts: {
                work_units: { sampled: pageNumber ? 1 : 24, total: 25 },
              },
              workUnits: [
                [hostile, "pending", "Attempt B", "satisfaction-id"],
                null,
              ],
              attempts: [
                ["Attempt A", hostile, "prepared", "synthetic-actor"],
                ["Attempt  A", hostile, "prepared", "synthetic-actor"],
                ["Attempt A\u034f", hostile, "prepared", "synthetic-actor"],
                ["Attempt \u00e9", hostile, "prepared", "synthetic-actor"],
                ["Attempt e\u0301", hostile, "prepared", "synthetic-actor"],
                ["Attempt-B", "out-of-window", "prepared", "synthetic-actor"],
              ],
              decisions: { 3: [null], 8: [unknownDecision], 10: [] }[
                pageNumber
              ] ?? [
                unknownDecision,
                null,
                {
                  source: "product-review",
                  status: "changes_requested",
                  applicability: "pending",
                  attempt: "Attempt A",
                  decisionId: "changes-requested",
                },
                pendingDecision,
                {
                  ...pendingDecision,
                  decisionId: "non-decision-report",
                  status: "accepted",
                  source: "served-command",
                },
                {
                  source: "served-command",
                  status: "owner_decision_needed",
                  applicability: "pending",
                  attempt: "Attempt A",
                  commandId: "unbound-pending-report",
                },
                {
                  ...pendingDecision,
                  source: "served-command",
                  commandId: "paired-report",
                },
                ...(isSecondTab
                  ? [
                      { ...pendingDecision, status: "changes_requested" },
                      {
                        ...pendingDecision,
                        source: "served-command",
                        commandId: "bound-command",
                        decisionId: "bound-decision",
                      },
                      {
                        source: "served-command",
                        status: "review_unknown",
                        applicability: "pending",
                        attempt: "attempt a",
                        decisionId: "unmatched-decision",
                        commandId: "review-command",
                      },
                    ]
                  : []),
                {
                  source: "product-review-operation",
                  status: "review_unknown",
                  applicability: "pending",
                  attempt: "attempt a",
                  decisionId: "unmatched-decision",
                },
                {
                  source: "product-review",
                  status: "owner_decision_needed",
                  applicability: "historical",
                  attempt: "Attempt A",
                  decisionId: "historical-decision",
                },
                {
                  source: "product-review",
                  status: "owner_decision_needed",
                  applicability: "historical",
                  attempt: "Attempt A\u034f",
                  decisionId: "distinct-invisible-id-decision",
                },
                ...[
                  ["Attempt \u00e9", "composed-id-decision"],
                  ["Attempt e\u0301", "decomposed-id-decision"],
                ].map(([attempt, decisionId]) => ({
                  source: "product-review",
                  status: "owner_decision_needed",
                  applicability: "historical",
                  attempt,
                  decisionId,
                })),
                ...["Attempt A", "Attempt  A"].map((attempt) => ({
                  source: "served-command",
                  status: "rejected",
                  applicability: "historical",
                  attempt,
                  commandId: "shared-command-key",
                })),
                pendingDecision,
              ],
              correlations: [
                {
                  attempt: "Attempt A",
                  workspaceReference: "file:///synthetic/local",
                  candidateHead: "c".repeat(40),
                  candidateScope: "candidate-scope",
                  runtimeHandlePresent: true,
                },
              ],
              commandCoverage: { sampled: 0, total: 0, complete: true },
            },
          },
        });
      };
      await page.route("**/api/kernel/snapshot", snapshotHandler);
      expect(snapshotReads).toBe(0);
      snapshotStatus = "disconnected";
      await page.clock.fastForward(10000);
      await page
        .getByText("The configured Kernel snapshot channel is closed.")
        .waitFor();
      await switchVisibility("hidden");
      snapshotStatus = "unsupported";
      await switchVisibility("visible");
      await page
        .getByText(/Kernel snapshot contract version is unsupported/)
        .waitFor();
      snapshotStatus = "ready";
      await page.clock.fastForward(10000);
      await page.getByText(/No snapshot requested/).waitFor();
      await page.evaluate(() =>
        Reflect.deleteProperty(document, "visibilityState"),
      );
      expect(snapshotReads).toBe(0);
      expect(await page.getByText("Sampled work units").count()).toBe(0);
      const initialRead = page.getByRole("button", { name: "Read snapshot" });
      await initialRead.press("Enter");
      await page.getByText(/Pending owner-decision records: 1\./).waitFor();
      expect(await hasFocus(initialRead)).toBe(true);
      await page
        .getByText(/Pending review records with an unknown outcome: 1\./)
        .waitFor();
      const lineage = page.getByText(
        "Inspect Kernel lineage and recorded evidence",
      );
      const workUnitCoverage = page.getByText(
        "work_units: 25 total; 24 sampled",
      );
      expect(await workUnitCoverage.isVisible()).toBe(false);
      const attention = page.locator(".snapshot-attention");
      const pendingSummary = page.getByText(
        "Review pending decisions in this sample",
        { exact: true },
      );
      const pendingDetails = pendingSummary.locator("..");
      await pendingSummary.press("Enter");
      expect(await pendingDetails.getByRole("listitem").count()).toBe(3);
      expect(
        await pendingDetails
          .getByText('"rejection:Attempt A"', { exact: true })
          .count(),
      ).toBe(1);
      expect(await pendingDetails.innerText()).not.toMatch(
        /historical-decision|unmatched-owner-decision|shared-command-key|non-decision-report|unbound-pending-report/,
      );
      expect(await pendingDetails.innerText()).toContain(
        "Review outcome unknown",
      );
      const pendingLink = pendingDetails.getByRole("link", {
        name: 'Owner decision needed. Decision "rejection:Attempt A"; attempt "Attempt A"',
        exact: true,
      });
      for (const moveFocus of [false, true]) {
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        await page.route(
          sessionCheckPath,
          async (route) => {
            started.resolve();
            await release.promise;
            await route.fallback();
          },
          { times: 1 },
        );
        await pendingLink.focus();
        await page.clock.fastForward(10000);
        try {
          await started.promise;
          await pendingLink.waitFor({ state: "detached" });
          expect(await hasFocus(pendingSummary)).toBe(true);
          if (moveFocus) await initialRead.focus();
        } finally {
          release.resolve();
        }
        await pendingLink.waitFor();
        expect(await hasFocus(moveFocus ? initialRead : pendingLink)).toBe(
          true,
        );
      }
      expect(snapshotReads).toBe(1);
      await pendingSummary.press("Enter");
      const mixed = await attention.innerText();
      expect(mixed).toContain(
        "Readable decision records with unknown applicability: 1.",
      );
      expect(mixed).toContain("Historical decision records: 6.");
      expect(mixed).toContain("Other pending decision records: 1.");
      expect(mixed).toContain("Unreadable decision records: 1.");
      expect(mixed).not.toContain("No decision records");
      await page.getByText(/Kernel progress has a recorded gap/).waitFor();
      await pendingSummary.press("Enter");
      const exactLink = pendingDetails.getByRole("link", {
        name: 'Owner decision needed. Decision "rejection:Attempt A"; attempt "Attempt A"',
        exact: true,
      });
      await exactLink.press("Enter");
      const lineageDetails = lineage.locator("..");
      await lineageDetails
        .getByText('"non-decision-report"', { exact: true })
        .waitFor();
      await lineageDetails
        .getByText(/Recorded command key: "unbound-pending-report"/)
        .waitFor();
      expect(await lineageDetails.evaluate((node) => node.open)).toBe(true);
      expect(
        await page.evaluate(() => document.activeElement.textContent),
      ).toContain('"rejection:Attempt A"');
      const targetId = await page.evaluate(() => document.activeElement.id);
      for (const moveFocus of [false, true]) {
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        await page.route(
          sessionCheckPath,
          async (route) => {
            started.resolve();
            await release.promise;
            await route.fallback();
          },
          { times: 1 },
        );
        await page.locator(`#${targetId}`).focus();
        await page.clock.fastForward(10000);
        try {
          await started.promise;
          await page.locator(`#${targetId}`).waitFor({ state: "detached" });
          expect(await hasFocus(lineage)).toBe(true);
          if (moveFocus) await initialRead.focus();
        } finally {
          release.resolve();
        }
        await page.locator(`#${targetId}`).waitFor();
        expect(
          await hasFocus(
            moveFocus ? initialRead : page.locator(`#${targetId}`),
          ),
        ).toBe(true);
      }
      await lineageDetails
        .getByText('"rejection:Attempt A"', { exact: true })
        .first()
        .waitFor();
      await page.setViewportSize({ width: 320, height: 640 });
      await assertReflow();
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.getByText(/observed aggregate revision: 4/).waitFor();
      await page
        .getByText(/current specification SHA-256 of the sampled Program/)
        .waitFor();
      await page
        .getByText(
          /does not report the specification revision or digest under which each attempt ran/,
        )
        .waitFor();
      const linkedUnit = page
        .getByRole("listitem")
        .filter({ hasText: /^Work unit / });
      expect(await linkedUnit.textContent()).toContain("rejection:Attempt A");
      expect(await linkedUnit.textContent()).toContain("satisfaction-id");
      await linkedUnit
        .getByText("The active attempt record is unavailable in this sample.")
        .waitFor();
      expect(await linkedUnit.textContent()).not.toContain(
        "unmatched-decision",
      );
      expect(await linkedUnit.textContent()).not.toContain("out-of-window");
      const linkedAttempts = linkedUnit.locator(":scope > ul > li");
      const id = (index) =>
        linkedAttempts.nth(index).locator(":scope > code").first();
      expect(await id(0).textContent()).toBe('"Attempt A"');
      expect(await id(1).textContent()).toBe('"Attempt  A"');
      expect(await id(2).textContent()).toBe('"Attempt A\\u034f"');
      expect(await id(3).textContent()).toBe('"Attempt \\u00e9"');
      expect(await id(4).textContent()).toBe('"Attempt e\\u0301"');
      expect(
        await id(1).evaluate((node) => getComputedStyle(node).whiteSpace),
      ).toBe("break-spaces");
      expect(await linkedAttempts.nth(0).textContent()).toContain(
        '"rejection:Attempt A"',
      );
      expect(await linkedAttempts.nth(1).textContent()).not.toContain(
        '"rejection:Attempt A"',
      );
      expect(await linkedAttempts.nth(0).textContent()).not.toContain(
        '"distinct-invisible-id-decision"',
      );
      expect(await linkedAttempts.nth(2).textContent()).toContain(
        '"distinct-invisible-id-decision"',
      );
      for (const [index, attached, excluded] of [
        [3, "composed-id-decision", "decomposed-id-decision"],
        [4, "decomposed-id-decision", "composed-id-decision"],
      ]) {
        const row = await linkedAttempts.nth(index).textContent();
        expect(row).toContain(JSON.stringify(attached));
        expect(row).not.toContain(JSON.stringify(excluded));
      }
      for (const row of (await linkedAttempts.all()).slice(0, 2)) {
        expect(await row.textContent()).toContain(
          'Recorded command key: "shared-command-key"',
        );
        await row
          .getByText(
            /Recorded command key: "shared-command-key".*Exact command correlation unavailable/,
          )
          .waitFor();
      }
      await lineageDetails
        .getByText('"unmatched-decision"', { exact: true })
        .waitFor();
      for (const [decisionId, classification] of [
        [
          "rejection:Attempt A",
          "owner_decision_needed (applicability: pending)",
        ],
        [
          "historical-decision",
          "owner_decision_needed (applicability: historical)",
        ],
        ["changes-requested", "changes_requested (applicability: pending)"],
        ["unmatched-decision", "review_unknown (applicability: pending)"],
      ]) {
        const item = lineageDetails
          .getByText(JSON.stringify(decisionId), { exact: true })
          .first()
          .locator("..");
        expect(await item.innerText()).toContain(classification);
      }
      const unknownRow = page.getByRole("listitem").filter({
        hasText: /^owner_decision_needed \(applicability: unknown\)/,
      });
      expect(await unknownRow.innerText()).toContain(
        '"unmatched-owner-decision"',
      );
      expect(await linkedUnit.innerText()).not.toContain(
        "unmatched-owner-decision",
      );
      await page
        .getByText(
          /Oversized records omitted: 1 work units, 0 attempts, 1 decisions/,
        )
        .waitFor();
      expect(await page.locator('a[href^="file:"]').count()).toBe(0);
      expect(
        await page
          .locator('section[aria-labelledby="kernel-snapshot-heading"] img')
          .count(),
      ).toBe(0);
      await page.getByText("work_units: 25 total; 24 sampled").waitFor();
      expect
        .soft(
          await page
            .getByText(/Progress continuity for this descriptor: gap/)
            .count(),
        )
        .toBe(1);
      expect(snapshotReads).toBe(1);
      expect(await page.evaluate(() => window.ownerInjected)).toBeUndefined();
      await page.getByRole("button", { name: "Next pages" }).click();
      await page.getByText(/Unreadable decision records: 1\./).waitFor();
      expect(await pendingSummary.count()).toBe(0);
      expect(await attention.innerText()).not.toMatch(
        /No decision records|unknown applicability:|Pending owner-decision records:/,
      );
      await page.getByText(/Kernel progress continuity is unknown/).waitFor();
      await page
        .getByText(/Kernel reported work authority expired in this sample/)
        .waitFor();
      await lineage.press("Enter");
      await page.getByText("work_units: 25 total; 1 sampled").waitFor();
      await page
        .getByText("Showing up to eight pages starting at producer page 3.")
        .waitFor();
      expect
        .soft(
          await page
            .getByText(/Progress continuity for this descriptor: unknown/)
            .count(),
        )
        .toBe(1);
      expect(snapshotReads).toBe(2);
      for (const [button, pageNumber, outcome] of [
        ["Next pages", 8, "observed"],
        ["Next pages", 10, "busy"],
        ["Next pages", 10, "timeout"],
        ["Next pages", 10, "observed"],
        ["Previous pages", 8, "observed"],
      ]) {
        const control = page.getByRole("button", { name: button });
        if (outcome === "timeout") {
          await control.focus();
          await control.press("Enter");
          try {
            expect(await laterRequest.promise).toEqual({
              page: 10,
              epoch: "a".repeat(32),
              sequence: "3",
            });
            await page.clock.fastForward(15000);
            await page.getByText(/Kernel snapshot read timed out/).waitFor();
            expect(await control.isEnabled()).toBe(true);
            expect(await page.getByText("Sampled work units").count()).toBe(0);
          } finally {
            releaseLaterRequest.resolve();
          }
          continue;
        }
        const sampled = page.waitForResponse(
          (response) => response.url().endsWith("/api/kernel/snapshot"),
          { timeout: 3000 },
        );
        await control.focus();
        await control.press("Enter");
        await sampled;
        expect.soft(visitedPages.at(-1)).toBe(pageNumber);
        if (outcome === "busy") {
          await page
            .getByText(/Another snapshot read is in progress/)
            .waitFor();
        } else {
          await page
            .getByText(
              `Showing up to eight pages starting at producer page ${pageNumber}.`,
            )
            .waitFor();
          expect(
            await lineage.evaluate((summary) => summary.parentElement.open),
          ).toBe(false);
          const reported = await attention.innerText();
          if (pageNumber === 8) {
            expect(reported).toContain(
              "Readable decision records with unknown applicability: 1.",
            );
            expect(reported).not.toContain("No decision records");
          } else {
            expect(reported).toContain("No decision records in this sample.");
            expect(reported).not.toContain("unknown applicability:");
          }
          expect(reported).not.toMatch(
            /Pending owner-decision records:|Unreadable decision records:|Historical decision records:/,
          );
        }
        expect
          .soft(await page.evaluate(() => document.activeElement?.textContent))
          .toBe(button);
      }
      const previousPages = page.getByRole("button", {
        name: "Previous pages",
      });
      await previousPages.focus();
      await page.evaluate((url) => {
        const original = window.fetch.bind(window);
        let hold = true;
        window.fetch = (...args) => {
          if (hold && args[0] === url) {
            hold = false;
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () =>
                new Promise((resolve) => {
                  window.releaseOldKernelCheck = () =>
                    resolve({ authenticated: false });
                }),
            });
          }
          return original(...args);
        };
      }, sessionCheckUrl);
      await page.clock.fastForward(10000);
      await page.waitForFunction(
        () => typeof window.releaseOldKernelCheck === "function",
      );
      expect(
        await previousPages.evaluate((node) => document.activeElement === node),
      ).toBe(true);
      expect(await page.getByText("Sampled work units").count()).toBe(0);
      expect(
        await page
          .getByText(
            "Snapshot details are temporarily hidden while Console checks the session.",
          )
          .count(),
      ).toBe(1);
      await page.getByRole("button", { name: "Read snapshot" }).click();
      await lineage.press("Enter");
      await page.getByText("work_units: 25 total; 24 sampled").waitFor();
      await page.evaluate(async () => {
        window.releaseOldKernelCheck();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(
        await page
          .getByText(
            "Snapshot details are temporarily hidden while Console checks the session.",
          )
          .count(),
      ).toBe(0);
      expect(
        await page.getByText("work_units: 25 total; 24 sampled").count(),
      ).toBe(1);
      const readsBeforeClosure = snapshotReads;
      await verifyIndependentTab();
      await initialRead.press("Enter");
      await pendingSummary.waitFor();
      const readsAfterTab = snapshotReads;
      for (const [index, failReturn, moveFocus] of [
        [0, false, false],
        [1, true, false],
        [2, true, true],
      ]) {
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        const heldReturn = async (route) => {
          started.resolve();
          await release.promise;
          if (failReturn) await route.abort("failed");
          else await route.fallback();
        };
        await lineage.focus();
        await switchVisibility("hidden");
        await lineage.waitFor({ state: "detached" });
        await page.route(sessionCheckPath, heldReturn);
        const resumed = failReturn
          ? page.waitForEvent(
              "requestfailed",
              (request) => request.url() === `${origin}${sessionCheckUrl}`,
            )
          : page.waitForResponse(`${origin}${sessionCheckUrl}`);
        try {
          await switchVisibility("visible");
          await started.promise;
          expect(await lineage.count()).toBe(0);
          expect(await pendingSummary.count()).toBe(0);
          expect(await hasFocus(initialRead)).toBe(false);
          if (moveFocus) await previousPages.focus();
        } finally {
          release.resolve();
        }
        await resumed;
        await page.unroute(sessionCheckPath, heldReturn);
        if (moveFocus) expect(await hasFocus(previousPages)).toBe(true);
        else {
          await expect
            .poll(() => hasFocus(initialRead), { timeout: 2000 })
            .toBe(true);
        }
        expect(snapshotReads).toBe(readsAfterTab + index);
        await initialRead.press("Enter");
        await lineage.waitFor();
        expect(
          await pendingSummary.locator("..").evaluate((node) => node.open),
        ).toBe(false);
      }
      await lineage.press("Enter");
      expect(await hasFocus(lineage)).toBe(true);
      snapshotStatus = "disconnected";
      await page.clock.fastForward(10000);
      const unavailable = page.getByText(
        "The configured Kernel snapshot channel is closed.",
      );
      await unavailable.waitFor({ timeout: 3000 });
      expect(await page.getByText("Sampled work units").count()).toBe(0);
      expect(snapshotReads).toBe(readsAfterTab + 3);
      expect(
        await hasFocus(page.getByRole("button", { name: "Read snapshot" })),
      ).toBe(true);
      await page.getByRole("button", { name: "Read snapshot" }).click();
      await unavailable.waitFor();
      expect(snapshotReads).toBe(readsAfterTab + 4);
      await switchVisibility("hidden");
      await switchVisibility("visible");
      expect(await unavailable.isVisible()).toBe(true);
      await page.evaluate(() =>
        Reflect.deleteProperty(document, "visibilityState"),
      );
      snapshotStatus = "unsupported";
      await page.getByRole("button", { name: "Read snapshot" }).click();
      await page
        .getByText(/Kernel snapshot contract version is unsupported/)
        .waitFor();
      expect(await unavailable.count()).toBe(0);
      expect(await lineage.count()).toBe(0);
      await page.getByRole("heading", { name: "Your console" }).waitFor();
      snapshotStatus = "ready";
      await page.route(sessionCheckPath, (route) =>
        route.fulfill({ status: 401, json: { error: "Login required" } }),
      );
      await page.getByRole("button", { name: "Read snapshot" }).click();
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      expect(
        await page.getByText("work_units: 25 total; 24 sampled").count(),
      ).toBe(0);
      await page.unroute(sessionCheckPath);
      await page.unroute("**/api/kernel/snapshot");
      async function verifyIndependentTab() {
        secondTabRead = await context.newPage();
        try {
          await secondTabRead.route(sessionCheckPath, (route) =>
            route.fulfill({
              json: { authenticated: true, snapshotStatus: "ready" },
            }),
          );
          await secondTabRead.route("**/api/kernel/snapshot", snapshotHandler);
          await secondTabRead.goto(origin);
          const secondRead = secondTabRead.getByRole("button", {
            name: "Read snapshot",
          });
          await secondRead.waitFor();
          const secondSummary = secondTabRead.getByText(
            "Review pending decisions in this sample",
            { exact: true },
          );
          expect(await secondSummary.count()).toBe(0);
          expect(secondSnapshotReads).toBe(0);
          snapshotStatus = "ready";
          await secondRead.click();
          await secondSummary.press("Enter");
          const links = secondSummary.locator("..");
          expect(
            await secondSummary
              .locator("..")
              .getByRole("link", {
                name: /Review outcome unknown.*"unmatched-decision"/,
              })
              .count(),
          ).toBe(1);
          for (const [label, status] of [
            ["Owner decision needed", "owner_decision_needed"],
            ["Changes requested", "changes_requested"],
          ]) {
            await links
              .getByRole("link", {
                name: `${label}. Decision "rejection:Attempt A"; attempt "Attempt A"`,
                exact: true,
              })
              .press("Enter");
            expect(
              await secondTabRead.evaluate(
                () => document.activeElement.textContent,
              ),
            ).toContain(`${status} (applicability: pending)`);
          }
          await secondSummary
            .locator("..")
            .getByRole("link", {
              name: /Owner decision needed.*"bound-decision"/,
            })
            .press("Enter");
          expect(
            await secondTabRead.evaluate(
              () => document.activeElement.textContent,
            ),
          ).toContain('"bound-command"');
          expect(secondSnapshotReads).toBe(1);
          await secondTabRead.reload();
          await secondRead.waitFor();
          expect(await secondSummary.count()).toBe(0);
          expect(
            await secondTabRead
              .getByText('"bound-decision"', { exact: true })
              .count(),
          ).toBe(0);
          expect(secondSnapshotReads).toBe(1);
          await secondRead.press("Enter");
          await secondSummary.press("Enter");
          await links
            .getByRole("link", {
              name: /Owner decision needed.*"bound-decision"/,
            })
            .waitFor();
          expect(secondSnapshotReads).toBe(2);
          expect(snapshotReads).toBe(readsBeforeClosure);
        } finally {
          await secondTabRead.close();
        }
      }
      await page
        .getByLabel("Owner password", { exact: true })
        .fill("synthetic-owner-password");
      await page.evaluate(() => {
        window.originalTestFetch = window.fetch;
        window.fetch = async (...args) => {
          const response = await window.originalTestFetch(...args);
          if (new URL(response.url).pathname === "/api/login")
            await response.clone().arrayBuffer();
          return response;
        };
      });
      try {
        const [instrumentedLogin] = await Promise.all([
          page.waitForResponse(
            (response) =>
              response.url() === `${origin}/api/login` &&
              response.request().method() === "POST",
            { timeout: 5000 },
          ),
          page.getByRole("button", { name: "Sign in" }).click(),
        ]);
        expect(instrumentedLogin.status()).toBe(200);
        let timer;
        try {
          expect(
            await Promise.race([
              instrumentedLogin.json(),
              new Promise((_, reject) => {
                timer = setTimeout(
                  () =>
                    reject(new Error("Instrumented login body unavailable")),
                  5000,
                );
              }),
            ]),
          ).toEqual({ ok: true });
        } finally {
          clearTimeout(timer);
        }
      } finally {
        await page.evaluate(() => {
          window.fetch = window.originalTestFetch;
          delete window.originalTestFetch;
        });
      }
      await page.getByRole("heading", { name: "Your console" }).waitFor();
      let proposalReads = 0;
      let ownerContended = true;
      const busyRetryStarted = Promise.withResolvers();
      const releaseBusyRetry = Promise.withResolvers();
      const foregroundProposalStarted = Promise.withResolvers();
      const releaseForegroundProposal = Promise.withResolvers();
      await page.route("**/api/kernel/owner", async (route) => {
        proposalReads++;
        if (proposalReads === 2) {
          busyRetryStarted.resolve();
          await releaseBusyRetry.promise;
        }
        if (proposalReads === 3) {
          foregroundProposalStarted.resolve();
          await releaseForegroundProposal.promise;
        }
        if (ownerContended)
          return route.fulfill({
            status: 503,
            json: { error: "Kernel read busy" },
          });
        return route.fulfill({
          json: {
            status: "connected",
            actions: ["approve"],
            scope: hostile,
            digest: "a".repeat(64),
            text: hostile,
            forgejoSubjects: [
              {
                repository: "example/synthetic",
                issue: "17",
                base: "f".repeat(40),
              },
              { repository: "example/..", issue: "18", base: null },
              ...Array.from({ length: 16 }, (_, index) => ({
                repository: "example/synthetic",
                issue: String(30 + index),
                base: null,
              })),
            ],
          },
          headers: { "cache-control": "no-store" },
        });
      });
      await page.setViewportSize({ width: 360, height: 800 });
      await page.reload();
      await page
        .getByText(/Kernel proposal unavailable|Kernel read busy/)
        .waitFor();
      const retryProposal = page.getByRole("button", {
        name: "Retry Kernel proposal",
      });
      await retryProposal.press("Enter");
      try {
        await busyRetryStarted.promise;
        expect(await retryProposal.getAttribute("aria-disabled")).toBe("true");
        expect(await hasFocus(retryProposal)).toBe(true);
        expect(await page.locator("pre").count()).toBe(0);
      } finally {
        releaseBusyRetry.resolve();
      }
      await retryProposal.waitFor();
      expect(await hasFocus(retryProposal)).toBe(true);
      try {
        await retryProposal.focus();
        await switchVisibility("hidden");
        await switchVisibility("visible");
        await foregroundProposalStarted.promise;
        expect(await retryProposal.getAttribute("aria-disabled")).toBe("true");
        expect(await hasFocus(retryProposal)).toBe(true);
        await page.keyboard.press("Enter");
        expect(proposalReads).toBe(3);
        expect(await page.locator("pre").count()).toBe(0);
      } finally {
        releaseForegroundProposal.resolve();
      }
      await retryProposal.waitFor();
      await page.getByText(/Kernel read busy/).waitFor();
      expect(await hasFocus(retryProposal)).toBe(true);
      ownerContended = false;
      await retryProposal.press("Enter");
      await page
        .getByText(
          "Verified proposal received when this view opened; it may have changed. Reload to recheck. Approval requires a fresh review.",
        )
        .waitFor();
      expect(await page.locator("pre").textContent()).toBe(hostile);
      expect(await page.locator("pre img").count()).toBe(0);
      expect(await page.evaluate(() => window.ownerInjected)).toBeUndefined();
      const forgeSummary = page.getByText("Forgejo proposal references", {
        exact: true,
      });
      await forgeSummary.press("Enter");
      const forgeLink = page.getByRole("link", {
        name: "Open Forgejo issue example/synthetic#17 (new tab)",
      });
      const forgeDestination =
        "https://forgejo.creatidy.com/example/synthetic/issues/17";
      expect(await forgeLink.getAttribute("href")).toBe(forgeDestination);
      expect(
        await page.getByRole("link", { name: /Open Forgejo issue/ }).count(),
      ).toBe(17);
      expect(
        await page
          .getByRole("link", { name: /Open recorded base/ })
          .getAttribute("href"),
      ).toBe(
        `https://forgejo.creatidy.com/example/synthetic/commit/${"f".repeat(40)}`,
      );
      expect(await forgeLink.getAttribute("rel")).toBe("noopener noreferrer");
      await page.keyboard.press("Tab");
      expect(
        await forgeLink.evaluate(
          (link) =>
            link === document.activeElement &&
            getComputedStyle(link).outlineStyle !== "none",
        ),
      ).toBe(true);
      let finishForgeCheck;
      let forgeCheckStarted;
      const forgeCheck = new Promise((resolve) => {
        forgeCheckStarted = resolve;
      });
      const holdForgeCheck = new Promise((resolve) => {
        finishForgeCheck = resolve;
      });
      await page.setViewportSize({ width: 360, height: 280 });
      const lateForgeLink = page.getByRole("link", {
        name: "Open Forgejo issue example/synthetic#45 (new tab)",
      });
      await lateForgeLink.focus();
      await page.route("**/api/kernel/session-check", async (route) => {
        forgeCheckStarted();
        await holdForgeCheck;
        await route.continue();
      });
      await page.clock.fastForward(10000);
      await forgeCheck;
      await lateForgeLink.waitFor({ state: "detached" });
      // Model the scroll position moving up when the long disclosure shrinks.
      await page.evaluate(() => window.scrollTo(0, 0));
      finishForgeCheck();
      await lateForgeLink.waitFor();
      expect(
        await lateForgeLink.evaluate((link) => {
          const { top, bottom } = link.getBoundingClientRect();
          return (
            document.activeElement === link && top >= 0 && bottom <= innerHeight
          );
        }),
      ).toBe(true);
      await page.setViewportSize({ width: 360, height: 800 });
      await forgeLink.focus();
      await page.unroute("**/api/kernel/session-check");
      await context.route(forgeDestination, (route) =>
        route.fulfill({
          contentType: "text/html",
          body: "<h1>Synthetic Forgejo</h1>",
        }),
      );
      const [forgeTab] = await Promise.all([
        context.waitForEvent("page"),
        page.keyboard.press("Enter"),
      ]);
      await forgeTab
        .getByRole("heading", { name: "Synthetic Forgejo" })
        .waitFor();
      expect(
        await forgeTab.evaluate(() => [window.opener, document.referrer]),
      ).toEqual([null, ""]);
      // Headless Chrome need not change document visibility on new-tab
      // navigation. Exercise the background/foreground transition explicitly.
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await forgeLink.waitFor({ state: "detached" });
      await forgeTab.close();
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await forgeLink.waitFor();
      await page.waitForFunction(() =>
        document.activeElement?.textContent?.includes("example/synthetic#17"),
      );
      await page.keyboard.press("Tab");
      expect(
        await page.evaluate(() => document.activeElement?.textContent),
      ).toContain("Open recorded base");
      await page.evaluate(() =>
        Reflect.deleteProperty(document, "visibilityState"),
      );
      await context.unroute(forgeDestination);
      await page.unroute("**/api/kernel/approval-scope");
      await page.route("**/api/kernel/approval-scope", (route) =>
        route.fulfill({
          json: {
            status: "connected",
            scope: hostile,
            digest: "b".repeat(64),
            proposalDigest: "c".repeat(64),
            text: "unmatched producer data",
          },
        }),
      );
      await page
        .getByRole("button", { name: "Inspect approval scope" })
        .click();
      await page.getByText(/Approval scope unavailable/).waitFor();
      expect(await page.getByText("unmatched producer data").count()).toBe(0);
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
      ).toBe(true);
      expect(
        await page.getByText(/Effective host policy is unknown/).count(),
      ).toBe(1);
      const scopeControl = page.getByRole("button", {
        name: "Inspect approval scope",
      });
      const scopeStarted = Promise.withResolvers();
      const releaseScope = Promise.withResolvers();
      const releaseScopeCheck = Promise.withResolvers();
      const scopeCheckStarted = Promise.withResolvers();
      const heldScopeCheck = async (route) => {
        scopeCheckStarted.resolve();
        await releaseScopeCheck.promise;
        await route.fallback();
      };
      const heldScope = async (route) => {
        scopeStarted.resolve();
        await releaseScope.promise;
        await route
          .fulfill({
            json: {
              status: "connected",
              scope: hostile,
              digest: "b".repeat(64),
              proposalDigest: "a".repeat(64),
              text: "discarded scope response",
            },
          })
          .catch(() => {});
      };
      await page.route("**/api/kernel/approval-scope", heldScope);
      try {
        await scopeControl.press("Enter");
        await scopeStarted.promise;
        const readingScope = page
          .getByRole("status")
          .filter({ hasText: "Reading approval scope." });
        await readingScope.waitFor();
        const scopeStatusNode = await readingScope.elementHandle();
        await page.route("**/api/kernel/session-check", heldScopeCheck);
        const cancelled = page.waitForEvent(
          "requestfailed",
          (request) => request.url() === `${origin}/api/kernel/approval-scope`,
        );
        // A visible reconciliation uses the same cached authorization check as
        // the timer, without racing the scope request's own read deadline.
        await switchVisibility("visible");
        await scopeCheckStarted.promise;
        await cancelled;
        await scopeControl.waitFor({ state: "detached" });
        expect(
          await scopeStatusNode.evaluate(
            (node) =>
              node.isConnected &&
              node.textContent ===
                "Approval scope read interrupted. Inspect it again when the proposal is available.",
          ),
        ).toBe(true);
        expect(await page.locator("pre").count()).toBe(0);
        releaseScopeCheck.resolve();
        await scopeControl.waitFor();
        expect(await hasFocus(scopeControl)).toBe(true);
        expect(await page.getByText("Reading approval scope.").count()).toBe(0);
        expect(
          await page
            .getByText(
              "Approval scope read interrupted. Inspect it again when the proposal is available.",
            )
            .count(),
        ).toBe(1);
        expect(await page.getByText("discarded scope response").count()).toBe(
          0,
        );
      } finally {
        releaseScopeCheck.resolve();
        await page.unroute("**/api/kernel/session-check", heldScopeCheck);
        releaseScope.resolve();
        await page.unroute("**/api/kernel/approval-scope", heldScope);
      }
      const startedScopeBeforeHide = Promise.withResolvers();
      const releaseScopeBeforeHide = Promise.withResolvers();
      const holdScopeBeforeHide = async (route) => {
        startedScopeBeforeHide.resolve();
        await releaseScopeBeforeHide.promise;
        await route.abort("failed").catch(() => {});
      };
      const failScopeReturn = (route) => route.abort("failed");
      await page.route("**/api/kernel/approval-scope", holdScopeBeforeHide);
      await scopeControl.press("Enter");
      try {
        await startedScopeBeforeHide.promise;
        await switchVisibility("hidden");
        await page.route("**/api/kernel/session-check", failScopeReturn);
        await switchVisibility("visible");
        const retryAfterScope = page.getByRole("button", {
          name: "Retry Kernel proposal",
        });
        await retryAfterScope.waitFor();
        expect(
          await page
            .getByRole("status")
            .filter({ hasText: "Approval scope read interrupted." })
            .count(),
        ).toBe(1);
        expect(
          await page
            .getByText(
              "Retry Kernel proposal before inspecting the scope again.",
            )
            .count(),
        ).toBe(1);
        expect(await page.getByText("Reading approval scope.").count()).toBe(0);
        expect(await scopeControl.count()).toBe(0);
        await page.unroute("**/api/kernel/session-check", failScopeReturn);
        await retryAfterScope.press("Enter");
        await scopeControl.waitFor();
        expect(
          await page
            .getByRole("status")
            .filter({ hasText: "Approval scope read interrupted." })
            .count(),
        ).toBe(1);
        expect(
          await page
            .getByText(
              "Retry Kernel proposal before inspecting the scope again.",
            )
            .count(),
        ).toBe(0);
      } finally {
        releaseScopeBeforeHide.resolve();
        await page.unroute("**/api/kernel/approval-scope", holdScopeBeforeHide);
      }
      await page.route("**/api/kernel/approval-scope", (route) =>
        route.fulfill({
          json: {
            status: "connected",
            scope: hostile,
            digest: "b".repeat(64),
            proposalDigest: "a".repeat(64),
            text: hostile,
          },
          headers: { "cache-control": "no-store" },
        }),
      );
      await page
        .getByRole("button", { name: "Inspect approval scope" })
        .click();
      await page.getByText(/Approval scope received/).waitFor();
      const scopeSuccess = page.getByText(/Approval scope received/);
      const scopeDigest = page.getByText(
        `Approval scope SHA-256: ${"b".repeat(64)}`,
        { exact: true },
      );
      await scopeDigest.waitFor();
      for (const _ of [1, 2]) {
        const checkStarted = Promise.withResolvers();
        const releaseCheck = Promise.withResolvers();
        const holdCompletedScopeCheck = async (route) => {
          checkStarted.resolve();
          await releaseCheck.promise;
          await route.fallback();
        };
        await page.route(
          "**/api/kernel/session-check",
          holdCompletedScopeCheck,
        );
        try {
          await page.clock.fastForward(10000);
          await checkStarted.promise;
          await scopeDigest.waitFor({ state: "detached" });
          expect(await scopeSuccess.count()).toBe(0);
          expect(
            await page
              .getByText(
                "Approval scope evidence is temporarily hidden while Console checks the session.",
              )
              .count(),
          ).toBe(1);
        } finally {
          releaseCheck.resolve();
          await page.unroute(
            "**/api/kernel/session-check",
            holdCompletedScopeCheck,
          );
        }
        await scopeDigest.waitFor();
        expect(
          await page
            .getByRole("status")
            .filter({ hasText: "Approval scope received" })
            .count(),
        ).toBe(0);
        expect(await scopeSuccess.count()).toBe(1);
      }
      expect(await page.locator("pre").count()).toBe(2);
      expect(await page.locator("pre img").count()).toBe(0);
      expect(await page.evaluate(() => window.ownerInjected)).toBeUndefined();
      let approvals = 0;
      const reviewStarted = Promise.withResolvers();
      const releaseReview = Promise.withResolvers();
      const reviewStartedWhileChecking = Promise.withResolvers();
      const releaseReviewWhileChecking = Promise.withResolvers();
      let reviewRequests = 0;
      await page.route("**/api/kernel/owner-review", async (route) => {
        if (++reviewRequests === 1) {
          reviewStarted.resolve();
          await releaseReview.promise;
          return route.fulfill({ status: 503 });
        }
        if (reviewRequests === 2) {
          reviewStartedWhileChecking.resolve();
          await releaseReviewWhileChecking.promise;
          return route.fulfill({
            status: 409,
            json: { error: "Unresolved command; inspect history" },
          });
        }
        return route.fulfill({
          json: {
            review: "f".repeat(64),
            scope: hostile,
            proposalDigest: "a".repeat(64),
            scopeDigest: "b".repeat(64),
            revision: "-1",
            status: "absent",
            approvalExpiry: "2000000000",
            text: hostile,
          },
        });
      });
      await page.route("**/api/kernel/owner", (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        approvals++;
        expect(route.request().postDataJSON()).toEqual({
          action: "approve",
          review: "f".repeat(64),
        });
        if (approvals === 1)
          return route.fulfill({ status: 503, json: { kind: "not-sent" } });
        return route.fulfill({ json: { kind: "unknown" } });
      });
      const expiryField = page.getByLabel("Requested producer expiry");
      const invalidReview = page.getByRole("button", {
        name: "Review exact approval",
      });
      for (const invalid of ["0", "012", "12345678901234567890"]) {
        await expiryField.fill(invalid);
        expect(await expiryField.getAttribute("aria-invalid")).toBe("true");
        expect(await expiryField.getAttribute("aria-describedby")).toContain(
          "kernel-approval-expiry-error",
        );
        expect(
          await page
            .getByText("Use 1 to 19 digits, starting with 1 to 9.")
            .count(),
        ).toBe(1);
        await invalidReview.press("Enter");
        expect(reviewRequests).toBe(0);
      }
      await expiryField.fill("9223372036854775808");
      expect(
        await page
          .getByText("Enter a value no greater than 9223372036854775807.")
          .count(),
      ).toBe(1);
      await invalidReview.press("Enter");
      expect(reviewRequests).toBe(0);
      const expiredReview = (route) =>
        route.fulfill({
          status: 409,
          json: { error: "Approval deadline expired" },
        });
      await page.route("**/api/kernel/owner-review", expiredReview);
      await expiryField.fill("1");
      await invalidReview.press("Enter");
      await page
        .getByText("The requested expiry has passed. No approval was sent.")
        .waitFor();
      expect(await expiryField.getAttribute("aria-invalid")).toBe("true");
      expect(await hasFocus(expiryField)).toBe(true);
      await page.unroute("**/api/kernel/owner-review", expiredReview);
      await expiryField.fill("2000000000");
      expect(await expiryField.getAttribute("aria-invalid")).toBeNull();
      const releaseApprovalCheck = Promise.withResolvers();
      const holdApprovalCheck = async (route) => {
        await releaseApprovalCheck.promise;
        await route.fallback();
      };
      await page.route("**/api/kernel/session-check", holdApprovalCheck);
      try {
        expect(await hasFocus(expiryField)).toBe(true);
        await page.clock.fastForward(10000);
        await expiryField.waitFor({ state: "hidden" });
      } finally {
        releaseApprovalCheck.resolve();
      }
      await expiryField.waitFor();
      await page.unroute("**/api/kernel/session-check", holdApprovalCheck);
      expect(await hasFocus(expiryField)).toBe(true);
      expect(await expiryField.inputValue()).toBe("2000000000");
      const reviewControl = page.getByRole("button", {
        name: "Review exact approval",
      });
      await reviewControl.press("Enter");
      try {
        await reviewStarted.promise;
        expect(await hasFocus(reviewControl)).toBe(true);
        expect(await reviewControl.getAttribute("aria-disabled")).toBe("true");
        const duringReview = Promise.withResolvers();
        const releaseDuringReview = Promise.withResolvers();
        const overlap = async (route) => {
          duringReview.resolve();
          await releaseDuringReview.promise;
          await route.fallback();
        };
        await page.route("**/api/kernel/session-check", overlap);
        try {
          await switchVisibility("visible");
          await duringReview.promise;
          await reviewControl.waitFor({ state: "hidden" });
        } finally {
          releaseDuringReview.resolve();
        }
        await reviewControl.waitFor();
        await page.unroute("**/api/kernel/session-check", overlap);
        expect(await hasFocus(reviewControl)).toBe(true);
        expect(await reviewControl.getAttribute("aria-disabled")).toBe("true");
        await page.keyboard.press("Enter");
        expect(reviewRequests).toBe(1);
      } finally {
        releaseReview.resolve();
      }
      await page
        .getByText("Review unavailable; no approval was sent.")
        .waitFor();
      expect(await hasFocus(reviewControl)).toBe(true);
      await reviewControl.press("Enter");
      const releaseCheckAfterReview = Promise.withResolvers();
      const checkAfterReviewStarted = Promise.withResolvers();
      const heldCheckAfterReview = async (route) => {
        checkAfterReviewStarted.resolve();
        await releaseCheckAfterReview.promise;
        await route.fallback();
      };
      await page.route("**/api/kernel/session-check", heldCheckAfterReview);
      try {
        await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
        await reviewStartedWhileChecking.promise;
        const progress = page
          .getByRole("status")
          .filter({ hasText: "Reading current review evidence." });
        await progress.waitFor();
        const liveNode = await progress.elementHandle();
        await switchVisibility("visible");
        await checkAfterReviewStarted.promise;
        await reviewControl.waitFor({ state: "hidden" });
        releaseReviewWhileChecking.resolve();
        await page
          .getByText(
            "A previous command is unresolved; inspect command history. No approval was sent.",
            { exact: true },
          )
          .waitFor({ state: "attached" });
        const exposed = await liveNode.evaluate(
          (node) =>
            node.isConnected &&
            !node.closest("[hidden]") &&
            /previous command is unresolved/i.test(node.textContent),
        );
        expect(exposed).toBe(true);
        expect(
          await page.getByRole("button", { name: "Confirm approval" }).count(),
        ).toBe(0);
        expect(await reviewControl.isVisible()).toBe(false);
        expect(approvals).toBe(0);
      } finally {
        releaseReviewWhileChecking.resolve();
        releaseCheckAfterReview.resolve();
        await page.clock.resume();
      }
      await reviewControl.waitFor();
      await page.unroute("**/api/kernel/session-check", heldCheckAfterReview);
      expect(await hasFocus(reviewControl)).toBe(true);
      await reviewControl.press("Enter");
      await page.getByText(/Review these exact values/).waitFor();
      expect(await hasFocus(reviewControl)).toBe(true);
      await page.setViewportSize({ width: 320, height: 640 });
      await assertReflow();
      await page.setViewportSize({ width: 1280, height: 720 });
      expect(await page.locator("pre img").count()).toBe(0);
      expect(await page.getByText(/Observed revision: -1/).count()).toBe(1);
      await page
        .getByRole("button", { name: "Confirm approval" })
        .press("Enter");
      await page.getByText(/No approval was sent/).waitFor();
      expect(
        await hasFocus(page.getByRole("heading", { name: "Command history" })),
      ).toBe(true);
      expect(await page.getByText(/Approval outcome.*unknown/).count()).toBe(0);
      await page.getByRole("button", { name: "Review exact approval" }).click();
      await page.getByRole("button", { name: "Confirm approval" }).click();
      await page.getByText(/Approval outcome is unknown/).waitFor();
      expect(approvals).toBe(2);
      const journalStarted = Promise.withResolvers();
      const releaseJournal = Promise.withResolvers();
      let omitCheckedCommand = false;
      let checkedCommandRefused = false;
      let receiptPending = false;
      await page.route("**/api/kernel/owner-journal", async (route) => {
        journalStarted.resolve();
        await releaseJournal.promise;
        return route.fulfill({
          json: {
            status: "available",
            commands: [
              {
                commandId: "synthetic-command",
                scope: hostile,
                action: "approve",
                outcome: checkedCommandRefused ? "refused" : "unknown",
                ...(receiptPending ? { receiptPending: true } : {}),
                approval: {
                  revision: "-1",
                  proposalDigest: "a".repeat(64),
                  scopeDigest: "b".repeat(64),
                  decisionId: "decision",
                  requestedExpiry: "2000000000",
                },
                receipt: null,
                canReplay: !checkedCommandRefused,
              },
              {
                commandId: "different-synthetic-command",
                scope: hostile,
                action: "approve",
                outcome: "refused",
                canReplay: false,
                approval: {
                  revision: "0",
                  proposalDigest: "a".repeat(64),
                  scopeDigest: "b".repeat(64),
                  decisionId: "different-decision",
                  requestedExpiry: "2000000001",
                },
                receipt: null,
              },
            ].filter(
              (entry) =>
                !omitCheckedCommand || entry.commandId !== "synthetic-command",
            ),
          },
        });
      });
      const journal = page.getByRole("button", {
        name: "Inspect command history",
      });
      await journal.press("Enter");
      try {
        await journalStarted.promise;
        expect(await hasFocus(journal)).toBe(true);
        expect(await journal.getAttribute("aria-disabled")).toBe("true");
        await page
          .getByRole("status")
          .filter({ hasText: "Reading command history." })
          .waitFor();
        await page.keyboard.press("Enter");
      } finally {
        releaseJournal.resolve();
      }
      await page.getByText(/outcome unknown; do not retry blindly/).waitFor();
      const historyRegion = page.getByRole("region", {
        name: "Command history",
        exact: true,
      });
      const historyCaveat = historyRegion.getByText(
        "Command history is local evidence, not proof of current authority or effects.",
        { exact: true },
      );
      expect(await historyCaveat.isVisible()).toBe(true);
      expect(
        await historyRegion
          .getByRole("status")
          .filter({ hasText: "Command history read." })
          .count(),
      ).toBe(1);
      expect(await hasFocus(journal)).toBe(true);
      expect(await journal.isEnabled()).toBe(true);
      const receiptControl = page.getByRole("button", {
        name: "Check original receipt",
      });
      const releaseHistoryCheck = Promise.withResolvers();
      const holdHistoryCheck = async (route) => {
        await releaseHistoryCheck.promise;
        await route.fallback();
      };
      await page.route("**/api/kernel/session-check", holdHistoryCheck);
      try {
        await receiptControl.focus();
        await page.clock.fastForward(10000);
        await receiptControl.waitFor({ state: "detached" });
        expect(await historyCaveat.count()).toBe(0);
      } finally {
        releaseHistoryCheck.resolve();
      }
      await receiptControl.waitFor();
      await page.unroute("**/api/kernel/session-check", holdHistoryCheck);
      expect(await historyCaveat.isVisible()).toBe(true);
      expect(
        await historyRegion
          .getByRole("status")
          .filter({
            hasText: /Command history read|Command history is local evidence/,
          })
          .count(),
      ).toBe(0);
      expect(await hasFocus(receiptControl)).toBe(true);
      // Do not let an unrelated history check erase a newer command outcome.
      const preSubmissionJournal = (route) =>
        route.fulfill({ json: { status: "available", commands: [] } });
      await page.route("**/api/kernel/owner-journal", preSubmissionJournal);
      await journal.press("Enter");
      const oldEmptyHistory = historyRegion.getByText(
        "No command entries are retained in this history.",
        { exact: true },
      );
      await oldEmptyHistory.waitFor();
      await page.unroute("**/api/kernel/owner-journal", preSubmissionJournal);
      await reviewControl.press("Enter");
      await page
        .getByRole("button", { name: "Confirm approval" })
        .press("Enter");
      const unknownApproval = page.getByText(/Approval outcome is unknown/);
      await unknownApproval.waitFor();
      expect(await oldEmptyHistory.count()).toBe(0);
      expect(
        await hasFocus(
          historyRegion.getByRole("heading", { name: "Command history" }),
        ),
      ).toBe(true);
      expect(approvals).toBe(3);
      await reviewControl.press("Enter");
      const reviewInstruction = page.getByText(/Review these exact values/);
      const confirmApproval = page.getByRole("button", {
        name: "Confirm approval",
      });
      await reviewInstruction.waitFor();
      expect(await confirmApproval.count()).toBe(1);
      const reviewStatus = page.getByRole("status").filter({
        hasText: /Approval review prepared|Review these exact values/,
      });
      const readyStatus = await reviewStatus.textContent();
      for (const _ of [1, 2]) {
        const pollStarted = Promise.withResolvers();
        const releasePoll = Promise.withResolvers();
        const holdPoll = async (route) => {
          pollStarted.resolve();
          await releasePoll.promise;
          await route.fallback();
        };
        await page.route("**/api/kernel/session-check", holdPoll);
        try {
          await page.clock.fastForward(10000);
          await pollStarted.promise;
          await page
            .getByText(
              /Waiting for the session check before showing the values/,
            )
            .waitFor();
          expect(await reviewStatus.textContent()).toBe(readyStatus);
          expect(await confirmApproval.count()).toBe(0);
        } finally {
          releasePoll.resolve();
          await page.unroute("**/api/kernel/session-check", holdPoll);
        }
        await confirmApproval.waitFor();
        expect(await reviewStatus.textContent()).toBe(readyStatus);
      }
      const holdPreparedCheck = Promise.withResolvers();
      const releasePreparedCheck = Promise.withResolvers();
      const failedPreparedCheck = async (route) => {
        holdPreparedCheck.resolve();
        await releasePreparedCheck.promise;
        await route.abort("failed");
      };
      await page.route("**/api/kernel/session-check", failedPreparedCheck);
      try {
        await switchVisibility("visible");
        await holdPreparedCheck.promise;
        await page
          .getByText(/Waiting for the session check before showing the values/)
          .waitFor();
        expect(await confirmApproval.count()).toBe(0);
      } finally {
        releasePreparedCheck.resolve();
      }
      const recoverPrepared = page.getByRole("button", {
        name: "Retry Kernel proposal",
      });
      await recoverPrepared.waitFor();
      expect(
        await page
          .getByText(/Waiting for the session check before showing the values/)
          .count(),
      ).toBe(0);
      expect(
        await page
          .getByText(
            /Approval review hidden because the session could not be confirmed/,
          )
          .count(),
      ).toBe(1);
      expect(await confirmApproval.count()).toBe(0);
      await page.unroute("**/api/kernel/session-check", failedPreparedCheck);
      await recoverPrepared.press("Enter");
      await reviewInstruction.waitFor();
      expect(await confirmApproval.count()).toBe(1);
      await journal.press("Enter");
      await receiptControl.waitFor();
      expect(await confirmApproval.count()).toBe(0);
      expect(await reviewInstruction.count()).toBe(0);
      expect(await unknownApproval.count()).toBe(1);
      expect(approvals).toBe(3);
      for (const moveFocus of [false, true]) {
        const recheckStarted = Promise.withResolvers();
        const releaseRecheck = Promise.withResolvers();
        const failedRecheck = async (route) => {
          recheckStarted.resolve();
          await releaseRecheck.promise;
          await route.abort("failed").catch(() => {});
        };
        await page.route("**/api/kernel/session-check", failedRecheck);
        try {
          await receiptControl.focus();
          await page.clock.fastForward(10000);
          await recheckStarted.promise;
          await receiptControl.waitFor({ state: "detached" });
          if (moveFocus) {
            await journal.focus();
            releaseRecheck.resolve();
          } else {
            await page.clock.fastForward(5000);
          }
          const historyRegion = page.getByRole("region", {
            name: "Command history",
            exact: true,
          });
          await historyRegion
            .getByRole("status")
            .filter({
              hasText:
                "Command history unavailable. Inspect command history again.",
            })
            .waitFor({ timeout: 2000 });
          expect(await receiptControl.count()).toBe(0);
          expect(await unknownApproval.count()).toBe(1);
          expect(
            await hasFocus(
              moveFocus
                ? journal
                : historyRegion.getByRole("heading", {
                    name: "Command history",
                  }),
            ),
          ).toBe(true);
        } finally {
          releaseRecheck.resolve();
          await page.unroute("**/api/kernel/session-check", failedRecheck);
        }
        await journal.press("Enter");
        await receiptControl.waitFor();
      }
      const cancelledJournalStarted = Promise.withResolvers();
      const releaseCancelledJournal = Promise.withResolvers();
      const delayedJournal = async (route) => {
        cancelledJournalStarted.resolve();
        await releaseCancelledJournal.promise;
        await route.fallback().catch(() => {});
      };
      await page.route("**/api/kernel/owner-journal", delayedJournal);
      try {
        await journal.press("Enter");
        await cancelledJournalStarted.promise;
        await page.getByText("Reading command history.").waitFor();
        await switchVisibility("hidden");
        await switchVisibility("visible");
        expect(await journal.isEnabled()).toBe(true);
        expect(await receiptControl.count()).toBe(0);
        expect(await page.getByText("Reading command history.").count()).toBe(
          0,
        );
        expect(
          await page
            .getByText(
              "Command history read interrupted. Inspect command history again.",
            )
            .count(),
        ).toBe(1);
        expect(await unknownApproval.count()).toBe(1);
      } finally {
        releaseCancelledJournal.resolve();
        await page.unroute("**/api/kernel/owner-journal", delayedJournal);
      }
      await journal.press("Enter");
      await receiptControl.waitFor();
      const historyHeading = page.getByRole("heading", {
        name: "Command history",
      });
      for (const moveFocus of [false, true]) {
        await receiptControl.focus();
        await switchVisibility("hidden");
        await receiptControl.waitFor({ state: "detached" });
        expect(await hasFocus(historyHeading)).toBe(false);
        if (moveFocus) await journal.focus();
        await switchVisibility("visible");
        expect(await hasFocus(moveFocus ? journal : historyHeading)).toBe(true);
        expect(await receiptControl.count()).toBe(0);
        await journal.press("Enter");
        await receiptControl.waitFor();
      }
      const replayStarted = Promise.withResolvers();
      const releaseReplay = Promise.withResolvers();
      await page.route("**/api/kernel/owner-replay", async (route) => {
        replayStarted.resolve();
        await releaseReplay.promise;
        expect(route.request().postDataJSON()).toEqual({
          commandId: "synthetic-command",
        });
        return route.fulfill({ json: { kind: "historical-receipt-shape" } });
      });
      await page
        .getByRole("button", { name: "Check original receipt" })
        .press("Enter");
      try {
        await replayStarted.promise;
        expect(await hasFocus(historyHeading)).toBe(true);
      } finally {
        releaseReplay.resolve();
      }
      await page.getByText(/A historical receipt was returned/).waitFor();
      expect(await hasFocus(historyHeading)).toBe(true);
      await journal.press("Enter");
      await page.getByText(/command different-synthetic-command/).waitFor();
      const receiptNotice = page
        .getByRole("status")
        .filter({ hasText: "A historical receipt was returned" });
      const outcomeSubject = page.locator("#kernel-outcome-subject");
      const receiptStatusText = await receiptNotice.textContent();
      expect(receiptStatusText).toContain("Previous outcome check:");
      expect(await receiptNotice.getAttribute("aria-describedby")).toBe(
        "kernel-outcome-subject",
      );
      expect(await outcomeSubject.locator("code").textContent()).toBe(
        '"synthetic-command"',
      );
      const historyOnlyStarted = Promise.withResolvers();
      const releaseHistoryOnly = Promise.withResolvers();
      let reconcilingChecks = 0;
      const holdHistoryOnly = async (route) => {
        // The proposal check dispatched first succeeds; the history check
        // stays pending, so only the history authorization is unsettled.
        if (++reconcilingChecks === 1) return route.fallback();
        historyOnlyStarted.resolve();
        await releaseHistoryOnly.promise;
        await route.fallback();
      };
      await page.route("**/api/kernel/session-check", holdHistoryOnly);
      try {
        await page.clock.fastForward(10000);
        await historyOnlyStarted.promise;
        await page
          .getByText(/command different-synthetic-command/)
          .waitFor({ state: "detached" });
        await scopeControl.waitFor();
        expect(await outcomeSubject.count()).toBe(0);
        expect(await receiptNotice.textContent()).toBe(receiptStatusText);
      } finally {
        releaseHistoryOnly.resolve();
        await page.unroute("**/api/kernel/session-check", holdHistoryOnly);
      }
      await page.getByText(/command different-synthetic-command/).waitFor();
      await switchVisibility("hidden");
      await page
        .getByText(/command different-synthetic-command/)
        .waitFor({ state: "detached" });
      expect(await outcomeSubject.count()).toBe(0);
      await switchVisibility("visible");
      await scopeControl.waitFor();
      expect(await outcomeSubject.count()).toBe(0);
      expect(await receiptNotice.textContent()).toBe(receiptStatusText);
      await journal.press("Enter");
      await page.getByText(/command different-synthetic-command/).waitFor();
      expect(await outcomeSubject.locator("code").textContent()).toBe(
        '"synthetic-command"',
      );
      expect(await receiptNotice.getAttribute("aria-describedby")).toBe(
        "kernel-outcome-subject",
      );
      const unavailableReplay = (route) => route.fulfill({ status: 409 });
      await page.route("**/api/kernel/owner-replay", unavailableReplay);
      await receiptControl.press("Enter");
      const lookupStatus = page
        .getByRole("status")
        .filter({ hasText: "Previous outcome check:" });
      await lookupStatus
        .filter({ hasText: "No authorized outcome was available." })
        .waitFor();
      expect(await lookupStatus.textContent()).not.toContain("refused");
      expect(await outcomeSubject.count()).toBe(0);
      await page.unroute("**/api/kernel/owner-replay", unavailableReplay);
      await journal.press("Enter");
      await receiptControl.waitFor();
      const refusedReplay = (route) => {
        checkedCommandRefused = true;
        return route.fulfill({ json: { kind: "terminal-refusal" } });
      };
      await page.route("**/api/kernel/owner-replay", refusedReplay);
      await receiptControl.press("Enter");
      await lookupStatus.waitFor();
      const assertKnownRefusal = async () => {
        const text = await lookupStatus.textContent();
        expect(text).toContain(
          "Kernel refused the previously checked approval before execution",
        );
        expect(text).toContain("Do not retry that approval.");
        expect(text).toContain(
          "Inspect command history for the matching entry.",
        );
      };
      await assertKnownRefusal();
      expect(await outcomeSubject.count()).toBe(0);
      const failedJournal = (route) => route.fulfill({ status: 503 });
      await page.route("**/api/kernel/owner-journal", failedJournal);
      await journal.press("Enter");
      await page
        .getByText("Command history unavailable.", { exact: true })
        .waitFor();
      await assertKnownRefusal();
      expect(await outcomeSubject.count()).toBe(0);
      await page.unroute("**/api/kernel/owner-journal", failedJournal);
      const emptyJournal = (route) =>
        route.fulfill({ json: { status: "available", commands: [] } });
      await page.route("**/api/kernel/owner-journal", emptyJournal);
      const emptyHistory = page.getByText(
        "No command entries are retained in this history.",
        { exact: true },
      );
      await journal.press("Enter");
      await page
        .getByText(
          /Command history is local evidence|No command entries are retained/,
        )
        .waitFor();
      expect(await emptyHistory.count()).toBe(1);
      expect(
        await page
          .getByRole("region", { name: "Command history" })
          .locator("ul")
          .count(),
      ).toBe(0);
      await page.unroute("**/api/kernel/owner-journal", emptyJournal);
      for (const failEmptyCheck of [false, true]) {
        const emptyCheckHeld = Promise.withResolvers();
        const releaseEmptyCheck = Promise.withResolvers();
        let checks = 0;
        const checkEmptyHistory = async (route) => {
          if (++checks === 1) return route.fallback();
          emptyCheckHeld.resolve();
          await releaseEmptyCheck.promise;
          if (failEmptyCheck) await route.abort("failed");
          else await route.fallback();
        };
        await page.route("**/api/kernel/session-check", checkEmptyHistory);
        try {
          await page.clock.fastForward(10000);
          await emptyCheckHeld.promise;
          expect(await emptyHistory.count()).toBe(0);
          expect(
            await page
              .getByText(
                "Command history is temporarily hidden while Console checks the session.",
              )
              .count(),
          ).toBe(1);
          await assertKnownRefusal();
        } finally {
          releaseEmptyCheck.resolve();
          await page.unroute("**/api/kernel/session-check", checkEmptyHistory);
        }
        if (failEmptyCheck) {
          await page
            .getByText(
              "Command history unavailable. Inspect command history again.",
            )
            .waitFor();
          expect(await emptyHistory.count()).toBe(0);
        } else {
          await emptyHistory.waitFor();
        }
      }
      omitCheckedCommand = true;
      await journal.press("Enter");
      await page.getByText(/command different-synthetic-command/).waitFor();
      expect(await receiptControl.count()).toBe(0);
      await assertKnownRefusal();
      expect(await outcomeSubject.count()).toBe(0);
      omitCheckedCommand = false;
      await journal.press("Enter");
      await outcomeSubject.waitFor();
      await assertKnownRefusal();
      expect(await outcomeSubject.locator("code").textContent()).toBe(
        '"synthetic-command"',
      );
      expect(await lookupStatus.getAttribute("aria-describedby")).toBe(
        "kernel-outcome-subject",
      );
      await page.unroute("**/api/kernel/owner-replay", refusedReplay);
      receiptPending = true;
      checkedCommandRefused = false;
      await journal.press("Enter");
      await page.getByText(/verified outcome awaiting local save/).waitFor();
      expect(await receiptControl.count()).toBe(0);
      receiptPending = false;

      await page.evaluate(() => {
        const fetchBefore = window.fetch;
        window.fetch = function (resource, options) {
          if (resource === "/api/kernel/owner" && options?.method === "POST") {
            window.fetch = fetchBefore;
            return Promise.resolve({
              ok: true,
              status: 200,
              json: () =>
                new Promise((resolve) => {
                  window.releaseObsoleteApprovalBody = () =>
                    resolve({
                      kind: "historical-receipt-shape",
                      action: "approve",
                    });
                }),
            });
          }
          return fetchBefore.call(window, resource, options);
        };
      });
      await reviewControl.press("Enter");
      await page
        .getByRole("button", { name: "Confirm approval" })
        .press("Enter");
      await page.waitForFunction(() =>
        Boolean(window.releaseObsoleteApprovalBody),
      );
      await switchVisibility("hidden");
      await switchVisibility("visible");
      const heldHistory = Promise.withResolvers();
      const releaseHeldHistory = Promise.withResolvers();
      const holdHistoryAfterConfirmation = async (route) => {
        heldHistory.resolve();
        await releaseHeldHistory.promise;
        await route.fallback();
      };
      await page.route(
        "**/api/kernel/owner-journal",
        holdHistoryAfterConfirmation,
      );
      await journal.press("Enter");
      try {
        await heldHistory.promise;
        await page.evaluate(() => window.releaseObsoleteApprovalBody());
        expect(await journal.getAttribute("aria-disabled")).toBe("true");
        expect(
          await page.getByText(/Approval outcome may be unknown/).count(),
        ).toBe(1);
        expect(
          await page
            .getByText(/A historical approval receipt was returned/)
            .count(),
        ).toBe(0);
      } finally {
        releaseHeldHistory.resolve();
        await page.unroute(
          "**/api/kernel/owner-journal",
          holdHistoryAfterConfirmation,
        );
      }
      await receiptControl.waitFor();
      await switchVisibility("hidden");
      await switchVisibility("visible");
      await page.clock.fastForward(10000);
      await page
        .getByRole("button", { name: "Inspect approval scope" })
        .click();
      await page.getByText(/Approval scope received/).waitFor();
      expect(await page.locator("pre").count()).toBe(2);
      let checks = 0;
      if (!(await forgeLink.isVisible())) await forgeSummary.press("Enter");
      await forgeLink.focus();
      await page.route("**/api/kernel/session-check", (route) => {
        checks++;
        return checks === 1 ? route.abort("failed") : route.continue();
      });
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      await page.getByText(/Kernel proposal unavailable/).waitFor();
      expect(await page.locator("pre").count()).toBe(0);
      expect(await forgeLink.count()).toBe(0);
      expect(await page.evaluate(() => document.activeElement?.id)).toBe(
        "kernel-owner-heading",
      );
      await page
        .getByRole("button", { name: "Retry Kernel proposal" })
        .press("Enter");
      await page.getByText(hostile, { exact: false }).first().waitFor();
      expect(
        await hasFocus(
          page.getByRole("heading", { name: "Kernel owner actions" }),
        ),
      ).toBe(true);
      expect(checks).toBe(2);
      expect(proposalReads).toBe(4);
      expect(await forgeLink.isVisible()).toBe(false);
      await page.unroute("**/api/kernel/session-check");
      const retryCacheRead = Promise.withResolvers();
      const releaseRetryCacheRead = Promise.withResolvers();
      let retryChecks = 0;
      const failThenHold = async (route) => {
        if (++retryChecks === 1) return route.abort("failed");
        retryCacheRead.resolve();
        await releaseRetryCacheRead.promise;
        return route.continue();
      };
      await page.route("**/api/kernel/session-check", failThenHold);
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      const cachedRetry = page.getByRole("button", {
        name: "Retry Kernel proposal",
      });
      await cachedRetry.press("Enter");
      const movedFocus = page.getByRole("button", {
        name: "Inspect command history",
      });
      try {
        await retryCacheRead.promise;
        expect(await cachedRetry.getAttribute("aria-disabled")).toBe("true");
        expect(await hasFocus(cachedRetry)).toBe(true);
        expect(await page.locator("pre").count()).toBe(0);
        await movedFocus.focus();
      } finally {
        releaseRetryCacheRead.resolve();
      }
      await page.getByText(hostile, { exact: false }).first().waitFor();
      expect(await hasFocus(movedFocus)).toBe(true);
      expect(proposalReads).toBe(4);
      await page.unroute("**/api/kernel/session-check", failThenHold);

      // The first outage hides the evidence. Later passive checks must keep
      // that same notice and control, even if the response is delayed.
      const outage = page.getByText(/Kernel proposal unavailable/);
      const failSessionCheck = (route) => route.abort("failed");
      await page.route("**/api/kernel/session-check", failSessionCheck);
      await page.clock.fastForward(10000);
      await outage.waitFor();
      await page.unroute("**/api/kernel/session-check", failSessionCheck);
      await cachedRetry.focus();
      const retryNode = await cachedRetry.elementHandle();
      const outageNode = await outage.elementHandle();
      for (const recover of [false, false, true]) {
        const started = Promise.withResolvers();
        const release = Promise.withResolvers();
        const passiveCheck = async (route) => {
          started.resolve();
          await release.promise;
          if (recover) return route.continue();
          return route.abort("failed");
        };
        await page.route("**/api/kernel/session-check", passiveCheck);
        const finished = recover
          ? page.waitForResponse(`${origin}/api/kernel/session-check`)
          : page.waitForEvent(
              "requestfailed",
              (request) =>
                request.url() === `${origin}/api/kernel/session-check`,
            );
        try {
          await page.clock.fastForward(10000);
          await started.promise;
          expect(
            await retryNode.evaluate((node) => node === document.activeElement),
          ).toBe(true);
          expect(
            await outageNode.evaluate(
              (node) =>
                node.isConnected &&
                node.textContent.includes("Kernel proposal unavailable"),
            ),
          ).toBe(true);
          expect(await page.locator("pre").count()).toBe(0);
        } finally {
          release.resolve();
        }
        await finished;
        await page.unroute("**/api/kernel/session-check", passiveCheck);
        if (!recover) await outage.waitFor();
      }
      await page.getByText(hostile, { exact: false }).first().waitFor();
      expect(
        await hasFocus(
          page.getByRole("heading", { name: "Kernel owner actions" }),
        ),
      ).toBe(true);
      expect(proposalReads).toBe(4);
      let releaseCheck;
      let checkStarted;
      const started = new Promise((resolve) => {
        checkStarted = resolve;
      });
      const held = new Promise((resolve) => {
        releaseCheck = resolve;
      });
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.locator("pre").waitFor({ state: "hidden" });
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.getByText(hostile, { exact: false }).first().waitFor();
      await page.route("**/api/kernel/session-check", async (route) => {
        checkStarted();
        await held;
        await route.fulfill({ json: { authenticated: true } }).catch(() => {});
      });
      await started;
      expect(await page.locator("pre").count()).toBe(0);
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(await page.locator("pre").count()).toBe(0);
      await page.route("**/api/kernel/session-check", (route) =>
        route.fulfill({ status: 401, json: { error: "expired" } }),
      );
      await page.evaluate(() => {
        window.invalidationSignals = [];
        window.invalidationChannel = new BroadcastChannel(
          "creatidy-console-session-v1",
        );
        window.invalidationChannel.onmessage = (event) =>
          window.invalidationSignals.push(event.data);
      });
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      await page.waitForFunction(() => window.invalidationSignals.length > 0);
      expect(await page.evaluate(() => window.invalidationSignals)).toEqual([
        null,
      ]);
      await page.evaluate(() => window.invalidationChannel.close());
      releaseCheck();
      expect(await page.locator("pre").count()).toBe(0);
      await page.unroute("**/api/kernel/session-check");
      await page.unroute("**/api/kernel/owner");
      await page
        .getByLabel("Owner password", { exact: true })
        .fill("synthetic-owner-password");
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.getByRole("heading", { name: "Your console" }).waitFor();
      await page.setViewportSize({ width: 1280, height: 720 });
      expect(
        await page.evaluate(() =>
          fetch("/api/application").then((response) => response.status),
        ),
      ).toBe(200);
      let upstreamMode = "connected";
      let calls = 0;
      const upstreamRequests = [];
      const key = "synthetic-browser-observer-key";
      const adminRequests = [];
      const adminNavigationRequests = [];
      const unexpectedAdminNavigationRequests = [];
      const faviconReceived = Promise.withResolvers();
      let allowAdminNavigation = false;
      const position = {
        epoch: "a".repeat(32),
        sequence: 1,
        provenance: "b".repeat(64),
        schema_version: 1,
      };
      const fakeSnapshot = {
        schema_version: 1,
        mode: "execution_gateway",
        resources: [
          {
            identity: {
              resource_id: "resource-a",
              channel: "api",
              provider: "provider-a",
              model: "m".repeat(64),
              variant: null,
              entitlement: "allowed",
            },
            origin: "source",
            enabled: true,
            worker_connected: null,
            observed_at: "2026-01-01T00:00:00.000Z",
            freshness: "stale",
            health: null,
            availability: "unknown",
            quota_facts: [],
          },
        ],
        sources: [],
        discoveries: [],
      };
      let heldRefresh;
      const holdRouterRefresh = () =>
        new Promise((resolve) => {
          heldRefresh = resolve;
        });
      upstream = createHttpServer((request, response) => {
        const requestRecord = `${request.method} ${request.url}`;
        upstreamRequests.push(requestRecord);
        if (["/admin", "/admin/login", "/favicon.ico"].includes(request.url)) {
          const requests = allowAdminNavigation
            ? adminNavigationRequests
            : unexpectedAdminNavigationRequests;
          requests.push(requestRecord);
        }
        if (request.url === "/admin") {
          adminRequests.push({
            method: request.method,
            cookie: request.headers.cookie,
            authorization: request.headers.authorization,
            referer: request.headers.referer,
          });
          response.writeHead(303, { location: "/admin/login" }).end();
          return;
        }
        if (request.url === "/admin/login") {
          response
            .writeHead(200, { "content-type": "text/html" })
            .end("<h1>Synthetic Router sign-in required</h1>");
          return;
        }
        if (request.url === "/favicon.ico") {
          if (allowAdminNavigation) faviconReceived.resolve();
          response.writeHead(204).end();
          return;
        }
        calls++;
        if (upstreamMode === "hold") {
          heldRefresh(response);
          return;
        }
        if (
          request.headers.authorization !== `Bearer ${key}` ||
          upstreamMode === "denied"
        ) {
          response.writeHead(401).end();
          return;
        }
        if (upstreamMode === "disconnected") {
          response.writeHead(503).end();
          return;
        }
        response.setHeader("content-type", "application/json");
        if (request.method === "GET")
          response.end(
            JSON.stringify({
              schema_version: upstreamMode === "unsupported" ? 2 : 1,
              cursor: position,
              snapshot:
                upstreamMode === "hostile"
                  ? {
                      ...fakeSnapshot,
                      resources: [
                        {
                          ...fakeSnapshot.resources[0],
                          identity: {
                            ...fakeSnapshot.resources[0].identity,
                            model: '<img src=x onerror="window.injected=1">',
                          },
                        },
                      ],
                    }
                  : fakeSnapshot,
            }),
          );
        else
          response.end(
            JSON.stringify({
              schema_version: 1,
              cursor: position,
              events: [],
              resync:
                upstreamMode === "gap"
                  ? { snapshot: fakeSnapshot, cursor: position }
                  : null,
              resync_reason: upstreamMode === "gap" ? "history_gap" : null,
              provenance_current: true,
            }),
          );
      });
      await new Promise((resolve, reject) => {
        upstream.once("error", reject);
        upstream.listen(0, "127.0.0.1", resolve);
      });
      const routerOrigin = `http://127.0.0.1:${upstream.address().port}`;
      await page.setViewportSize({ width: 320, height: 640 });
      await page
        .getByRole("button", { name: "Set up Router observer" })
        .press("Enter");
      await page
        .getByLabel("Router origin", { exact: true })
        .fill(routerOrigin);
      const observerKey = page.getByLabel("Observer key", { exact: true });
      await observerKey.fill(key);
      expect(await observerKey.getAttribute("type")).toBe("password");
      await assertReflow();
      const [, savedSettings] = await Promise.all([
        page
          .getByRole("button", { name: "Save observer settings" })
          .press("Enter"),
        page.waitForResponse((response) =>
          response.url().endsWith("/api/router/settings"),
        ),
      ]);
      expect(savedSettings.status()).toBe(204);
      await page.getByText(/Observer settings saved in this Console/).waitFor();
      expect(
        JSON.parse(readFileSync(join(state, "router.json"), "utf8")),
      ).toEqual({ origin: routerOrigin, credential: key });
      expect(calls).toBe(0);
      await page
        .getByRole("button", { name: "Refresh Router", exact: true })
        .press("Enter");
      await page
        .getByText("Last Router refresh succeeded.", { exact: false })
        .waitFor();
      expect(upstreamRequests).toEqual(["GET /observer/v1/snapshot"]);
      expect(
        await page
          .getByRole("link", { name: /Open Router administration/ })
          .count(),
      ).toBe(0);
      await page
        .getByRole("button", { name: "Edit observer settings" })
        .press("Enter");
      expect(await observerKey.inputValue()).toBe("");
      expect(await page.content()).not.toContain(key);
      const setSettingsVisibility = (value) =>
        page.evaluate((visibility) => {
          Object.defineProperty(document, "visibilityState", {
            configurable: true,
            value: visibility,
          });
          document.dispatchEvent(new Event("visibilitychange"));
        }, value);
      const settingsRoute = "**/api/router/settings";
      const statusRoute = "**/api/router";
      for (const interruption of ["hidden", "read-failure", "logout"]) {
        const replacementKey = `synthetic-browser-replacement-${interruption}`;
        const committedSettings = Promise.withResolvers();
        const releaseSettings = Promise.withResolvers();
        await page.route(settingsRoute, async (route) => {
          try {
            const response = await route.fetch({ timeout: 5000 });
            committedSettings.resolve(response.status());
            await releaseSettings.promise;
            await route.abort().catch(() => {});
          } catch (error) {
            committedSettings.reject(error);
          }
        });
        try {
          await observerKey.fill(replacementKey);
          await page
            .getByRole("button", { name: "Save observer settings" })
            .press("Enter");
          expect(await committedSettings.promise).toBe(204);
          expect(
            JSON.parse(readFileSync(join(state, "router.json"), "utf8")),
          ).toEqual({ origin: routerOrigin, credential: replacementKey });
          if (interruption === "hidden") await setSettingsVisibility("hidden");
          else if (interruption === "read-failure") {
            await page.route(statusRoute, (route) => route.abort("failed"));
            await page.clock.runFor(10000);
            await page
              .getByText(/Console could not retrieve Router status/)
              .waitFor();
            expect(await page.evaluate(() => document.visibilityState)).toBe(
              "visible",
            );
          } else {
            await page.getByRole("button", { name: "Log out" }).click();
            await page.getByRole("heading", { name: "Sign in" }).waitFor();
            expect(
              await page
                .getByRole("status", { name: "Router settings save status" })
                .count(),
            ).toBe(0);
          }
          await observerKey.waitFor({ state: "detached" });
          releaseSettings.resolve();
          if (interruption === "hidden") await setSettingsVisibility("visible");
          else if (interruption === "read-failure") {
            await page.unroute(statusRoute);
            await page
              .getByRole("button", { name: "Retry Router status" })
              .press("Enter");
          } else {
            const readAfterLogin = Promise.withResolvers();
            await page.route(statusRoute, async (route) => {
              try {
                const response = await route.fetch({ timeout: 5000 });
                readAfterLogin.resolve(response.status());
                await route.fulfill({ response });
              } catch (error) {
                readAfterLogin.reject(error);
              }
            });
            await page
              .getByLabel("Owner password", { exact: true })
              .fill("synthetic-owner-password");
            await page.getByRole("button", { name: "Sign in" }).click();
            expect(await readAfterLogin.promise).toBe(200);
          }
          await page
            .getByRole("status", { name: "Router settings save status" })
            .filter({ hasText: /Console could not confirm the save/ })
            .waitFor();
          const editObserver = page.getByRole("button", {
            name: "Edit observer settings",
          });
          expect(await editObserver.isDisabled()).toBe(true);
          expect(await observerKey.count()).toBe(0);
          expect(await page.content()).not.toContain(replacementKey);
          expect(calls).toBe(1); // Reconciliation does not verify with Router.
          await page
            .getByRole("button", { name: "Dismiss save warning" })
            .press("Enter");
          await editObserver.press("Enter");
          expect(await observerKey.inputValue()).toBe("");
        } finally {
          releaseSettings.resolve();
          await page.unroute(settingsRoute);
          await page.unroute(statusRoute);
        }
      }
      await page
        .getByRole("button", { name: "Close observer settings" })
        .press("Enter");
      await page.setViewportSize({ width: 1280, height: 720 });
      calls = 0;
      upstreamRequests.length = 0;
      writeFileSync(
        join(state, "router.json"),
        JSON.stringify({
          origin: routerOrigin,
          credential: key,
          adminProfile: "local-admin-v1",
        }),
        { mode: 0o600 },
      );
      await page.reload();
      await page
        .getByText(
          "Configured, but not yet observed. Refresh to request a snapshot.",
        )
        .waitFor();
      expect(calls).toBe(0);
      expect(
        await page
          .getByRole("link", { name: /Open Router administration/ })
          .count(),
      ).toBe(0);
      await page.evaluate(() => {
        const actualFetch = window.fetch;
        window.fetch = async (input, options) => {
          const response = await actualFetch(input, options);
          if (input === "/api/router/refresh") {
            await response.json();
            window.fetch = actualFetch;
            throw new Error("Synthetic lost first refresh reply");
          }
          return response;
        };
      });
      const refreshButton = page.getByRole("button", {
        name: "Refresh Router",
      });
      const tabStopCount = await page
        .locator(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        )
        .count();
      let refreshFocused = false;
      for (let tab = 0; tab < tabStopCount; tab++) {
        await page.keyboard.press("Tab");
        refreshFocused = await refreshButton.evaluate(
          (element) => element === document.activeElement,
        );
        if (refreshFocused) break;
      }
      expect(refreshFocused).toBe(true);
      await page.keyboard.press("Enter");
      const routerObservation = page.getByText("Inspect Router observations");
      const routerStatus = page
        .getByRole("region", { name: "Router observer" })
        .getByRole("status", { name: "Router observation status" });
      await routerStatus
        .filter({
          hasText:
            "Earlier Router progress is unavailable; this snapshot does not reconstruct history.",
        })
        .waitFor();
      expect(await routerStatus.textContent()).not.toContain("History gap:");
      await routerObservation.waitFor();
      expect(upstreamRequests).toEqual(["GET /observer/v1/snapshot"]);
      await page
        .getByText(
          "Resources reported stale at the last observation: 1 in the displayed sample.",
        )
        .waitFor();
      expect(
        await page.getByText("m".repeat(64), { exact: false }).isVisible(),
      ).toBe(true);
      await page.getByText("Resources (1)").waitFor();
      await page.getByText(/Last successful Console refresh:/).waitFor();
      await page
        .getByText(/Observed state is not a live admission guarantee/)
        .waitFor();
      const observedView = await page.evaluate(() =>
        fetch("/api/router").then((response) => response.json()),
      );
      const dashboard = await page.context().newPage();
      try {
        let dashboardView = observedView;
        await dashboard.route("**/api/router", (route) =>
          route.fulfill({ json: dashboardView }),
        );
        for (const width of [1280, 390]) {
          await dashboard.setViewportSize({ width, height: 844 });
          for (const scenario of ["normal", "empty", "stale", "error"]) {
            dashboardView =
              scenario === "empty"
                ? {
                    ...observedView,
                    facts: {
                      ...observedView.facts,
                      resource_count: 0,
                      resources: [],
                    },
                  }
                : scenario === "stale"
                  ? {
                      ...observedView,
                      status: "disconnected",
                      last_known: true,
                    }
                  : scenario === "error"
                    ? { ...observedView, status: "denied", facts: null }
                    : observedView;
            await dashboard.goto(origin);
            const panel = dashboard.getByRole("region", {
              name: "Router observer",
            });
            if (scenario === "empty")
              await panel
                .locator(".router-overview")
                .getByText("No resources in this observation.")
                .waitFor();
            else if (scenario === "error")
              await panel.getByText(/Observer access was denied/).waitFor();
            else {
              await panel.getByText("m".repeat(64), { exact: false }).waitFor();
              if (scenario === "stale")
                await panel.getByText(/Last-known data follows/).waitFor();
            }
            expect(
              await dashboard.evaluate(
                () => document.documentElement.scrollWidth <= window.innerWidth,
              ),
            ).toBe(true);
          }
        }
      } finally {
        await dashboard.close();
      }
      await routerObservation.press("Enter");
      await page.getByText("m".repeat(64), { exact: false }).waitFor();
      expect
        .soft(await page.getByText(/Last-known data follows/).count())
        .toBe(0);
      if (await page.getByText(/Last-known data follows/).count())
        await page.getByRole("button", { name: "Refresh Router" }).click();
      await page
        .getByText(
          "Last Router refresh succeeded. Connectivity and freshness are not continuously monitored; observations are not admission guarantees.",
        )
        .waitFor();
      await page.getByText("m".repeat(64), { exact: false }).waitFor();
      upstreamMode = "gap";
      await page.getByRole("button", { name: "Refresh Router" }).press("Enter");
      await routerStatus
        .filter({
          hasText: "History gap: history_gap. Snapshot resynchronized.",
        })
        .waitFor();
      upstreamMode = "connected";
      await page.setViewportSize({ width: 390, height: 844 });
      const routerLink = page.getByRole("link", {
        name: /Open Router administration/,
      });
      expect(await routerLink.getAttribute("href")).toBe(
        `${routerOrigin}/admin`,
      );
      expect(adminRequests).toEqual([]);
      await routerLink.focus();
      let finishRouterRead;
      let routerReadStarted;
      const routerRead = new Promise((resolve) => {
        routerReadStarted = resolve;
      });
      const holdRouterRead = new Promise((resolve) => {
        finishRouterRead = resolve;
      });
      await page.route("**/api/router", async (route) => {
        routerReadStarted();
        await holdRouterRead;
        await route.continue();
      });
      await page.clock.fastForward(10000);
      await routerRead;
      await routerLink.waitFor({ state: "detached" });
      finishRouterRead();
      await routerLink.waitFor();
      await page.waitForFunction(() =>
        document.activeElement?.textContent?.includes(
          "Open Router administration",
        ),
      );
      await page.unroute("**/api/router");
      // Use the browser's native navigation; neither Console nor observer
      // credentials may appear on the actual synthetic Router request.
      allowAdminNavigation = true;
      const faviconTimeout = setTimeout(
        () =>
          faviconReceived.reject(
            new Error("Timed out waiting for the synthetic Router favicon"),
          ),
        5000,
      );
      void faviconReceived.promise.catch(() => {});
      let routerTab;
      try {
        [routerTab] = await Promise.all([
          context.waitForEvent("page"),
          page.keyboard.press("Enter"),
        ]);
        await routerTab
          .getByRole("heading", { name: "Synthetic Router sign-in required" })
          .waitFor();
        expect(
          await routerTab.evaluate(() => [window.opener, document.referrer]),
        ).toEqual([null, ""]);
        await faviconReceived.promise;
      } finally {
        clearTimeout(faviconTimeout);
        allowAdminNavigation = false;
        if (routerTab && !routerTab.isClosed()) await routerTab.close();
      }
      expect([...adminNavigationRequests].sort()).toEqual(
        ["GET /admin", "GET /admin/login", "GET /favicon.ico"].sort(),
      );
      expect(adminRequests).toEqual([
        {
          method: "GET",
          cookie: undefined,
          authorization: undefined,
          referer: undefined,
        },
      ]);
      await routerLink.focus();
      let releaseWithdrawal;
      const heldWithdrawal = new Promise((resolve) => {
        releaseWithdrawal = resolve;
      });
      await page.route("**/api/router", async (route) => {
        await heldWithdrawal;
        await route.fulfill({
          json: { status: "denied", facts: null, origin: routerOrigin },
        });
      });
      await page.clock.fastForward(10000);
      await routerLink.waitFor({ state: "detached" });
      const refreshAfterWithdrawal = page.getByRole("button", {
        name: "Refresh Router",
      });
      await refreshAfterWithdrawal.focus();
      releaseWithdrawal();
      await page.getByText(/Observer access was denied/).waitFor();
      expect(
        await refreshAfterWithdrawal.evaluate(
          (button) => document.activeElement === button,
        ),
      ).toBe(true);
      await page.unroute("**/api/router");
      await page.clock.fastForward(10000);
      await routerLink.waitFor();
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(await page.evaluate(() => window.injected)).toBeUndefined();
      expect(
        await page.evaluate(() =>
          fetch("/api/router").then((response) => response.text()),
        ),
      ).not.toContain(key);
      expect(
        await page.evaluate(() =>
          JSON.stringify({
            local: localStorage,
            session: sessionStorage,
            urls: performance
              .getEntriesByType("resource")
              .map((entry) => entry.name),
          }),
        ),
      ).not.toContain(key);
      // A second Console client invalidates the prior observation while the
      // refresh caller is still waiting on its final authenticated read.
      await page.evaluate(() => {
        const original = window.fetch;
        let refreshed = false;
        window.fetch = async (...args) => {
          if (args[0] === "/api/router/refresh") {
            const response = await original(...args);
            refreshed = true;
            return response;
          }
          if (refreshed && args[0] === "/api/router") {
            await new Promise((resolve) => {
              window.releaseRouterPublication = () => {
                window.fetch = original;
                resolve();
              };
            });
          }
          return original(...args);
        };
      });
      await page.getByRole("button", { name: "Refresh Router" }).click();
      await page.waitForFunction(() =>
        Boolean(window.releaseRouterPublication),
      );
      upstreamMode = "denied";
      const otherClient = await page
        .context()
        .request.post(`${origin}/api/router/refresh`, {
          headers: { origin },
          data: {},
        });
      expect((await otherClient.json()).status).toBe("denied");
      await page.evaluate(() => window.releaseRouterPublication());
      await page
        .getByRole("button", { name: "Refresh Router", exact: true })
        .waitFor();
      expect
        .soft(await page.getByText(/Observer access was denied/).count())
        .toBe(1);
      expect(await routerLink.count()).toBe(0);
      expect
        .soft(await page.getByText("resource-a", { exact: false }).count())
        .toBe(0);

      upstreamMode = "connected";
      await page.getByRole("button", { name: "Refresh Router" }).click();
      await page.getByText("m".repeat(64), { exact: false }).waitFor();
      const beforeFailedRecovery = calls;
      await page.route("**/api/router/refresh", (route) =>
        route.abort("failed"),
      );
      await page.route("**/api/router", (route) => route.abort("failed"));
      await page.getByRole("button", { name: "Refresh Router" }).click();
      await page.getByRole("button", { name: "Retry Router status" }).waitFor();
      expect(await page.getByText("resource-a", { exact: false }).count()).toBe(
        0,
      );
      await page.unroute("**/api/router/refresh");
      await page.unroute("**/api/router");
      await page.clock.fastForward(10001);
      await page.getByText("m".repeat(64), { exact: false }).waitFor();
      expect
        .soft(await page.getByText(/Last-known data follows/).count())
        .toBe(1);
      expect(calls).toBe(beforeFailedRecovery);
      await page.getByRole("button", { name: "Refresh Router" }).click();
      await page.getByText(/Last Router refresh succeeded/).waitFor();
      // Hold an already sampled response across a newer authenticated view.
      // The synthetic delivery ignores HTTP abort so the browser's fence is tested.
      await page.evaluate(() => {
        const original = window.fetch;
        window.fetch = async (input, options) => {
          const response = await original(input, options);
          if (input !== "/api/router") return response;
          window.fetch = original;
          const previous = new Response(await response.text());
          return new Promise((resolve) => {
            window.deliverOldRouterView = () => resolve(previous);
          });
        };
      });
      await page.clock.fastForward(10001);
      await page.waitForFunction(() => Boolean(window.deliverOldRouterView));
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(await page.getByText("resource-a", { exact: false }).count()).toBe(
        0,
      );
      upstreamMode = "denied";
      expect(
        (
          await (
            await page.context().request.post(`${origin}/api/router/refresh`, {
              headers: { origin },
              data: {},
            })
          ).json()
        ).status,
      ).toBe("denied");
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "visible",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await page.getByText(/Observer access was denied/).waitFor();
      await page.evaluate(async () => {
        window.deliverOldRouterView();
        await Promise.resolve();
      });
      expect(await page.getByText(/Observer access was denied/).count()).toBe(
        1,
      );
      expect(await page.getByText("resource-a", { exact: false }).count()).toBe(
        0,
      );
      upstreamMode = "connected";
      await page.getByRole("button", { name: "Refresh Router" }).click();
      await page.getByText(/Last Router refresh succeeded/).waitFor();
      const reconciledCalls = calls;
      const refreshControl = page.getByRole("button", {
        name: "Refresh Router",
      });
      await page.evaluate(() => {
        const fetch = window.fetch;
        window.routerPassiveCheckHeld = false;
        window.fetch = (...args) =>
          args[0] === "/api/router"
            ? new Promise((resolve) => {
                window.routerPassiveCheckHeld = true;
                window.releaseRouterPassiveCheck = () => {
                  window.fetch = fetch;
                  resolve(fetch(...args));
                };
              })
            : fetch(...args);
      });
      await refreshControl.focus();
      await page.clock.fastForward(10000);
      await page.waitForFunction(() => window.routerPassiveCheckHeld);
      expect
        .soft(await page.evaluate(() => document.activeElement.textContent))
        .toBe("Refresh Router");
      expect(await page.getByText("resource-a", { exact: false }).count()).toBe(
        0,
      );
      await page.evaluate(() => window.releaseRouterPassiveCheck());
      await page.getByText("m".repeat(64), { exact: false }).waitFor();
      expect(await routerStatus.textContent()).toBe("");
      expect
        .soft(
          await refreshControl.evaluate(
            (node) => document.activeElement === node,
          ),
        )
        .toBe(true);
      for (const moveFocus of [false, true]) {
        const routerCheckStarted = Promise.withResolvers();
        const releaseRouterCheck = Promise.withResolvers();
        const failRouterCheck = async (route) => {
          routerCheckStarted.resolve();
          await releaseRouterCheck.promise;
          await route.abort("failed");
        };
        await page.route("**/api/router", failRouterCheck);
        await refreshControl.focus();
        try {
          await page.clock.fastForward(10000);
          await routerCheckStarted.promise;
          await routerObservation.focus();
          expect(await hasFocus(routerObservation)).toBe(true);
          if (moveFocus) await previousPages.focus();
        } finally {
          releaseRouterCheck.resolve();
        }
        await page
          .getByRole("button", { name: "Retry Router status" })
          .waitFor();
        expect(
          await hasFocus(
            moveFocus
              ? previousPages
              : page.getByRole("heading", { name: "Router observer" }),
          ),
        ).toBe(true);
        await page.unroute("**/api/router", failRouterCheck);
        if (!moveFocus) {
          await page.clock.fastForward(10000);
          await routerObservation.waitFor();
        }
      }
      expect(await page.getByText("resource-a", { exact: false }).count()).toBe(
        0,
      );
      const retryStarted = Promise.withResolvers();
      const releaseRetry = Promise.withResolvers();
      await page.route("**/api/router", async (route) => {
        retryStarted.resolve();
        await releaseRetry.promise;
        await route.abort("failed");
      });
      await page
        .getByRole("button", { name: "Retry Router status" })
        .press("Enter");
      try {
        await retryStarted.promise;
        expect(await routerStatus.textContent()).toBe(
          "Checking Router status again.",
        );
        expect(
          await hasFocus(
            page.getByRole("button", { name: "Checking Router status" }),
          ),
        ).toBe(true);
      } finally {
        releaseRetry.resolve();
      }
      await routerStatus
        .filter({
          hasText: "Router status unavailable. Check the Console connection.",
        })
        .waitFor();
      await page.unroute("**/api/router");
      const recovery = page.waitForResponse(`${origin}/api/router`, {
        timeout: 2500,
      });
      await page.clock.fastForward(10000);
      const recovered = await recovery;
      expect(recovered.status()).toBe(200);
      expect(await recovered.headerValue("set-cookie")).toBeNull();
      await page.getByText("m".repeat(64), { exact: false }).waitFor();
      expect(calls).toBe(reconciledCalls);
      await page.route("**/api/router", async (route) => {
        const response = await route.fetch();
        const view = await response.json();
        expect(view.status).toBe("connected");
        await route.fulfill({
          json: { ...view, observation: "synthetic-new-observation" },
        });
      });
      await page.clock.fastForward(10000);
      await routerStatus
        .filter({
          hasText:
            "Router observation available. The sample includes resources reported stale.",
        })
        .waitFor();
      await page.clock.fastForward(10000);
      await page.getByText("m".repeat(64), { exact: false }).waitFor();
      expect(await routerStatus.textContent()).toBe("");
      await page.unroute("**/api/router");
      await page.route("**/api/router/refresh", (route) =>
        route.fulfill({ status: 503 }),
      );
      for (const failCache of [false, true]) {
        if (failCache)
          await page.route("**/api/router", (route) => route.abort("failed"));
        await page
          .getByRole("button", { name: "Refresh Router" })
          .press("Enter");
        await routerStatus
          .filter({ hasText: /did not queue a refresh.*retry the refresh/ })
          .waitFor();
        if (failCache)
          expect(await routerStatus.textContent()).toContain(
            "Router status unavailable",
          );
      }
      await page.unroute("**/api/router");
      await page.clock.fastForward(10000);
      await page
        .getByText(/Console could not confirm a new Router observation/)
        .waitFor();
      const busyCacheStarted = Promise.withResolvers();
      const releaseBusyCache = Promise.withResolvers();
      await page.route("**/api/router", async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        busyCacheStarted.resolve();
        await releaseBusyCache.promise;
        await route.abort("failed");
      });
      await page.getByRole("button", { name: "Refresh Router" }).press("Enter");
      try {
        await busyCacheStarted.promise;
        await switchVisibility("hidden");
        await page
          .getByRole("button", { name: "Retry Router status" })
          .waitFor();
      } finally {
        releaseBusyCache.resolve();
      }
      await page.unroute("**/api/router");
      await switchVisibility("visible");
      await routerStatus
        .filter({ hasText: /did not queue a refresh.*retry the refresh/ })
        .waitFor();
      const quietCache = page.waitForResponse(`${origin}/api/router`);
      await page.clock.fastForward(10000);
      await quietCache;
      await page
        .getByText(/Console could not confirm a new Router observation/)
        .waitFor();
      expect(await routerStatus.textContent()).toBe("");
      await page.evaluate(() =>
        Reflect.deleteProperty(document, "visibilityState"),
      );
      await page.unroute("**/api/router/refresh");
      expect(calls).toBe(reconciledCalls);
      await page.route("**/api/router", (route) =>
        route.fulfill({ status: 401, json: { error: "expired" } }),
      );
      await page.clock.fastForward(10000);
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      expect(
        await hasFocus(page.getByRole("heading", { name: "Sign in" })),
      ).toBe(true);
      await page
        .getByRole("status")
        .getByText(/Your session expired or was revoked/)
        .waitFor();
      expect(await page.getByText("resource-a", { exact: false }).count()).toBe(
        0,
      );
      await page.unroute("**/api/router");
      await page
        .getByLabel("Owner password", { exact: true })
        .fill("synthetic-owner-password");
      await page.getByRole("button", { name: "Sign in" }).click();
      await routerObservation.press("Enter");
      await page.getByText("m".repeat(64), { exact: false }).waitFor();
      upstreamMode = "disconnected";
      await page.getByRole("button", { name: "Refresh Router" }).click();
      await page
        .getByText("Last-known data follows; it may be stale.")
        .waitFor();
      const beforeTimeouts = calls;
      const cachedDisconnect = page.waitForResponse(`${origin}/api/router`);
      await page.clock.fastForward(10000);
      expect((await (await cachedDisconnect).json()).status).toBe(
        "disconnected",
      );
      await page
        .getByText("Last-known data follows; it may be stale.")
        .waitFor();
      expect(calls).toBe(beforeTimeouts);
      await page.evaluate(() => {
        const original = window.fetch;
        window.routerTimeouts = 0;
        window.restoreRouterFetch = () => {
          window.fetch = original;
        };
        window.fetch = (input, options) => {
          if (input !== "/api/router/refresh") return original(input, options);
          window.routerTimeouts++;
          return new Promise((_, reject) => {
            options.signal.addEventListener(
              "abort",
              () => reject(options.signal.reason),
              { once: true },
            );
          });
        };
      });
      await page.getByRole("button", { name: "Refresh Router" }).click();
      await page.waitForFunction(() => window.routerTimeouts === 1);
      await page.clock.fastForward(10001);
      await page
        .getByText("Last-known data follows; it may be stale.")
        .waitFor({ timeout: 3000 });
      await page.getByText("m".repeat(64), { exact: false }).waitFor();
      expect(calls).toBe(beforeTimeouts);
      await page.getByRole("button", { name: "Refresh Router" }).click();
      await page.waitForFunction(() => window.routerTimeouts === 2);
      upstreamMode = "denied";
      const denied = await page.request.post(`${origin}/api/router/refresh`, {
        headers: { origin },
        data: {},
      });
      expect((await denied.json()).status).toBe("denied");
      const deniedCalls = calls;
      await page.clock.fastForward(10001);
      await page
        .getByText(
          "Observer access was denied or revoked. Cached facts were cleared.",
        )
        .waitFor();
      expect(await page.getByText("resource-a", { exact: false }).count()).toBe(
        0,
      );
      expect(calls).toBe(deniedCalls);
      await page.evaluate(() => window.restoreRouterFetch());
      upstreamMode = "connected";
      await page.getByRole("button", { name: "Refresh Router" }).click();
      await page.getByText("m".repeat(64), { exact: false }).waitFor();
      // The real POST reaches Console, but the browser stops waiting before
      // the synthetic producer replies. The recovery GET still has old facts.
      for (const finalStatus of ["connected", "denied"]) {
        const heldRouterRefresh = holdRouterRefresh();
        upstreamMode = "hold";
        await page.evaluate(() => {
          const original = window.fetch;
          window.routerRefreshWaiting = false;
          window.restoreRouterFetch = () => {
            window.fetch = original;
          };
          window.fetch = (input, options) => {
            if (input !== "/api/router/refresh")
              return original(input, options);
            window.routerRefreshWaiting = true;
            return new Promise((_, reject) =>
              options.signal.addEventListener(
                "abort",
                () => reject(options.signal.reason),
                { once: true },
              ),
            );
          };
        });
        await page.getByRole("button", { name: "Refresh Router" }).click();
        await page.waitForFunction(() => window.routerRefreshWaiting, {
          timeout: 3000,
        });
        const refreshResponse = page.request.post(
          `${origin}/api/router/refresh`,
          {
            headers: { origin },
            data: {},
            timeout: 5000,
          },
        );
        const heldResponse = await Promise.race([
          heldRouterRefresh,
          refreshResponse.then(() => {
            throw new Error("Refresh was not held by the fixture");
          }),
        ]);
        const delayedCalls = calls;
        try {
          await page.clock.fastForward(10001);
          // Re-establish a cached nonempty view before delivering delayed denial.
          await page
            .getByText("Last-known data follows; it may be stale.")
            .waitFor({ timeout: 3000 });
          await page
            .getByText("m".repeat(64), { exact: false })
            .waitFor({ timeout: 3000 });
        } finally {
          if (finalStatus === "denied") heldResponse.writeHead(401).end();
          else
            heldResponse
              .writeHead(200, { "content-type": "application/json" })
              .end(
                JSON.stringify({
                  schema_version: 1,
                  cursor: position,
                  events: [],
                  resync: null,
                  resync_reason: null,
                  provenance_current: true,
                }),
              );
        }
        expect((await (await refreshResponse).json()).status).toBe(finalStatus);
        await page.clock.fastForward(10001);
        if (finalStatus === "connected") {
          await page
            .getByText(/Last Router refresh succeeded/)
            .waitFor({ timeout: 3000 });
          await page
            .getByText("m".repeat(64), { exact: false })
            .waitFor({ timeout: 3000 });
        } else {
          await page
            .getByText(
              "Observer access was denied or revoked. Cached facts were cleared.",
            )
            .waitFor({ timeout: 3000 });
          expect(
            await page.getByText("resource-a", { exact: false }).count(),
          ).toBe(0);
        }
        expect(calls).toBe(delayedCalls);
        await page.evaluate(() => window.restoreRouterFetch());
      }
      upstreamMode = "connected";
      await page.getByRole("button", { name: "Refresh Router" }).click();
      await page.getByText("m".repeat(64), { exact: false }).waitFor();
      const beforeInvalid = calls;
      const configPath = join(state, "router.json");
      const validConfig = readFileSync(configPath);
      writeFileSync(configPath, "invalid");
      await page.clock.fastForward(10001);
      await page
        .getByText(
          "The local Router configuration is invalid or has unsafe permissions.",
        )
        .waitFor();
      expect(await page.getByText("resource-a", { exact: false }).count()).toBe(
        0,
      );
      expect(calls).toBe(beforeInvalid);
      writeFileSync(configPath, validConfig);
      const retryConfig = page.getByRole("button", {
        name: "Retry Router status",
      });
      await retryConfig.click();
      await page
        .getByText(
          "Configured, but not yet observed. Refresh to request a snapshot.",
        )
        .waitFor();
      expect(calls).toBe(beforeInvalid);
      upstreamMode = "unsupported";
      await page.getByRole("button", { name: "Refresh Router" }).click();
      await page
        .getByText(
          "The observer response or contract version is unsupported. Cached facts were cleared.",
        )
        .waitFor();
      upstreamMode = "hostile";
      const hostileResponse = page.waitForResponse((response) =>
        response.url().endsWith("/api/router/refresh"),
      );
      await page.getByRole("button", { name: "Refresh Router" }).click();
      expect((await hostileResponse).status()).toBe(200);
      expect(await page.evaluate(() => window.injected)).toBeUndefined();
      expect(
        await page
          .getByText('<img src=x onerror="window.injected=1">', {
            exact: false,
          })
          .count(),
      ).toBe(0);
      await stopServer();
      await startServer();
      await page.reload();
      await page.getByRole("heading", { name: "Your console" }).waitFor();
      await page.route("**/api/kernel/owner", (route) =>
        route.fulfill({
          json: {
            status: "connected",
            actions: [],
            scope: "synthetic",
            digest: "a".repeat(64),
            text: "synthetic-private-proposal",
          },
        }),
      );
      const other = await page.context().newPage();
      await other.addInitScript(() => {
        window.peerInvalidations = 0;
        window.BroadcastChannel = class extends BroadcastChannel {
          set onmessage(handler) {
            super.onmessage = (event) => {
              handler(event);
              if (event.data === null) window.peerInvalidations++;
            };
          }
        };
      });
      await other.goto(origin);
      await other.getByRole("heading", { name: "Your console" }).waitFor();
      await page.bringToFront();
      await page.reload();
      await page.getByText("synthetic-private-proposal").waitFor();
      await page.getByRole("button", { name: "Log out" }).focus();
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "hidden",
        });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await other.evaluate(() => {
        Object.defineProperty(document, "visibilityState", {
          configurable: true,
          value: "visible",
        });
      });
      const logoutConfirmed = Promise.withResolvers();
      const releaseLogout = Promise.withResolvers();
      await other.route("**/api/logout", async (route) => {
        try {
          const response = await route.fetch();
          logoutConfirmed.resolve(response.ok());
          await releaseLogout.promise;
          await route.fulfill({ response });
        } catch (error) {
          logoutConfirmed.reject(error);
        }
      });
      await other
        .getByRole("button", { name: "Log out" })
        .evaluate((button) => {
          button.focus();
          button.click();
        });
      try {
        expect(await logoutConfirmed.promise).toBe(true);
        const denial = other.waitForResponse(
          (response) =>
            response.url() === `${origin}/api/router` &&
            response.status() === 401,
        );
        await other.evaluate(() =>
          document.dispatchEvent(new Event("visibilitychange")),
        );
        await denial;
        await other.getByRole("heading", { name: "Sign in" }).waitFor();
      } finally {
        releaseLogout.resolve();
      }
      await other
        .getByRole("status")
        .getByText("You are signed out.")
        .waitFor();
      expect(
        await hasFocus(other.getByRole("heading", { name: "Sign in" })),
      ).toBe(true);
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      const peerMessages = await other.evaluate(() => window.peerInvalidations);
      await page.evaluate(() => {
        const peer = new BroadcastChannel("creatidy-console-session-v1");
        peer.postMessage(null);
        peer.close();
      });
      await other.waitForFunction(
        (previous) => window.peerInvalidations > previous,
        peerMessages,
      );
      expect(await other.getByRole("status").textContent()).toBe(
        "You are signed out.",
      );
      expect(await page.locator("pre").count()).toBe(0);
      const signInHeading = page.getByRole("heading", { name: "Sign in" });
      expect(await hasFocus(signInHeading)).toBe(false);
      await switchVisibility("visible");
      expect(await hasFocus(signInHeading)).toBe(true);
      expect(await page.getByRole("status").textContent()).toBe(
        "Your session expired or was revoked. Sign in again.",
      );
      await other.close();
      await page.unroute("**/api/kernel/owner");
      await page.reload();
      await page.getByRole("heading", { name: "Sign in" }).waitFor();
      expect(
        await page.evaluate(() =>
          fetch("/api/application").then((response) => response.status),
        ),
      ).toBe(401);
      expect(unexpectedAdminNavigationRequests).toEqual([]);
      expect(
        upstreamRequests.every((request) =>
          [
            "GET /observer/v1/snapshot",
            "POST /observer/v1/replay",
            "GET /admin",
            "GET /admin/login",
            "GET /favicon.ico",
          ].includes(request),
        ),
      ).toBe(true);
    } finally {
      await browser?.close();
      await stopServer();
      if (upstream?.listening)
        await new Promise((resolve) => upstream.close(resolve));
      rmSync(directory, { recursive: true, force: true });
    }
  },
  180000,
);
