import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { FooterOptions, PreviousDisplay } from "./options.ts";
import { defineFacet, type Context } from "@earendil-works/pi-roam/v1";
import { builtInKindOf } from "@earendil-works/pi-roam/v1/providers";
import {
  admitOwner,
  keyedThingId,
  ServerRuntime,
  Things,
} from "@earendil-works/pi-roam/v1/server";
import { AccountLimits, WorkerLimits, type Snapshot } from "./contract.ts";
import { goUsageURL } from "./endpoints.ts";
import { openCodeGoKeyFromModelsFile } from "./models-file.ts";
import { parseUsage } from "./usage.ts";

function modelsPath(home: string, dataDir: string): string {
  const name = basename(dataDir);
  const configHome =
    process.platform === "darwin"
      ? join(home, ".config")
      : process.env.XDG_CONFIG_HOME || join(home, ".config");
  const root =
    process.platform === "win32"
      ? (process.env.APPDATA ?? join(home, "AppData", "Roaming"))
      : configHome;
  return join(root, "pi", "server", name, "models.json");
}

// Keep quota information private even in shared sessions. No sign-in material crosses this RPC.
export default defineFacet((host, plugin) => {
  plugin.contribute(Preferences, [FooterOptions, PreviousDisplay]);
  // Coordinate redemptions across sessions, not access to an account's data.
  const pending = new Set<string>();
  const revisions = new Map<string, number>();
  const attempts = new Map<string, { id: string; attempt: string }>();
  host.serve(
    AccountLimits,
    ({ session }, _person, _access, self) => {
      const runtime = self.registry(ServerRuntime);
      /**
       * Roam's request-scoped authorization answers no-configuration
       * providers. A built-in OpenCode Go kept from models.json has a file
       * configuration even when its only setting is the API key. For that
       * exact official provider, read the literal key from Roam's own file
       * and call only its fixed usage endpoint; reject every custom route.
       */
      async function modelsFileGoUsage(
        provider: string,
        ctx: Context,
      ): Promise<Snapshot | undefined> {
        const path = modelsPath(runtime.value.home, runtime.value.dataDir);
        const pi = await runtime.value.host.root(
          async (root) =>
            (await root.get(Things, {})).pi({}, root),
          ctx,
        );
        const official = keyedThingId(pi, {
          kind: "keyed",
          thingKind: builtInKindOf("opencode-go")!.name,
          key: "opencode-go",
        });
        if (provider !== official) return;
        let text: string;
        try {
          text = await readFile(path, "utf8");
        } catch {
          return;
        }
        const key = openCodeGoKeyFromModelsFile(text);
        if (!key) return;
        const unavailable = (status: Snapshot["status"]): Snapshot => ({
          status,
          at: Date.now(),
          meters: [],
        });
        const signal = AbortSignal.any([
          AbortSignal.timeout(10000),
          ...(ctx.abortSignal ? [ctx.abortSignal] : []),
        ]);
        try {
          const res = await fetch(goUsageURL, {
            headers: {
              Accept: "application/json",
              Authorization: "Bearer " + key,
              "User-Agent": "pi-nerd-footer",
            },
            signal,
            redirect: "error",
            cache: "no-store",
          });
          if (!res.ok) {
            await res.body?.cancel();
            return unavailable(
              res.status === 401 ? "signed-out" : "unavailable",
            );
          }
          const meters = parseUsage("opencode-go", await res.json());
          return meters.length
            ? { status: "ready", at: Date.now(), meters }
            : unavailable("unavailable");
        } catch {
          return unavailable("unavailable");
        }
      }
      // A new session must go through its own worker, even for the same provider.
      const recent = new Map<string, { snapshot: Snapshot; revision: number }>();
      return {
        read: async ({ provider }, ctx) => {
          const now = Date.now();
          if (pending.has(provider))
            return { status: "waiting", at: now, meters: [] };
          const revision = revisions.get(provider) ?? 0;
          for (const [id, item] of recent)
            if (
              now - item.snapshot.at >= 120000 ||
              item.revision !== (revisions.get(id) ?? 0)
            )
              recent.delete(id);
          const cached = recent.get(provider)?.snapshot;
          if (
            cached &&
            now - cached.at < 45000 &&
            (!cached.offer?.expires || cached.offer.expires > now) &&
            !cached.meters.some((m) => m.reset && m.reset <= now)
          )
            return cached;
          try {
            const answer = await runtime.value.host.root(async (root) => {
              const worker = await root.get(WorkerLimits, { session });
              return worker.read({ provider }, root);
            }, ctx);
            let result = answer;
            if (answer.status === "unavailable") {
              const fallback = await modelsFileGoUsage(provider, ctx);
              if (fallback) result = fallback;
            }
            if ((revisions.get(provider) ?? 0) !== revision)
              return { status: "waiting", at: now, meters: [] };
            if (result.status === "ready")
              recent.set(provider, { snapshot: result, revision });
            else recent.delete(provider);
            return result;
          } catch {
            return { status: "unavailable", at: now, meters: [] };
          }
        },
        redeem: async ({ provider, id }, ctx) => {
          const last = recent.get(provider);
          if (
            pending.has(provider) ||
            last?.snapshot.offer?.id !== id ||
            last.revision !== (revisions.get(provider) ?? 0) ||
            Date.now() - last.snapshot.at > 120000
          )
            return "changed";
          const previous = attempts.get(provider);
          const attempt =
            previous?.id === id ? previous.attempt : crypto.randomUUID();
          pending.add(provider);
          revisions.set(provider, (revisions.get(provider) ?? 0) + 1);
          recent.delete(provider);
          attempts.set(provider, { id, attempt });
          try {
            const result = await runtime.value.host.root(async (root) => {
              const worker = await root.get(WorkerLimits, { session });
              return worker.redeem({ provider, id, attempt }, root);
            }, ctx);
            if (result !== "uncertain") attempts.delete(provider);
            return result;
          } catch {
            return "uncertain";
          } finally {
            pending.delete(provider);
            recent.delete(provider);
          }
        },
      };
    },
    { admit: admitOwner, untraced: true },
  );
});
