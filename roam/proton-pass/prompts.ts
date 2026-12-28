// Public prompt shapes for Roam's composer and the bridge's private form
// protocol. No secret is stored here: these functions only shape and validate
// what the owner's page sends to the server.
import { itemTypeText } from "../../pi/proton-pass/item-types.ts";
import type { Dialog as BridgeDialog } from "../../pi/proton-pass/dialogs.ts";
import type { Dialog, DialogField, DialogResponse } from "./contract.ts";

const CONTROL = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;

/** Never interpret control sequences, bidi overrides or invisible formatting from a preview. */
export function safeText(text: string): string {
  return text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, c => "\\u{" + c.codePointAt(0)!.toString(16) + "}");
}

export type PromptBase =
  | { readonly kind: "approve"; readonly title: string; readonly lines: string[] }
  | {
      readonly kind: "form";
      readonly title: string;
      readonly lines: string[];
      readonly fields: DialogField[];
      readonly remember: boolean;
      readonly submit: "signIn" | "save";
    }
  | { readonly kind: "choose"; readonly title: string; readonly options: string[] }
  | { readonly kind: "input"; readonly title: string; readonly placeholder: string };

const title = (kind: BridgeDialog["kind"]) => {
  switch (kind) {
    case "viewer":
      return "Viewer token";
    case "editor":
      return "Editor token";
    case "save_login":
      return "New login";
    case "save_secret":
      return "New secret";
    case "save_note":
      return "Secure note";
    default:
      return "Review request";
  }
};

/** A bridge dialog (Token entry, item form, review) as the page's dialog. */
export function bridgePrompt(dialog: BridgeDialog): PromptBase {
  if (dialog.kind === "api_item_type") {
    // Keep an intelligible fallback review even on a page still running an older web bundle.
    const { typeQuestion, typeNotice } = itemTypeText("en").review;
    return { kind: "approve", title: "api_item_type",
      lines: [typeQuestion, dialog.vault, dialog.title, dialog.profile, typeNotice].map(safeText) };
  }
  if (dialog.kind === "api_profile") {
    return { kind: "choose", title: itemTypeText("en").review.typePicker, options: dialog.options.map(safeText) };
  }
  if (dialog.kind === "approve") {
    return { kind: "approve", title: title(dialog.kind), lines: dialog.message.split("\n").map(safeText) };
  }
  const vault = "Vault: " + safeText(dialog.vault);
  if (dialog.kind === "viewer" || dialog.kind === "editor") {
    const editor = dialog.kind === "editor";
    return {
      kind: "form",
      title: title(dialog.kind),
      lines: [vault, "Agent: pi-proton-pass" + (editor ? "-create" : "")],
      fields: [{ label: "Token", secret: true }],
      remember: editor,
      submit: "signIn",
    };
  }
  const lines = [vault, "Other vault members can read this item."];
  if (dialog.kind === "save_login") {
    return {
      kind: "form",
      title: title(dialog.kind),
      lines,
      fields: [
        { label: "Title", secret: false },
        { label: "Username", secret: false, optional: true },
        { label: "Website", secret: false, optional: true },
        { label: "Password", secret: true },
      ],
      remember: false,
      submit: "save",
    };
  }
  if (dialog.kind === "save_secret") {
    return {
      kind: "form",
      title: title(dialog.kind),
      lines,
      fields: [
        { label: "Title", secret: false },
        { label: "API key", secret: true },
      ],
      remember: false,
      submit: "save",
    };
  }
  return {
    kind: "form",
    title: title(dialog.kind),
    lines,
    fields: [
      { label: "Title", secret: false },
      { label: "Note", secret: true, multiline: true },
    ],
    remember: false,
    submit: "save",
  };
}

/** Throws a value-free error when `response` does not answer `dialog` as shown. */
export function validateResponse(dialog: Dialog, response: DialogResponse): void {
  if (response.id !== dialog.id) throw new Error("invalid");
  if (response.cancelled) return;
  if (dialog.kind === "approve") {
    if (response.confirmed !== true) throw new Error("invalid");
    return;
  }
  if (dialog.kind === "choose") {
    if (!Number.isInteger(response.choice) || response.choice! < 0 || response.choice! >= dialog.options.length) {
      throw new Error("invalid");
    }
    return;
  }
  if (dialog.kind === "input") {
    if (typeof response.text !== "string" || response.text.length > 4096 || CONTROL.test(response.text)) {
      throw new Error("invalid");
    }
    return;
  }
  const values = response.values;
  if (!Array.isArray(values) || values.length !== dialog.fields.length) throw new Error("invalid");
  let bytes = Math.max(0, values.length - 1);
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    const field = dialog.fields[i]!;
    if (typeof value !== "string") throw new Error("invalid");
    if (!field.optional && value.length === 0) throw new Error("invalid");
    const checked = field.multiline ? value.replaceAll("\n", "") : value;
    if (CONTROL.test(checked)) throw new Error("invalid");
    bytes += Buffer.byteLength(value, "utf8");
  }
  if (bytes > 65520) throw new Error("invalid");
  if (response.remember !== undefined && typeof response.remember !== "boolean") throw new Error("invalid");
}

/** The private byte stream fields the bridge expects for an accepted dialog. */
export function encodeBridge(dialog: BridgeDialog, response: DialogResponse): Buffer | undefined {
  if (response.cancelled) return undefined;
  if (dialog.kind === "api_profile") {
    const value = dialog.options[response.choice ?? -1];
    return value ? Buffer.from(value, "utf8") : undefined;
  }
  if (dialog.kind === "approve" || dialog.kind === "api_item_type") return response.confirmed === true ? Buffer.alloc(0) : undefined;
  const values = response.values ?? [];
  if (dialog.kind === "viewer") return Buffer.from(values[0] ?? "", "utf8");
  if (dialog.kind === "editor") {
    return Buffer.from(`${values[0] ?? ""}\x1f${response.remember ? "Remember" : "Session only"}`, "utf8");
  }
  return Buffer.from(values.join("\x1f"), "utf8");
}
