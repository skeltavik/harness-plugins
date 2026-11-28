import {
	CustomEditor,
	type ExtensionContext,
	type KeybindingsManager,
} from "@earendil-works/pi-coding-agent";
import type { EditorTheme, TUI } from "@earendil-works/pi-tui";

/**
 * Clean 2-line editor (no box, no violet/pink thinking-level border overrides).
 * Keeps horizontal border lines theme-consistent (`borderMuted` normally,
 * `bashMode` when typing `!` commands) and preserves `embedWorkingStatus: true`.
 */
export function createCleanTwoLineEditor(
	ctx: ExtensionContext,
	tui: TUI,
	editorTheme: EditorTheme,
	keybindings: KeybindingsManager,
): CustomEditor {
	class CleanTwoLineEditor extends CustomEditor {
		private static readonly MIN_PADDING_X = 1;

		constructor() {
			super(tui, editorTheme, keybindings, {
				paddingX: CleanTwoLineEditor.MIN_PADDING_X,
				embedWorkingStatus: true,
			});

			Object.defineProperty(this, "borderColor", {
				configurable: true,
				enumerable: true,
				get: () => (s: string) => {
					const thm = ctx.ui.theme;
					const isBash = this.getText().trimStart().startsWith("!");
					return thm.fg(isBash ? "bashMode" : "borderMuted", s);
				},
				set: () => {
					// Ignore Pi's automatic thinking-level borderColor overrides
				},
			});
		}

		override setPaddingX(padding: number): void {
			super.setPaddingX(Math.max(CleanTwoLineEditor.MIN_PADDING_X, padding));
		}
	}

	return new CleanTwoLineEditor();
}
