import css from "./footer.module.css";
import { glyphs } from "./glyphs.ts";
export function Glyph({ name }: { name: keyof typeof glyphs }) {
  const glyph = glyphs[name];
  return (
    <svg
      className={css.icon}
      aria-hidden="true"
      viewBox={glyph.box}
      fill="currentColor"
    >
      <path transform="scale(1,-1)" d={glyph.d} />
    </svg>
  );
}
