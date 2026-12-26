import { withTicks, withCancel, type Context, type StoreSelf, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { CodemodeKind } from "@earendil-works/pi-roam/v1/harness";
import type { Extension } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, HeldThings, type HeldThing, type Holding } from "@earendil-works/pi-roam/v1/worker/harness";

export function profile(enabled: boolean, requested = process.env.HARNESS_TOOL_PROFILE) {
  return enabled && requested === "compact" ? "compact" : "compatible";
}

// Compatible mode has no profile watchers. The optional profile must also
// revert live if Code Mode is disabled, unheld or no longer granted.
export function profiledTools(self: StoreSelf<PiRoamPrincipal>, build: (compact: boolean) => Extension[]) {
  const full = build(false);
  if (process.env.HARNESS_TOOL_PROFILE !== "compact") {
    self.contribute(HarnessPlugins, full);
    return;
  }
  const compact = build(true);
  const tools = self.writable(full);
  self.contribute(HarnessPlugins, tools);
  const held = self.registry(HeldThings);
  self.onLive(async ctx => {
    const handle = await held.watch(ctx);
    let active = withCancel(ctx);
    function follow(value: typeof held.value) {
      active.cancel();
      const life = active = withCancel(ctx);
      const publish = (on: boolean) => {
        if (!life.context.abortSignal?.aborted) tools.set(on ? compact : full);
      };
      void watchProfile(value, life.context, publish).catch(() => publish(false));
    }
    follow(handle.value);
    handle.start(async call => follow(call.kind === "value" ? call.value : null));
    try { await handle.closed; } finally { active.cancel(); }
  });
}

// The host owns the Code Mode kind. Follow its nearest live switch without
// registering another kind part. Full tools are the safe fallback during reload.
export async function watchProfile(holding: Holding | null | undefined, ctx: Context, publish: (compact:boolean)=>void) {
  const item = holding?.things.get(CodemodeKind.name)?.at(-1) as HeldThing<typeof CodemodeKind> | undefined;
  const ref = item?.ref;
  const use = ref?.state.value.kind === "live" && withTicks(ref,"use");
  if (!use || !ref) { publish(false); return; }
  const life = withCancel(ctx);
  const update = () => {
    if (!life.context.abortSignal?.aborted)
      publish(ref.state.value.kind === "live" && !!withTicks(ref,"use") && profile(use.enabled.value)==="compact");
  };
  try {
    const [enabled,state] = await Promise.all([use.enabled.watch(life.context),ref.state.watch(life.context)]);
    enabled.start(async () => update());
    state.start(async () => update());
    update();
    await Promise.race([enabled.closed,state.closed]);
  } finally {
    life.cancel();
    if (!ctx.abortSignal?.aborted) publish(false);
  }
}
