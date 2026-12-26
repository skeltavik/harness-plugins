import { withTicks, withCancel, type Context } from "@earendil-works/pi-roam/v1";
import { CodemodeKind } from "@earendil-works/pi-roam/v1/harness";
import type { HeldThing, Holding } from "@earendil-works/pi-roam/v1/worker/harness";

export function profile(enabled: boolean, requested = process.env.HARNESS_TOOL_PROFILE) {
  return enabled && requested === "compact" ? "compact" : "compatible";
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
