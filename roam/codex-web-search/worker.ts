import {
  arr, type Context, defineFacet, described, forbidden, int, obj, oneOf, opt, str, withTicks,
} from "@earendil-works/pi-roam/v1";
import { builtInKindOf, ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import { loadProvider, type ModelRef } from "@earendil-works/pi-roam/v1/worker";
import {
  againWhen, defineTool, type InterfaceHeld, managedPart, switchesTools, thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
  formatSearchText, isOfficialUrl, maxDomains, maxQueries, maxQueryChars, maxResultsLimit,
  provider, resolveSearchSettings, responseLengths, searchCodex, searchOptions,
} from "../../pi/codex-web-search/src/core.ts";
import { switches, Tools } from "./contract.ts";

type Held = InterfaceHeld<typeof ModelProvider>;
const codex = builtInKindOf(provider)!.name;
const [name] = switches;

function select(held: readonly Held[], active: ModelRef | undefined): Held {
  // Never guess whose quota to use, or retry a refusal with another account.
  const candidates = held.filter(item => item.kind === codex);
  const chosen = candidates.find(item => item.thing === active?.provider);
  const allowed = (chosen ? [chosen] : candidates).filter(item => item.granted.has("use"));
  if (allowed.length > 1) throw new Error("Choose a Codex model to select which login web_search should use.");
  if (!allowed.length) throw forbidden("Web search needs Use of an OpenAI Codex model provider in Pi Roam.");
  return allowed[0];
}

function available({ ref }: Held) {
  if (ref.state.value.kind !== "live" || !ref.granted.has("use")) return false;
  const info = ref.info.value;
  return info.providerType === provider && info.method === "oauth" && info.status === "signedIn";
}

async function authorize({ ref }: Held, model: string, context: Context, check: () => void) {
  try {
    const models = await ref.models.watch(context);
    const offered = models.value.rows.some(row => row.model === model);
    await models.stop();
    check();
    // With no model/revision pair Roam *only* authorizes an unconfigured provider.
    // The server rechecks this before and after resolving the request's credential.
    if (offered && ref.authorize) return await ref.authorize({}, context);
  } catch {
    context.abortSignal?.throwIfAborted();
    // Never echo provider/credential errors.
  }
  throw forbidden("Web search needs an offered model and a personal Codex login without custom configuration.");
}

export function searchTool(
  providers: () => readonly Held[],
  enabled: () => boolean,
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: Parameters<typeof searchCodex>[4],
) {
  return defineTool({
    name, direct: true, callers: ["model"],
    description: "Search the public web via OpenAI Codex for current information and cite source URLs. " +
      "Use only standalone public queries; never send private files, credentials, or conversation history.",
    parameters: obj({
      query: described(str({ min: 1, max: maxQueryChars }), "A public search query (8 KiB total across all queries)."),
      additional_queries: opt(described(arr(str({ min: 1, max: 2000 }), { max: maxQueries - 1 }),
        "Additional public queries for this request.")),
      recency_days: opt(described(int({ min: 1, max: 3650 }), "Prefer results from the last N days.")),
      domains: opt(described(arr(str({ min: 1, max: 253, pattern: "^[A-Za-z0-9.-]+$" }), { max: maxDomains }),
        "Restrict results to plain domains such as docs.python.org.")),
      response_length: opt(described(oneOf(...responseLengths), "Requested length of the answer.")),
      max_results: opt(described(int({ min: 1, max: maxResultsLimit }), "Maximum number of cited sources.")),
    }),
    async execute(params, api, context) {
      const signal = context.abortSignal;
      signal?.throwIfAborted();
      if (!enabled()) throw forbidden("Codex Web Search is switched off here.");
      const { model: active } = await api.agent(context);
      const held = select(providers(), active);
      const settings = resolveSearchSettings(env,
        active?.provider === held.thing ? { provider, id: active.modelId } : undefined);
      const options = searchOptions(params, settings);
      const url = (await loadProvider(provider))?.baseUrl;
      if (!isOfficialUrl(url)) throw new Error("Web search requires the official ChatGPT endpoint.");
      function check() {
        signal?.throwIfAborted();
        if (!enabled() || !providers().includes(held) || !available(held)) {
          throw forbidden("Web search requires a personal Codex login available to this session.");
        }
      }
      check();
      const credential = await authorize(held, options.model, context, check);
      check();
      const outcome = await searchCodex(params.query, url, credential, signal, fetchImpl, options);
      // Durable applies its standard byte and line limits to the model's output.
      return {
        output: [{ type: "text", text: formatSearchText(params.query, outcome) }],
        details: {
          query: params.query, model: options.model, responseLength: options.responseLength, sources: outcome.sources,
        },
      };
    },
  });
}

export default defineFacet((_host, self) => {
  // Per worker, hold only Roam references, not credentials.
  let providers: readonly Held[] = [];
  thingHarness(self, ModelProvider, things => {
    providers = things;
    return {};
  });
  switchesTools(self, Tools, { names: switches, seed: "Codex Web Search", description: "Manage Codex Web Search." });
  // switchedTools only supports code mode. Keep the direct tool's switch live at dispatch too.
  let enabled = () => false;
  thingHarness(self, Tools, things => {
    enabled = () => false;
    const held = things.at(-1);
    if (!held) return {};
    const use = withTicks(held.ref, "use");
    if (!use) return {};
    const active = () => enabled === active && held.ref.state.value.kind === "live" &&
      !!withTicks(held.ref, "use") && !use.disabled.value.includes(name);
    enabled = active;
    return {
      ...managedPart(use.disabled.value),
      tools: use.disabled.value.includes(name) ? [] : [searchTool(() => providers, active)],
      again: againWhen([use.disabled], off => off.join(",")),
    };
  });
});
