// Proton Pass on the server: the host-lifetime service that owns the bridge
// processes and pending public dialogs, and the two contracts around it.
// Only a session's worker reaches Ops; only the Pi's owner reaches Dialogs.
import { existsSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { pluginFile } from "@earendil-works/chord/plugins";
import {
  allow, constant, defineFacet, deny, keyed, method, nul, obj, opt, type PiRoamPrincipal, type Context,
  SessionId, str, union, untilAborted,
} from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import {
  Dialog, DialogResponse, Dialogs, LoginData, Ops, PerformResult, UseData,
} from "./contract.ts";
import { protonPass } from "./plugin.ts";
import { createService } from "./service.ts";

const PendingDialogDoc = protonPass.document("pending-dialog", {
  schema: obj({ dialog: union([Dialog, nul()]) }),
  version: 1,
  keyed: true,
  initial: () => ({ dialog: null }),
});

const PerformArgs = obj({
  session: SessionId,
  action: str(),
  destination: opt(str()),
  login: opt(LoginData),
  use: opt(UseData),
});
const RespondArgs = obj({ session: SessionId, response: DialogResponse });
const ShutdownArgs = obj({ session: SessionId });

/** The server's single Proton Pass runtime for every session of this Pi. */
const Hub = protonPass.local("hub", {
  version: 1,
  params: {},
  members: {
    dialogs: keyed(obj({ dialog: union([Dialog, nul()]) })),
    perform: method(PerformArgs, PerformResult),
    respond: method(RespondArgs, nul()),
    shutdown: method(ShutdownArgs, nul()),
  },
});

/** Ops admits a session's own worker, filling `session` from the worker principal. */
function admitWorker(_params: object, principal: PiRoamPrincipal) {
  return constant(
    principal.kind === "worker"
      ? allow({ session: principal.session })
      : deny("proton-pass: a session's agents only"),
  );
}

function nodePath(): string | undefined {
  const exe = process.execPath;
  if (basename(exe) === "node") return exe;
  return ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"].find(path => existsSync(path));
}

function helperPath(runtime: ServerRuntime): string | undefined {
  const rows = runtime.plugins.rows().all;
  for (const row of rows) {
    if (row.manifest?.name !== protonPass.name) continue;
    const path = resolve(row.dir, "../../pi/proton-pass/bridge.ts");
    if (existsSync(path)) return path;
  }
  // The plugin folder is this facet's own; the shared bridge lives in the
  // owning Pi package two folders up in the repository checkout.
  const path = resolve(dirname(pluginFile("plugin.json")), "../../pi/proton-pass/bridge.ts");
  return existsSync(path) ? path : undefined;
}

export default defineFacet((host) => {
  host.serve(Hub, (_params, self) => {
    const runtime = self.registry(ServerRuntime);
    const dialogs = self.document(PendingDialogDoc);
    const live = Promise.withResolvers<Context>();
    const service = createService({
      dataDir: runtime.value.dataDir,
      home: runtime.value.home,
      helper: () => helperPath(runtime.value),
      node: nodePath,
      setPending: async (session, dialog) => {
        const context = await live.promise;
        await dialogs.change(session, draft => {
          draft.dialog = dialog;
        }, context);
      },
    });
    self.onLive(async (ctx) => {
      live.resolve(ctx);
      try {
        await untilAborted(ctx);
      } finally {
        await service.dispose();
      }
    });
    return {
      dialogs,
      perform: (args, ctx) => service.perform(args.session, args, ctx),
      respond: (args) => service.respond(args.session, args.response),
      shutdown: (args) => service.shutdown(args.session),
    };
  });

  host.serve(
    Ops,
    (_params, _principal, { session }, self) => {
      const hub = self.get(Hub, {});
      return {
        perform: (request, ctx) => hub.perform({ session, ...request }, ctx),
        shutdown: (_args, ctx) => hub.shutdown({ session }, ctx),
      };
    },
    { admit: admitWorker, untraced: true },
  );

  host.serve(
    Dialogs,
    ({ session }, _principal, _admitted, self) => {
      const hub = self.get(Hub, {});
      const pending = hub.dialogs.at(session);
      return {
        pending: self.derive([pending], ([row]) => row.dialog),
        respond: (response, ctx) => hub.respond({ session, response }, ctx),
      };
    },
    { admit: admitOwner, untraced: true },
  );
});
