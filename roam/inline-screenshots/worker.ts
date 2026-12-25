import { defineFacet, int, invalid, lastName, obj, opt, str, until } from "@earendil-works/pi-roam/v1";
import { admitBySessionAccess, defineDocFamily, defineExtension } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, SessionHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { Screenshots } from "./contract.ts";
import { screenshots } from "./plugin.ts";

type Snapshot = { caption: string; mimeType: string; data: string };

// One immutable document per call, outside the conversation feed. Only a
// small receipt travels with the model's answer and Code Mode's call list.
export const Pictures = defineDocFamily<Snapshot, Snapshot>({
  kind: screenshots.id("snapshot"), scope: "session", family: true, version: 1,
  initial: value => value, checkpointWhen: () => true,
});
const supported = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

// Reserve the right amount of space on reload, before the image request
// finishes. For PNG screenshots the first 24 bytes include the IHDR size.
function layout({ mimeType, data }: Snapshot): Record<string, number> {
  if (mimeType !== "image/png" || data.length < 32) return {};
  const header = Buffer.from(data.slice(0, 32), "base64");
  if (header.length !== 24 || header.toString("ascii", 12, 16) !== "IHDR") return {};
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

const show = defineTool({
  name: "show_screenshot", direct: true, scope: "main", replay: "safe",
  description: "Show a local screenshot or image inline in this chat. When the person asks to see screenshots, " +
    "use this instead of replying with filenames, Markdown images or a widget. Call once per image, with an optional " +
    "short caption. Use read to inspect without posting inline. Shares a snapshot with session readers; never share secrets. " +
    "Accepts local paths only (PNG, JPEG, WebP or GIF), not URLs.",
  parameters: obj({ path: str({ min: 1, max: 4096 }), caption: opt(str({ max: 240 })) }),
  structuredOutputSchema: obj({ screenshot: int({ min: 1 }) }),
  subject(_args, outcome) {
    const details = outcome?.details;
    return details && typeof details === "object" && !Array.isArray(details) ? details : {};
  },
  async execute({ path, caption }, api, ctx) {
    const address = path.trim();
    const url = /^[a-z][a-z0-9+.-]*:/i.test(address) && !/^[a-z]:[\\/]/i.test(address);
    if (!address || url || /^[\\/]{2}/.test(address))
      throw invalid("args", "Use a local screenshot path, not a URL.");

    // Respect the current machine, coding-tool switches, read gates and
    // image preparation limits. The same key reuses the read on recovery.
    const read = await api.executeTool("read", { path }, ctx, { key: "image", progress: false });
    if (read.isError) throw invalid("args", "Cannot read this screenshot. Check the path and read access.");
    const image = read.structuredOutput;
    if (!image || typeof image !== "object" || Array.isArray(image) || image.type !== "image" ||
        typeof image.mimeType !== "string" || !supported.has(image.mimeType) ||
        typeof image.data !== "string" || !image.data.length || image.data.length > 8 * 1024 * 1024)
      throw invalid("args", "Expected a PNG, JPEG, WebP or GIF screenshot within the image size limit.");
    const snapshot = { caption: caption?.trim() || lastName(path), mimeType: image.mimeType, data: image.data };
    await api.commit(async tx => { await tx.doc(Pictures, String(api.taskId), snapshot); }, ctx);
    const receipt = { screenshot: api.taskId };
    return { ...answered(receipt), details: { ...receipt, ...layout(snapshot) } };
  },
});

export default defineFacet((host, self) => {
  self.contribute(HarnessPlugins, [defineExtension({ name: screenshots.id("tools"), tools: [show] })]);
  host.serve(Screenshots, (_params, _principal, _access, part) => {
    const harness = part.registry(SessionHarness);
    part.retryOn(harness);
    return {
      async load(id, ctx) {
        const open = await until(harness, value => !!value, ctx);
        const snapshot = await open?.durable.snapshot(Pictures, String(id), ctx);
        if (!snapshot) throw invalid("args", "Screenshot unavailable.");
        return { ...snapshot, data: Buffer.from(snapshot.data, "base64") };
      },
    };
  }, { admit: admitBySessionAccess(Screenshots) });
});
