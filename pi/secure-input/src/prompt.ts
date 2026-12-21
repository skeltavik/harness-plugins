import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { decodePrintableKey, isKeyRelease, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";

// Keep untrusted argv unambiguous and out of the terminal's escape parser.
export function quote(value: string): string {
	return JSON.stringify(value).replace(/[^ -~]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

// No editor, history, completion or kill ring. Only a boolean crosses the UI callback.
// The caller owns the buffer and wipes it after the write completes.
export async function prompt(ctx: ExtensionContext, title: string, preview: string[], signal: AbortSignal, line?: Buffer) {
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
				const inner = Math.max(1, width - 4);
				const rows: string[] = [];
				for (const text of preview) {
					for (let i = 0; i < text.length; i += inner) rows.push(`  ${text.slice(i, i + inner)}`);
				}
				const edge = theme.fg("accent", "─".repeat(width));
				const lines = [edge, theme.fg("warning", `  ${title}`), ...rows];
				if (line) lines.push(invalid ? theme.fg("error", "  Invalid input. Ctrl+U to reset") :
					`  Password: ${"•".repeat(Math.min(count, width > 14 ? width - 14 : 0))}▏`);
				lines.push(theme.fg("muted", line ? "  Enter: submit   Esc: cancel   Ctrl+U: clear" : "  Enter: authorize   Esc: cancel"), edge);
				// Never approve a command that didn't fit in the overlay.
				visible = width >= 46 && lines.length <= tui.terminal.rows;
				return visible ? lines : [truncateToWidth("Resize to review / Esc to cancel", width)];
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
	}, { overlay: true, overlayOptions: { width: "90%" }, blocked: { kind: line ? "auth" : "permission", message: title } });
}
