import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { decodePrintableKey, isKeyRelease, matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

// Keep untrusted argv unambiguous and out of the terminal's escape parser.
function quote(value: string): string {
	if (/^[a-zA-Z0-9_./:+-]+$/.test(value)) return value;
	return JSON.stringify(value).replace(/[^ -~]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

export type Preview = {
	title: string;
	fields: [label: string, values: string[]][];
	submit: string;
	root?: boolean;
};

// Keep argv boundaries readable. Only split a single token if it can't fit by itself.
function wrapArgs(args: string[], width: number) {
	const rows: string[] = [];
	let row = "";
	for (const arg of args.map(quote)) {
		if (row && row.length + 1 + arg.length > width) {
			rows.push(row);
			row = "";
		}
		let i = 0;
		for (; i + width < arg.length; i += width) rows.push(arg.slice(i, i + width));
		row += (row ? " " : "") + arg.slice(i);
	}
	if (row) rows.push(row);
	return rows;
}

// No editor, history, completion or kill ring. Only a boolean crosses the UI callback.
// The caller owns the buffer and wipes it after the write completes.
export async function prompt(ctx: ExtensionContext, preview: Preview, signal: AbortSignal, line?: Buffer) {
	if (signal.aborted) return false;
	return ctx.ui.custom<boolean>((tui, theme, _keys, done) => {
		let length = 0;
		let count = 0;
		let visible = false;
		let closed = false;
		let invalid = false;
		function finish(accepted: boolean) {
			if (closed) return;
			closed = true;
			signal.removeEventListener("abort", cancel);
			if (!accepted) line?.fill(0);
			done(accepted);
		}
		function cancel() { finish(false); }
		signal.addEventListener("abort", cancel, { once: true });
		if (signal.aborted) cancel();
		return {
			invalidate() {},
			dispose: cancel,
			render(width) {
				visible = false;
				const resize = [truncateToWidth("Resize to review / Esc to cancel", width)];
				if (width < 46) return resize;
				const inner = width - 6;
				const edge = (text: string) => theme.fg("borderAccent", text);
				const accent = (text: string) => theme.fg("accent", theme.bold(text));
				const muted = (text: string) => theme.fg("muted", text);
				const row = (text = "", focused = false) => {
					const padded = "  " + text + " ".repeat(Math.max(0, inner - visibleWidth(text))) + "  ";
					return edge("│") + (focused ? theme.bg("selectedBg", padded) : padded) + edge("│");
				};
				const label = accent("Secure Input");
				const action = preview.root ? theme.fg("warning", theme.bold(preview.title)) : muted(preview.title);
				const gap = width - visibleWidth(label + action) - 8;
				if (gap < 1) return resize;
				const lines = [edge("╭─ ") + label + edge(" " + "─".repeat(gap) + " ") + action + edge(" ─╮"), row()];
				const labelWidth = 12;
				for (const [name, args] of preview.fields) {
					wrapArgs(args, inner - labelWidth).forEach((part, i) => {
						lines.push(row(muted((i ? "" : name).padEnd(labelWidth)) + theme.fg("text", part)));
					});
				}
				lines.push(row());
				if (line) {
					const mask = "•".repeat(Math.min(count, inner - labelWidth - 1));
					lines.push(row(invalid ? theme.fg("error", "Invalid input. Ctrl+U to reset") :
						accent("Password".padEnd(labelWidth)) + theme.fg("text", mask) + accent("▏"), true), row());
				}
				const hint = (key: string, text: string) => accent(key) + muted(" " + text);
				const hints = [hint("Enter", preview.submit), hint("Esc", "cancel")];
				if (line) hints.push(hint("Ctrl+U", "clear"));
				lines.push(row(hints.join(inner >= 46 ? "    " : "  ")), edge("╰" + "─".repeat(width - 2) + "╯"));
				// Never approve a command that didn't fit in the overlay.
				visible = lines.length <= tui.terminal.rows && lines.every(l => visibleWidth(l) <= width);
				return visible ? lines : resize;
			},
			handleInput(data) {
				if (closed || isKeyRelease(data)) return;
				if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) return cancel();
				if (!visible) return;
				if (matchesKey(data, "enter")) {
					if (line && (!length || invalid)) return;
					if (line) line[length] = 10;
					return finish(true);
				}
				if (!line) return;
				if (matchesKey(data, "ctrl+u")) {
					line.fill(0);
					count = length = 0;
					invalid = false;
				} else if (matchesKey(data, "backspace")) {
					if (length) {
						const end = length;
						do { length--; } while (length && (line[length] & 0xc0) === 0x80);
						line.fill(0, length, end);
						count--;
					}
				} else {
					const paste = data.startsWith("\x1b[200~") && data.endsWith("\x1b[201~");
					const text = paste ? data.slice(6, -6) : decodePrintableKey(data) ?? data;
					if (!paste && text.startsWith("\x1b")) return;
					if (/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(text) || length + Buffer.byteLength(text) >= line.length) {
						invalid = true;
					} else if (!invalid) {
						length += line.write(text, length);
						count += Array.from(text).length;
					}
				}
				tui.requestRender();
			},
		};
	}, { overlay: true, overlayOptions: { width: 76 }, blocked: { kind: line ? "auth" : "permission", message: `Secure Input · ${preview.title}` } });
}
