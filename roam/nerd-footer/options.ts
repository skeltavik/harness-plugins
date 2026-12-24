import { bool, nul, obj, type Preference, union } from "@earendil-works/pi-roam/v1";
import { nerdFooter } from "./plugin.ts";

export const defaults = {
  thinkingColor: true,
  contextBar: true,
  cacheIcon: true,
  accountLimits: true,
  compact: false,
  gitBranch: false,
  mcpStatus: false,
};
export type Options = typeof defaults;
const display = obj({
  vendorIcon: bool(),
  thinkingColor: bool(),
  contextBar: bool(),
  cacheIcon: bool(),
  speedMeter: bool(),
  accountLimits: bool(),
  compact: bool(),
  gitBranch: bool(),
  mcpStatus: bool(),
});

type Display = Options & { speedMeter: boolean; vendorIcon: boolean };

// Compatibility key only, not a second plugin. Roam otherwise treats the
// previous per-person rows as unregistered. Never write to this key.
export const PreviousDisplay: Preference<Display> = {
  name: "bram.quotas.display",
  version: 1,
  schema: display,
  default: { ...defaults, speedMeter: false, vendorIcon: false },
};

// null means no new choice yet. Saving even the exact defaults must win
// over an older non-default choice on every device.
export const FooterOptions = nerdFooter.preference<Display | null>("display", {
  version: 1,
  schema: union([display, nul()]),
  default: null,
});
