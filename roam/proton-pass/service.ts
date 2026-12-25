// The server's Proton Pass runtime: one bridge per tool call and one SSH
// connection per Roam session, with the owner's dialog state kept in public
// form only. The worker never sees a secret or a raw CLI result.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { invalid, type Ctx, type PiRoamPrincipal, type SessionId } from "@earendil-works/pi-roam/v1";
import type { Dialog as BridgeDialog } from "../../pi/proton-pass/dialogs.ts";
import { hostBook } from "../../pi/proton-pass/hosts.ts";
import type { Login } from "../../pi/proton-pass/logins.ts";
import type { UseLogin } from "../../pi/proton-pass/use-login.ts";
import { workflow, type Status, type WorkflowUi } from "../../pi/proton-pass/workflow.ts";
import type { Dialog as UiDialog, DialogResponse, PerformRequest, PerformResult } from "./contract.ts";
import { bridgePrompt, encodeBridge, safeText, validateResponse, type PromptBase } from "./prompts.ts";
import { sessionBridge, type SessionBridge } from "./session-bridge.ts";

export type ServiceDeps = {
  readonly dataDir: string;
  readonly home: string;
  /** The bridge script's path on This device, when found. */
  readonly helper: () => string | undefined;
  /** The Node executable that runs the bridge script, when found. */
  readonly node: () => string | undefined;
  /** Publishes (or clears) the session's public pending dialog for the owner's page. */
  readonly setPending: (session: SessionId, dialog: UiDialog | null) => Promise<void>;
};

type Pending = {
  readonly id: string;
  readonly dialog: UiDialog;
  readonly bridge: BridgeDialog | undefined;
  readonly finish: (response: DialogResponse | null) => void;
};

type Runtime = {
  readonly bridge: SessionBridge;
  readonly lifetime: AbortController;
  readonly runner: ReturnType<typeof workflow<Ctx<PiRoamPrincipal>>>;
  readonly respond: (response: DialogResponse) => null;
  readonly shutdown: () => Promise<void>;
  readonly closed: () => boolean;
};

