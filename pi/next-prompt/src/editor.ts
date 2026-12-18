import { matchesKey, renderFakeCursor, truncateToWidth, visibleWidth, type EditorComponent } from "@earendil-works/pi-tui";
import { matchingSuffix } from "./suggestion.ts";

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const emptyCursor = renderFakeCursor(" ");

export function paintGhost(
	lines: readonly string[], width: number, suffix: string, dim: (text: string) => string,
): readonly string[] {
	const row = lines.findIndex((line) => line.includes(emptyCursor));
	if (row < 0) return lines;
	const line = lines[row];
	const start = line.indexOf(emptyCursor);
	const before = line.slice(0, start);
	const after = line.slice(start + emptyCursor.length);
	if (!/^ *$/.test(after)) return lines; // Unknown editor layout: leave it alone.
	const available = Math.min(width, visibleWidth(line)) - visibleWidth(before);
	const head = segmenter.segment(suffix)[Symbol.iterator]().next().value?.segment;
	if (!head || visibleWidth(head) < 1 || visibleWidth(head) > available) return lines;
	const shown = truncateToWidth(suffix, available);
	if (!shown.startsWith(head)) return lines;
	const ghost = renderFakeCursor(dim(head)) + dim(shown.slice(head.length));
	const result = [...lines];
	result[row] = before + ghost + " ".repeat(available - visibleWidth(shown));
	return result;
}

type CursorEditor = EditorComponent & {
	getCursor(): { line: number; col: number };
	isShowingAutocomplete(): boolean;
};

export function supportsGhostText(editor: EditorComponent): editor is CursorEditor {
	const value = editor as Partial<CursorEditor>;
	return typeof value.getCursor === "function" && typeof value.isShowingAutocomplete === "function";
}

export function decorateEditor(editor: EditorComponent, opts: {
	getSuggestion(): string | undefined;
	clearSuggestion(): void;
	onInput?(editor: EditorComponent): void;
	dim(text: string): string;
}): EditorComponent {
	if (!supportsGhostText(editor)) return editor;
	const baseRender = editor.render.bind(editor);
	const baseInput = editor.handleInput.bind(editor);
	let painted: string | undefined;
	const suffix = () => {
		const { line, col } = editor.getCursor();
		if (line === 0 && !editor.isShowingAutocomplete()) {
			return matchingSuffix(opts.getSuggestion(), editor.getText(), col);
		}
	};
	editor.render = (width) => {
		painted = undefined;
		const lines = baseRender(width);
		const hint = suffix();
		if (!hint) return lines;
		const rendered = paintGhost(lines, width, hint, opts.dim);
		if (rendered !== lines) painted = hint;
		return rendered;
	};
	editor.handleInput = (data) => {
		const hint = suffix();
		if (hint && hint === painted && (matchesKey(data, "tab") || matchesKey(data, "right"))) {
			opts.clearSuggestion();
			if (editor.insertTextAtCursor) editor.insertTextAtCursor(hint);
			else editor.setText(editor.getText() + hint);
			return;
		}
		if (matchesKey(data, "escape")) opts.clearSuggestion();
		baseInput(data); // Enter always follows the editor's normal behavior.
		opts.onInput?.(editor);
	};
	return editor;
}
