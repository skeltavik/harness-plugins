import type { ComposerButtonProps } from "@earendil-works/pi-roam/v1/web/transcript";

// Check again in the click itself: a chip, space or pending IME edit can
// precede React's next render. Never replace a draft (even a selection).
export function accept(
  { insert, focus }: Pick<ComposerButtonProps, "insert" | "focus">,
  getValue: () => readonly unknown[],
  suggestion: string,
) {
  if (getValue().length !== 0) return;
  insert(suggestion);
  focus();
}
