// The server-side twin of Pi TUI's sessionBridge: one dedicated Node bridge
// process per call (and one kept open while an SSH master is connected).
// Only fixed messages and the active profile path cross this boundary.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { Duplex } from "node:stream";
import { serveDialogs, type Dialog as BridgeDialog } from "../../pi/proton-pass/dialogs.ts";
import { messages, type Reply, type Request } from "../../pi/proton-pass/workflow.ts";
import type { UseLogin } from "../../pi/proton-pass/use-login.ts";

export type ShowBridgeDialog = (request: BridgeDialog, signal: AbortSignal) => Promise<Buffer | undefined>;

type Pending = { finish: (code: Reply["code"]) => void };

export type Connection = {
  readonly profile: string;
  readonly signal: AbortSignal;
  use: (job: UseLogin, signal?: AbortSignal) => Promise<Reply>;
  close: () => Promise<void>;
};

export function sessionBridge(options: {
  readonly node: string;
  readonly helper: string;
  readonly configPath: string;
  readonly home: string;
  readonly show: ShowBridgeDialog;
}) {
  const { node, helper, configPath, home, show } = options;
  const session = randomBytes(16).toString("hex");
  let current: Connection | undefined;
  let used = false;

  function launch(request: Request, signal?: AbortSignal): Promise<Reply> {
    return new Promise(resolve => {
      if (signal?.aborted) return resolve({ code: "cancelled" });
      const env: NodeJS.ProcessEnv = { HOME: home, PATH: "/usr/bin", LANG: "C.UTF-8" };
      for (const key of ["WAYLAND_DISPLAY", "DISPLAY", "XAUTHORITY", "DBUS_SESSION_BUS_ADDRESS"]) {
        if (process.env[key]) env[key] = process.env[key];
      }
      // Fixed launcher only; no shell interpolation of user input.
      const child = spawn(
        "/bin/sh",
        ["-c", 'ulimit -c 0 && exec "$@"', "proton-pass", node, helper, configPath],
        { env, cwd: home, detached: true, stdio: ["pipe", "pipe", "ignore", "pipe"] },
      );
      const { stdin, stdout } = child;
      if (!stdin || !stdout || !child.stdio[3]) {
        child.kill();
        return resolve({ code: "dialog" });
      }
      let pending: Pending | undefined;
      const dialogs = new AbortController();
      serveDialogs(child.stdio[3] as Duplex, (dialog, active) => show(dialog, active), dialogs.signal);
      child.once("exit", () => dialogs.abort());
      let output = "";
      let cancelled = false;
      let connection: Connection | undefined;
      const stop = () => {
        cancelled = true;
        dialogs.abort();
        if (child.pid) {
          try {
            process.kill(-child.pid, "SIGTERM");
          } catch {
            /* already stopped */
          }
        }
      };
      const timer = setTimeout(stop, 420000);
      signal?.addEventListener("abort", stop, { once: true });
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
      };
      const closed = new Promise<void>(done => child.once("close", () => done()));
      stdout.setEncoding("utf8");
      stdout.on("data", chunk => {
        if (output.length + chunk.length > 65536) return stop();
        output += chunk;
        if (!output.endsWith("\n") || cancelled || (!connection && signal?.aborted)) return;
        try {
          const parsed = JSON.parse(output);
          if (!parsed || typeof parsed !== "object" || !Object.hasOwn(messages, parsed.code)) return stop();
          if (connection) {
            if (!pending || Object.keys(parsed).length !== 1) return stop();
            output = "";
            pending.finish(parsed.code);
            return;
          }
          if (parsed.code === "connected") {
            if (
              request.action !== "ssh" ||
              typeof parsed.profile !== "string" ||
              !/^\/[A-Za-z0-9_./-]+\/pi-ssh-[a-zA-Z0-9]+\/config$/.test(parsed.profile)
            )
              return stop();
            // Keep the pipe, not an SSH agent, alive across tool calls.
            const lifetime = new AbortController();
            child.once("close", () => lifetime.abort());
            output = "";
            connection = {
              profile: parsed.profile,
              signal: lifetime.signal,
              async use(job, cancel) {
                if (lifetime.signal.aborted || !stdin.writable) return { code: "noConnection" };
                if (cancel?.aborted || cancelled) return { code: "cancelled" };
                if (pending) return { code: "busy" };
                const frame = JSON.stringify(job) + "\n";
                if (Buffer.byteLength(frame) > 4096) return { code: "denied" };
                return new Promise<Reply>(done => {
                  const halt = () => {
                    lifetime.abort();
                    stop();
                  };
                  const timeout = setTimeout(halt, 180000);
                  cancel?.addEventListener("abort", halt, { once: true });
                  pending = {
                    finish(code) {
                      pending = undefined;
                      clearTimeout(timeout);
                      cancel?.removeEventListener("abort", halt);
                      done({ code });
                    },
                  };
                  stdin.write(frame, error => {
                    if (error) halt();
                  });
                });
              },
              close: async () => {
                lifetime.abort();
                dialogs.abort();
                stdin.end();
                await closed;
              },
            };
            current = connection;
          } else if (request.action === "ssh") stdin.end();
          cleanup();
          resolve(parsed);
        } catch {
          stop();
        }
      });
      stdin.on("error", () => {});
      child.on("error", () => resolve({ code: "failed" }));
      child.on("close", () => {
        cleanup();
        pending?.finish("loginUncertain");
        if (connection && current === connection) current = undefined;
        resolve({ code: cancelled || signal?.aborted ? "cancelled" : "failed" });
      });
      stdin.write(JSON.stringify({ ...request, session }) + "\n");
      if (request.action !== "ssh") stdin.end();
    });
  }

  async function call(request: Request, signal?: AbortSignal, _context?: unknown): Promise<Reply> {
    if (request.action === "use_login") {
      if (!current || !request.use) return { code: "noConnection" };
      return current.use(request.use, signal);
    }
    if (["disconnect", "logout", "shutdown", "viewer_logout", "forget_viewer"].includes(request.action)) {
      await current?.close();
      if (request.action === "disconnect" || (!used && request.action === "shutdown")) return { code: "disconnected" };
    }
    used = true;
    return launch(request, signal);
  }

  return {
    call,
    connection: () => (current?.signal.aborted ? undefined : current),
  };
}

export type SessionBridge = ReturnType<typeof sessionBridge>;
