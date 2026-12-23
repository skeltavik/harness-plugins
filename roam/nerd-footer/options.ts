import { bool, obj } from "@earendil-works/pi-roam/v1";
import { quotas } from "./plugin.ts";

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
export const FooterOptions = quotas.preference<
  Options & { speedMeter: boolean; vendorIcon: boolean }
>("display", {
  version: 1,
  schema: obj({
    vendorIcon: bool(),
    thinkingColor: bool(),
    contextBar: bool(),
    cacheIcon: bool(),
    speedMeter: bool(),
    accountLimits: bool(),
    compact: bool(),
    gitBranch: bool(),
    mcpStatus: bool(),
  }),
  // Retain the old fields to keep previously saved display preferences valid.
  default: { ...defaults, speedMeter: false, vendorIcon: false },
});