export function createService(deps: ServiceDeps) {
  const sessions = new Map<SessionId, Runtime>();
  let disposed = false;

  function createRuntime(session: SessionId, node: string, helper: string): Runtime {
    let pending: Pending | undefined;
    let closed = false;
    let docQueue: Promise<void> = Promise.resolve();
    const lifetime = new AbortController();

    const publish = (dialog: UiDialog | null) => {
      docQueue = docQueue
        .then(() => deps.setPending(session, dialog))
        .catch(() => {});
    };

    const openDialog = (base: PromptBase, bridge?: BridgeDialog) => {
      if (closed || lifetime.signal.aborted || pending) return undefined;
      const id = randomBytes(12).toString("hex");
      const dialog = { ...base, id } as UiDialog;
      let resolve!: (response: DialogResponse | null) => void;
      const promise = new Promise<DialogResponse | null>(done => {
        resolve = done;
      });
      const entry: Pending = {
        id,
        dialog,
        bridge,
        finish(response) {
          if (pending !== entry) return;
          pending = undefined;
          publish(null);
          resolve(response);
        },
      };
      pending = entry;
      publish(dialog);
      return { entry, promise };
    };

    const ask = async (
      base: PromptBase, bridge: BridgeDialog | undefined, signal?: AbortSignal, timeoutMs?: number,
    ): Promise<DialogResponse | null> => {
      if (closed || lifetime.signal.aborted || signal?.aborted) return null;
      const opened = openDialog(base, bridge);
      if (!opened) return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cancel = () => opened.entry.finish(null);
      signal?.addEventListener("abort", cancel, { once: true });
      if (timeoutMs !== undefined) timer = setTimeout(cancel, timeoutMs);
      try {
        return await opened.promise;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
      }
    };

    const bridge = sessionBridge({
      node,
      helper,
      configPath: join(deps.dataDir, "proton-pass.json"),
      home: deps.home,
      show: async (dialog, signal) => {
        const response = await ask(bridgePrompt(dialog), dialog, signal);
        if (!response || response.cancelled) return undefined;
        return encodeBridge(dialog, response);
      },
    });

    const ui: WorkflowUi = {
      async pick(title, items, signal) {
        const response = await ask({
          kind: "choose", title: safeText(title), options: items.map(safeText),
        }, undefined, signal, 90000);
        if (!response || response.cancelled || response.choice === undefined) return undefined;
        return items[response.choice];
      },
      async input(title, placeholder, signal) {
        const response = await ask({
          kind: "input", title: safeText(title), placeholder: safeText(placeholder ?? ""),
        }, undefined, signal);
        if (!response || response.cancelled) return undefined;
        return response.text ?? "";
      },
      notify() {
        // A host-book write failure after connecting has no secret to report;
        // the connection itself is already reflected in the tool's status.
      },
    };

    const hosts = hostBook(deps.dataDir);
    const runner = workflow<Ctx<PiRoamPrincipal>>(
      bridge.call,
      () => !!bridge.connection(),
      hosts,
      () => ui,
    );

    let closing: Promise<void> | undefined;
    const shutdown = () => {
      if (closing) return closing;
      closing = (async () => {
        closed = true;
        runner.close();
        pending?.finish(null);
        publish(null);
        lifetime.abort();
        try {
          await bridge.call({ action: "shutdown" });
        } catch {
          /* the child is gone or could not be reached */
        }
      })();
      return closing;
    };

    return {
      bridge,
      lifetime,
      runner,
      closed: () => closed,
      respond(response) {
        if (!pending) throw invalid("args", "proton-pass: no dialog is open");
        if (pending.id !== response.id) throw invalid("args", "proton-pass: no such dialog");
        try {
          validateResponse(pending.dialog, response);
        } catch {
          throw invalid("args", "proton-pass: invalid dialog response");
        }
        pending.finish(response);
        return null;
      },
      shutdown,
    };
  }

  function runtimeFor(session: SessionId, node: string, helper: string): Runtime {
    const existing = sessions.get(session);
    if (existing && !existing.closed()) return existing;
    const runtime = createRuntime(session, node, helper);
    sessions.set(session, runtime);
    return runtime;
  }

  async function perform(session: SessionId, request: PerformRequest, context: Ctx<PiRoamPrincipal>): Promise<PerformResult> {
    if (disposed) return { code: "failed", connected: false };
    const node = deps.node();
    if (!node) return { code: "node", connected: false };
    const helper = deps.helper();
    if (!helper) return { code: "failed", connected: false };
    const runtime = runtimeFor(session, node, helper);
    const caller = context.abortSignal;
    const signal = caller ? AbortSignal.any([caller, runtime.lifetime.signal]) : runtime.lifetime.signal;
    let code: Status;
    try {
      code = await runtime.runner.perform(
        request.action,
        context,
        signal,
        request.destination,
        request.login as Login | undefined,
        request.use as UseLogin | undefined,
      );
    } catch {
      code = "failed";
    }
    const connection = runtime.bridge.connection();
    const profile = code === "connected" ? connection?.profile : undefined;
    return profile ? { code, connected: true, profile } : { code, connected: !!connection };
  }

  async function respond(session: SessionId, response: DialogResponse): Promise<null> {
    const runtime = sessions.get(session);
    if (!runtime || runtime.closed()) throw invalid("args", "proton-pass: no dialog is open");
    return runtime.respond(response);
  }

  async function shutdown(session: SessionId): Promise<null> {
    const runtime = sessions.get(session);
    if (!runtime) return null;
    sessions.delete(session);
    await runtime.shutdown();
    return null;
  }

  async function dispose(): Promise<void> {
    disposed = true;
    const all = [...sessions.values()];
    sessions.clear();
    await Promise.allSettled(all.map(runtime => runtime.shutdown()));
  }

  return { perform, respond, shutdown, dispose };
}

export type Service = ReturnType<typeof createService>;

