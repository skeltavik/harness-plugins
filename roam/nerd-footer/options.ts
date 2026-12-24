import { bool, nul, obj, opt, type Preference, union } from "@earendil-works/pi-roam/v1";
import { nerdFooter } from "./plugin.ts";

const legacyDefaults = {
  thinkingColor: true,
  contextBar: true,
  cacheIcon: true,
  accountLimits: true,
  compact: false,
  gitBranch: false,
  mcpStatus: false,
};
export const defaults = { ...legacyDefaults, goalStatus: true };
export type Options = typeof defaults;
const fields = {
  vendorIcon: bool(),
  thinkingColor: bool(),
  contextBar: bool(),
  cacheIcon: bool(),
  speedMeter: bool(),
  accountLimits: bool(),
  compact: bool(),
  gitBranch: bool(),
  mcpStatus: bool(),
};

type Display = typeof legacyDefaults & { speedMeter: boolean; vendorIcon: boolean };

// Compatibility key only, not a second plugin. Roam otherwise treats the
// previous per-person rows as unregistered. Never write to this key.
export const PreviousDisplay: Preference<Display> = {
  name: "bram.quotas.display",
  version: 1,
  schema: obj(fields),
  default: { ...legacyDefaults, speedMeter: false, vendorIcon: false },
};

// null means no new choice yet. Saving even the exact defaults must win
// over an older non-default choice on every device.
export const FooterOptions = nerdFooter.preference<(Display & { goalStatus?: boolean }) | null>("display", {
  version: 1,
  schema: union([obj({ ...fields, goalStatus: opt(bool()) }), nul()]),
  default: null,
});
