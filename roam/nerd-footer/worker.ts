import {
  allow,
  constant,
  defineFacet,
  deny,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
  HarnessPlugins, SessionHarness, type InterfaceHeld,
  thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {admitBySessionAccess} from "@earendil-works/pi-roam/v1/worker";
import {diagnostics} from "./diagnostics.ts";
import { Diagnostics, WorkerLimits, type Snapshot } from "./contract.ts";
import { allowedRequest, usageURL } from "./endpoints.ts";
import { readOffer, redeem } from "./reset.ts";
import { parseUsage } from "./usage.ts";

// Only built-in first-party accounts. Use Roam's request-scoped authorization, not TUI files.
// Never send a configured gateway's key, follow redirects or pass provider payloads/errors to the page.
export default defineFacet((host, self) => {
  host.serve(Diagnostics,(_params,_principal,_admitted,scope)=>{
    const harness=scope.registry(SessionHarness), plugins=scope.registry(HarnessPlugins);
    return { async inspect(_args,ctx){
      if(process.env.HARNESS_METRICS==="off")return diagnostics([],undefined,true);
      try {
        const open=harness.value;
        if(!open || open.closing)return diagnostics([]);
        const main=await open.durable.root(ctx);
        return diagnostics(plugins.value.values(),await main.agent(ctx));
      } catch(error) {
        if(ctx.abortSignal?.aborted)throw error;
        return diagnostics([]);
      }
    }};
  },{admit:admitBySessionAccess(Diagnostics),untraced:true});
  let accounts: readonly InterfaceHeld<typeof ModelProvider>[] = [];
  thingHarness(self, ModelProvider, (things) => {
    accounts = things.filter((t) => t.granted.has("use"));
    return {};
  });
  async function access(
    provider: string,
    ctx: Parameters<typeof withAbortSignal>[1],
    selection?: { id: string; attempt: string },
  ) {
    const empty = (status: Snapshot["status"]): Snapshot => ({
      status,
      at: Date.now(),
      meters: [],
    });
    try {
      const row = accounts.find((t) => t.thing === provider);
      if (!row || row.ref.state.value.kind !== "live") return empty("waiting");
      const info = row.ref.info.value;
      const id = info.providerType;
      const codex = id === "openai-codex";
      const url = usageURL(row.kind, id, info.method);
      if (!url) return empty("unsupported");
      if (info.status !== "signedIn") return empty("signed-out");
      const current = () =>
        accounts.some((t) => t.ref === row.ref && t.granted.has("use")) &&
        row.ref.state.value.kind === "live" &&
        row.ref.info.value.status === "signedIn";
      const signal = AbortSignal.any([
        AbortSignal.timeout(10000),
        ...(ctx.abortSignal ? [ctx.abortSignal] : []),
      ]);
      const authorize = row.ref.authorize;
      if (!authorize) return empty("unavailable");
      // An empty request is allowed by Roam only for the provider's default, unmodified configuration.
      const { auth } = await authorize({}, withAbortSignal(signal, ctx));
      if (
        !auth.apiKey ||
        (auth.baseUrl && new URL(auth.baseUrl).origin !== new URL(url).origin)
      )
        return empty("unavailable");
      const headers = new Headers({
        Accept: "application/json",
        Authorization: "Bearer " + auth.apiKey,
        "User-Agent": "pi-nerd-footer",
      });
      if (codex) {
        // OpenAI's account routing hint, not an authorization decision.
        const payload = JSON.parse(
          Buffer.from(auth.apiKey.split(".")[1] ?? "", "base64url").toString(
            "utf8",
          ),
        );
        const account =
          payload?.["https://api.openai.com/auth"]?.chatgpt_account_id;
        if (typeof account !== "string" || !account)
          return empty("unavailable");
        headers.set("ChatGPT-Account-Id", account);
      }
      const request = (target: string, body?: string) => {
        if (!current() || !allowedRequest(url, target, body))
          throw Error("Request not allowed");
        const h = new Headers(headers);
        if (body !== undefined) h.set("Content-Type", "application/json");
        return fetch(target, {
          headers: h,
          ...(body !== undefined ? { method: "POST", body } : {}),
          signal,
          redirect: "error",
          cache: "no-store",
        });
      };
      if (selection) {
        if (!codex) return "changed" as const;
        return await redeem(request, selection.id, selection.attempt);
      }
      const res = await request(url);
      if (!res.ok) {
        await res.body?.cancel();
        return empty(res.status === 401 ? "signed-out" : "unavailable");
      }
      const payload = await res.json();
      const meters = parseUsage(id, payload);
      const offer =
        codex && meters.length ? await readOffer(payload, request) : undefined;
      if (!meters.length || !current()) return empty("unavailable");
      return {
        status: "ready",
        meters,
        at: Date.now(),
        ...(offer ? { offer } : {}),
      } satisfies Snapshot;
    } catch {
      return empty("unavailable");
    }
  }
  host.serve(
    WorkerLimits,
    () => ({
      read: async ({ provider }, ctx) => {
        const answer = await access(provider, ctx);
        if (typeof answer === "string") throw Error("Unexpected usage result");
        return answer;
      },
      redeem: async ({ provider, id, attempt }, ctx) => {
        const answer = await access(provider, ctx, { id, attempt });
        return typeof answer === "string" ? answer : "uncertain";
      },
    }),
    {
      admit: (_, principal) =>
        constant(principal.kind === "server" ? allow({}) : deny("Server only")),
      untraced: true,
    },
  );
});
