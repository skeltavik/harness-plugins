import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { FooterOptions, PreviousDisplay } from "./options.ts";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { AccountLimits, WorkerLimits, type Snapshot } from "./contract.ts";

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
            if ((revisions.get(provider) ?? 0) !== revision)
              return { status: "waiting", at: now, meters: [] };
            if (answer.status === "ready")
              recent.set(provider, { snapshot: answer, revision });
            else recent.delete(provider);
            return answer;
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
